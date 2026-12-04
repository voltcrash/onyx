import {
  encryptBackupFile,
  decryptBackupFile,
  unlockBackupKey,
  forgetBackupKeys,
  type BackupEncryption,
} from "./backup-crypto.ts";
import { compareBackupNotes, mergeBackupFiles, type MergeVault } from "./backup-merge.ts";
import type {
  GithubBackupState,
  Vault,
  VaultBackupManifest,
  VaultRestoreFile,
} from "./storage/index.js";
import { githubTargetKey } from "./storage/types.js";
import { authClient } from "./auth-client.js";

const API_ROOT = "https://api.github.com";
const API_VERSION = "2026-03-10";
const GITHUB_REQUEST_TIMEOUT_MS = 15_000;
const MAX_REQUEST_ATTEMPTS = 4;
const MAX_RETRY_DELAY_MS = 30_000;
const GITHUB_FILE_CONCURRENCY = 4;
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

let accessToken: string | undefined;
let authenticatedUser: GithubUser | undefined;
let sessionRefreshPromise: Promise<boolean> | undefined;
let authenticationGeneration = 0;
const authenticationListeners = new Set<(user: GithubUser | undefined) => void>();

export function subscribeGithubAuthentication(
  listener: (user: GithubUser | undefined) => void,
): () => void {
  authenticationListeners.add(listener);
  return () => authenticationListeners.delete(listener);
}

export interface GithubUser {
  avatarUrl: string;
  id: number;
  login: string;
  name: string | null;
}

interface GithubUserResponse {
  avatar_url: string;
  id: number;
  login: string;
  name: string | null;
}

interface GithubRepositoryResponse {
  archived?: boolean;
  default_branch: string;
  disabled?: boolean;
  name: string;
  owner: { login: string };
  permissions?: { push?: boolean };
  private: boolean;
}

interface GithubReferenceResponse {
  object: { sha: string };
}

interface GithubCommitResponse {
  author?: { date: string; name: string };
  committer?: { date: string; name: string };
  html_url: string;
  message?: string;
  sha: string;
  tree: { sha: string };
}

interface GithubCommitListResponse {
  author: { login: string } | null;
  commit: {
    author: { date: string; name: string } | null;
    committer: { date: string; name: string } | null;
    message: string;
  };
  html_url: string;
  sha: string;
}

interface GithubTreeResponse {
  sha: string;
  tree: Array<{ path: string; sha: string; size?: number; type: string }>;
  truncated?: boolean;
}

interface GithubBlobResponse {
  content?: string;
  encoding?: string;
  sha: string;
  size?: number;
}

interface GithubRequestResult<T> {
  data: T;
  response: Response;
}

export interface GithubRepository {
  branch: string;
  name: string;
  owner: string;
  private: boolean;
}

export interface GithubBackupResult {
  commitUrl?: string;
  fileCount: number;
  state: GithubBackupState;
}

export interface GithubBackupCommit {
  author: string;
  committedAt: string;
  message: string;
  sha: string;
  url: string;
}

export interface GithubRestoreResult {
  attachmentCount: number;
  noteCount: number;
  state: GithubBackupState;
}

/** The backup branch holds an Onyx backup this device has not restored or made. */
export class GithubBackupConflictError extends Error {
  constructor(
    readonly remoteCommitSha: string,
    readonly preview: () => ReturnType<typeof compareBackupNotes>,
  ) {
    super(
      "GitHub has a newer backup from another device. Review the changes, then choose merge, restore or back up anyway.",
    );
    this.name = "GithubBackupConflictError";
  }
}

export interface GithubBackupOptions {
  /** Back up even when the branch moved past this device's last backup or restore. */
  replaceNewerBackup?: boolean;
  mergeNewerBackup?: boolean;
  reviewedHead?: string;
  onLocalMerge?: () => Promise<void>;
  requestPassphrase?: (encryption: BackupEncryption) => Promise<string | undefined>;
}

export class GithubRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAt?: Date,
  ) {
    super(message);
    this.name = "GithubRequestError";
  }
}

export async function restoreGithubSession(): Promise<GithubUser | undefined> {
  const generation = ++authenticationGeneration;
  try {
    const token = await requestGithubSession();
    if (generation !== authenticationGeneration) return undefined;
    if (!token) {
      clearGithubAuthentication();
      return undefined;
    }
    accessToken = token;
    const user = await githubRequest<GithubUserResponse>("/user");
    if (generation !== authenticationGeneration) return undefined;
    authenticatedUser = {
      avatarUrl: user.avatar_url,
      id: user.id,
      login: user.login,
      name: user.name,
    };
    for (const listener of authenticationListeners) listener(authenticatedUser);
    return authenticatedUser;
  } catch (error) {
    if (generation === authenticationGeneration) clearGithubAuthentication();
    throw error;
  }
}

export async function connectGithub(): Promise<void> {
  const result = await authClient.signIn.social({
    provider: "github",
    callbackURL: "/?github=connected",
    errorCallbackURL: "/?github=failed",
  });
  if (result.error) throw new Error(result.error.message || "GitHub sign-in could not be started");
}

export async function disconnectGithub(): Promise<void> {
  clearGithubAuthentication();
  const result = await authClient.signOut();
  if (result.error) throw new Error(result.error.message || "GitHub could not be disconnected");
}

export async function listGithubRepositories(): Promise<GithubRepository[]> {
  const installations = await collectGithubPages<{ id: number }>(
    "/user/installations",
    new URLSearchParams({ per_page: "100" }),
    100,
    "installations",
  );
  const repositories: GithubRepositoryResponse[] = [];
  for (const installation of installations) {
    repositories.push(
      ...(await collectGithubPages<GithubRepositoryResponse>(
        `/user/installations/${installation.id}/repositories`,
        new URLSearchParams({ per_page: "100" }),
        100,
        "repositories",
      )),
    );
  }
  return repositories
    .filter(
      (repository) =>
        repository.private &&
        repository.permissions?.push === true &&
        !repository.archived &&
        !repository.disabled,
    )
    .map((repository) => ({
      branch: repository.default_branch || "main",
      name: repository.name,
      owner: repository.owner.login,
      private: repository.private,
    }));
}

export function backupVaultToGithub(
  vault: Vault,
  backupState: GithubBackupState,
  options: GithubBackupOptions = {},
): Promise<GithubBackupResult> {
  return vault.runBackupExclusive(() => backupVaultToGithubUnlocked(vault, backupState, options));
}

async function backupVaultToGithubUnlocked(
  vault: Vault,
  backupState: GithubBackupState,
  options: GithubBackupOptions,
): Promise<GithubBackupResult> {
  const expectedVersion = options.mergeNewerBackup ? await vault.getVersion() : undefined;
  const captured = await vault.captureGithubBackup();
  if (
    !captured.configuration ||
    githubTargetKey(captured.configuration) !== githubTargetKey(backupState)
  ) {
    throw new Error("The backup target changed. Start a new backup.");
  }
  backupState = captured.configuration;
  await validateGithubBackupRepository(backupState);
  const { snapshot, manifest: backupManifest } = captured;
  backupManifest.encryption = backupState.encryption;
  const encryptionKey = backupState.encryption
    ? await unlockMergeKey(
        backupState.encryption,
        options.mergeNewerBackup ? options.requestPassphrase : undefined,
      )
    : undefined;
  const repositoryPath = repositoryApiPath(backupState);
  const branchPath = backupState.branch.split("/").map(encodeURIComponent).join("/");
  let parentSha: string | undefined;
  let baseTreeSha: string | undefined;
  let remoteBlobs = new Map<string, string>();

  try {
    const reference = await githubRequest<GithubReferenceResponse>(
      `${repositoryPath}/git/ref/heads/${branchPath}`,
    );
    parentSha = reference.object.sha;
  } catch (error) {
    if (!(error instanceof GithubRequestError) || error.status !== 404) throw error;
  }
  if (parentSha) {
    const parent = await githubRequest<GithubCommitResponse>(
      `${repositoryPath}/git/commits/${parentSha}`,
    );
    baseTreeSha = parent.tree.sha;
    const remoteTree = await githubRequest<GithubTreeResponse>(
      `${repositoryPath}/git/trees/${baseTreeSha}?recursive=1`,
    );
    if (remoteTree.truncated) throw new Error("The GitHub backup is too large to update safely");
    remoteBlobs = new Map(
      remoteTree.tree
        .filter((entry) => entry.type === "blob")
        .map((entry) => [entry.path, entry.sha]),
    );
  }

  const prefix = backupState.directory.replace(/^\/+|\/+$/g, "");
  const manifestPath = prefix ? `${prefix}/.onyx.json` : ".onyx.json";
  const reviewedHeadMatches = !options.reviewedHead || options.reviewedHead === parentSha;
  // Each backup rewrites the manifest from this device's notes, so building on a backup this device
  // has not seen would drop the other device's notes from the next restore.
  if (
    parentSha &&
    parentSha !== backupState.lastCommitSha &&
    parentSha !== backupState.pendingCommitSha &&
    remoteBlobs.has(manifestPath) &&
    (!options.replaceNewerBackup || !reviewedHeadMatches)
  ) {
    const remoteSha = parentSha;
    const readVersions = async (
      notesOnly: boolean,
    ): Promise<[MergeVault, MergeVault, MergeVault]> => {
      const read = (sha: string) =>
        readGithubBackup(
          repositoryPath,
          backupState.directory,
          sha,
          notesOnly ? undefined : options.requestPassphrase,
          notesOnly,
        );
      const remote = await read(remoteSha);
      const base = backupState.lastCommitSha
        ? await read(backupState.lastCommitSha)
        : { manifest: { version: 1 as const, notes: [], attachments: [] }, files: [] };
      const local = {
        manifest: backupManifest,
        files: snapshot.changes.flatMap((change) =>
          change.contents ? [{ path: change.path, contents: change.contents }] : [],
        ),
      };
      return [base, local, remote];
    };
    if (options.mergeNewerBackup && reviewedHeadMatches) {
      const [base, local, remote] = await readVersions(false);
      const merged = await mergeBackupFiles(base, local, remote);
      await vault.restoreBackup(merged.files, {
        manifest: merged.manifest,
        preserveTrash: true,
        restoredAt: new Date().toISOString(),
        expectedVersion,
        pendingPaths: [...new Set([...remote.files, ...merged.files].map((file) => file.path))],
        githubBackup: { ...backupState, lastCommitSha: parentSha },
      });
      await options.onLocalMerge?.();
      return backupVaultToGithubUnlocked(
        vault,
        { ...backupState, lastCommitSha: parentSha },
        { ...options, mergeNewerBackup: false },
      );
    }
    throw new GithubBackupConflictError(parentSha, async () =>
      compareBackupNotes(...(await readVersions(true))),
    );
  }
  const remoteManifestSha = remoteBlobs.get(manifestPath);
  let previousManifest: VaultBackupManifest | undefined;
  if (
    remoteManifestSha &&
    parentSha &&
    parentSha !== backupState.lastCommitSha &&
    parentSha !== backupState.pendingCommitSha
  ) {
    try {
      previousManifest = await parseBackupManifest(
        await downloadGithubBlob(repositoryPath, remoteManifestSha),
      );
    } catch (error) {
      throw new Error(
        "Could not read the previous GitHub backup manifest before replacing it. Try backing up again.",
        { cause: error },
      );
    }
  }
  const pendingTree = (
    await mapWithConcurrency(snapshot.changes, GITHUB_FILE_CONCURRENCY, async (change) => {
      const path = prefix ? `${prefix}/${change.path}` : change.path;
      if (!change.contents) {
        return remoteBlobs.has(path)
          ? { path, mode: "100644" as const, type: "blob" as const, sha: null }
          : undefined;
      }
      const contents = encryptionKey
        ? await encryptBackupFile(change.contents, encryptionKey, change.path)
        : change.contents;
      if (remoteBlobs.get(path) === (await gitBlobSha(contents))) return undefined;
      const blob = await createGithubBlob(repositoryPath, contents);
      return { path, mode: "100644" as const, type: "blob" as const, sha: blob.sha };
    })
  ).filter((entry) => entry !== undefined);
  if (previousManifest) {
    const currentOwnedPaths = new Set([
      ...backupManifest.notes.map((note) => (prefix ? `${prefix}/${note.path}` : note.path)),
      ...backupManifest.attachments.map((attachment) =>
        prefix ? `${prefix}/${attachment.path}` : attachment.path,
      ),
    ]);
    const pendingPaths = new Set(pendingTree.map((entry) => entry.path));
    for (const path of [
      ...previousManifest.notes.map((note) => note.path),
      ...previousManifest.attachments.map((attachment) => attachment.path),
    ]) {
      if (!isVaultFile(path)) continue;
      const fullPath = prefix ? `${prefix}/${path}` : path;
      if (
        !currentOwnedPaths.has(fullPath) &&
        !pendingPaths.has(fullPath) &&
        remoteBlobs.has(fullPath)
      ) {
        pendingTree.push({ path: fullPath, mode: "100644", type: "blob", sha: null });
        pendingPaths.add(fullPath);
      }
    }
  }
  const manifest = new Blob([JSON.stringify(backupManifest)], { type: "application/json" });
  const manifestUnchanged = remoteBlobs.get(manifestPath) === (await gitBlobSha(manifest));
  const tree = manifestUnchanged
    ? pendingTree
    : [
        ...pendingTree,
        {
          path: manifestPath,
          mode: "100644" as const,
          type: "blob" as const,
          sha: (await createGithubBlob(repositoryPath, manifest)).sha,
        },
      ];

  if (tree.length === 0) {
    const state = { ...backupState, lastCommitSha: parentSha };
    return {
      fileCount: 0,
      state: await vault.completeGithubBackup(state, snapshot.operationIds),
    };
  }

  const createdTree = await githubRequest<GithubTreeResponse>(`${repositoryPath}/git/trees`, {
    method: "POST",
    body: JSON.stringify({ ...(baseTreeSha ? { base_tree: baseTreeSha } : {}), tree }),
  });
  const commit = await githubRequest<GithubCommitResponse>(`${repositoryPath}/git/commits`, {
    method: "POST",
    body: JSON.stringify({
      message: `Back up Onyx vault (${tree.length} ${tree.length === 1 ? "file" : "files"})`,
      tree: createdTree.sha,
      parents: parentSha ? [parentSha] : [],
    }),
  });
  await vault.recordPendingGithubCommit(backupState, commit.sha);
  if (parentSha) {
    await githubRequest(`${repositoryPath}/git/refs/heads/${branchPath}`, {
      method: "PATCH",
      body: JSON.stringify({ sha: commit.sha, force: false }),
    });
  } else {
    await githubRequest(`${repositoryPath}/git/refs`, {
      method: "POST",
      body: JSON.stringify({ ref: `refs/heads/${backupState.branch}`, sha: commit.sha }),
    });
  }

  const state = {
    ...backupState,
    lastCommitSha: commit.sha,
    lastBackedUpAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  return {
    commitUrl: commit.html_url,
    fileCount: tree.length,
    state: await vault.completeGithubBackup(state, snapshot.operationIds),
  };
}

export async function listGithubBackupCommits(
  backupState: GithubBackupState,
): Promise<GithubBackupCommit[]> {
  await validateGithubBackupRepository(backupState);
  const commits = await collectGithubPages<GithubCommitListResponse>(
    `${repositoryApiPath(backupState)}/commits`,
    new URLSearchParams({
      sha: backupState.branch,
      path: normalizedDirectory(backupState.directory),
      per_page: "50",
    }),
    50,
  );
  return commits.map((commit) => ({
    author: commit.author?.login ?? commit.commit.author?.name ?? "Unknown author",
    committedAt: commit.commit.committer?.date ?? commit.commit.author?.date ?? "",
    message: commit.commit.message.split("\n", 1)[0],
    sha: commit.sha,
    url: commit.html_url,
  }));
}

export async function restoreVaultFromGithub(
  vault: Vault,
  backupState: GithubBackupState,
  commitSha: string,
  options: { expectedVersion?: number; passphrase?: string } = {},
): Promise<GithubRestoreResult> {
  const expectedVersion = options.expectedVersion ?? (await vault.getVersion());
  const restore = () =>
    restoreVaultFromGithubUnlocked(
      vault,
      { ...backupState },
      commitSha,
      expectedVersion,
      options.passphrase,
    );
  return vault.runBackupExclusive(restore);
}

async function restoreVaultFromGithubUnlocked(
  vault: Vault,
  backupState: GithubBackupState,
  commitSha: string,
  expectedVersion: number,
  passphrase?: string,
): Promise<GithubRestoreResult> {
  if (!/^[0-9a-f]{40}$/i.test(commitSha)) throw new Error("Select a valid GitHub backup commit");
  await validateGithubBackupRepository(backupState);
  const repositoryPath = repositoryApiPath(backupState);
  const selectedCommit = await githubRequest<GithubCommitResponse>(
    `${repositoryPath}/git/commits/${commitSha}`,
  );
  const selectedTree = await getGithubTree(repositoryPath, selectedCommit.tree.sha);
  const currentReference = await githubRequest<GithubReferenceResponse>(
    `${repositoryPath}/git/ref/heads/${backupState.branch.split("/").map(encodeURIComponent).join("/")}`,
  );
  const currentCommit =
    currentReference.object.sha === selectedCommit.sha
      ? selectedCommit
      : await githubRequest<GithubCommitResponse>(
          `${repositoryPath}/git/commits/${currentReference.object.sha}`,
        );
  const currentTree =
    currentCommit.sha === selectedCommit.sha
      ? selectedTree
      : await getGithubTree(repositoryPath, currentCommit.tree.sha);
  const selectedBlobs = vaultBlobs(selectedTree, backupState.directory);
  const currentBlobs = vaultBlobs(currentTree, backupState.directory);
  const manifestSha = selectedBlobs.get(".onyx.json");
  const manifest = manifestSha
    ? await parseBackupManifest(await downloadGithubBlob(repositoryPath, manifestSha))
    : undefined;
  const encryptionKey = manifest?.encryption
    ? await unlockBackupKey(manifest.encryption, passphrase)
    : undefined;
  const files = await mapWithConcurrency(
    manifestBlobs(selectedBlobs, manifest),
    GITHUB_FILE_CONCURRENCY,
    async ([path, sha]): Promise<VaultRestoreFile> => ({
      path,
      contents: await readBackupFile(repositoryPath, path, sha, encryptionKey),
    }),
  );
  if (!manifest && !files.some((file) => file.path.startsWith("notes/")))
    throw new Error("The selected commit does not contain an Onyx vault in that directory");
  const changedPaths = new Set<string>();
  for (const [path, sha] of selectedBlobs) {
    if (isVaultFile(path) && currentBlobs.get(path) !== sha) changedPaths.add(path);
  }
  for (const path of currentBlobs.keys()) {
    if (isVaultFile(path) && !selectedBlobs.has(path)) changedPaths.add(path);
  }
  const restoredAt =
    selectedCommit.committer?.date ?? selectedCommit.author?.date ?? new Date().toISOString();
  const state: GithubBackupState = {
    ...backupState,
    encryption: manifest?.encryption,
    lastCommitSha: selectedCommit.sha,
    pendingCommitSha: undefined,
    updatedAt: new Date().toISOString(),
  };
  const result = await vault.restoreBackup(files, {
    manifest,
    pendingPaths: [...changedPaths],
    restoredAt,
    expectedVersion,
    githubBackup: state,
  });
  return { ...result, state };
}

export async function githubRequest<T>(path: `/${string}`, init: RequestInit = {}): Promise<T> {
  return (await requestGithub<T>(path, init)).data;
}

async function requestGithub<T>(
  path: `/${string}`,
  init: RequestInit = {},
): Promise<GithubRequestResult<T>> {
  if (!accessToken) throw new Error("Sign in with GitHub before using backup and sync");
  const generation = authenticationGeneration;
  const baseHeaders = new Headers(init.headers);
  baseHeaders.set("Accept", "application/vnd.github+json");
  if (init.body) baseHeaders.set("Content-Type", "application/json");
  baseHeaders.set("X-GitHub-Api-Version", API_VERSION);
  let refreshed = false;
  for (let attempt = 0; attempt < MAX_REQUEST_ATTEMPTS; attempt += 1) {
    const tokenForRequest = accessToken;
    if (generation !== authenticationGeneration || !tokenForRequest)
      throw new Error("Sign in with GitHub before using backup and sync");
    const headers = new Headers(baseHeaders);
    headers.set("Authorization", `Bearer ${tokenForRequest}`);
    let response: Response;
    let body: unknown;
    try {
      const completed = await fetchWithTimeout(`${API_ROOT}${path}`, { ...init, headers });
      response = completed.response;
      body = completed.data;
    } catch (error) {
      if (
        attempt === MAX_REQUEST_ATTEMPTS - 1 ||
        !isRetryableRequest(init.method) ||
        isAbortError(error)
      ) {
        throw error;
      }
      await retryDelay(exponentialDelay(attempt), init.signal);
      continue;
    }
    if (generation !== authenticationGeneration)
      throw new Error("GitHub authentication changed during the request");
    if (response.ok) return { data: body as T, response };

    if (response.status === 401 && !refreshed && attempt < MAX_REQUEST_ATTEMPTS - 1) {
      refreshed = true;
      if (await refreshGithubAccessToken(tokenForRequest)) continue;
    }

    const result = body as { message?: string } | undefined;
    const retryAt = githubRetryAt(response);
    const rateLimited = isRateLimited(response, result?.message);
    const delay = retryAt ? Math.max(0, retryAt.getTime() - Date.now()) : exponentialDelay(attempt);
    if (
      attempt < MAX_REQUEST_ATTEMPTS - 1 &&
      isRetryableRequest(init.method) &&
      (rateLimited || RETRYABLE_STATUSES.has(response.status)) &&
      delay <= MAX_RETRY_DELAY_MS
    ) {
      await retryDelay(delay, init.signal);
      continue;
    }
    const message = rateLimited
      ? retryAt
        ? `GitHub's rate limit is exhausted. Try again after ${retryAt.toLocaleTimeString()}.`
        : "GitHub is temporarily rate limiting requests. Try again shortly."
      : result?.message || `GitHub request failed (${response.status})`;
    throw new GithubRequestError(response.status, message, retryAt);
  }
  throw new Error("GitHub request failed after multiple attempts");
}

function isRetryableRequest(method = "GET"): boolean {
  return ["GET", "HEAD", "OPTIONS", "PUT", "DELETE"].includes(method.toUpperCase());
}

async function requestGithubSession(forceRefresh = false): Promise<string | undefined> {
  const session = await authClient.getSession({
    query: forceRefresh ? { disableRefresh: false } : undefined,
  });
  if (session.error) {
    if (session.error.status === 401) return undefined;
    throw new Error(session.error.message || "GitHub authentication could not be restored");
  }
  if (!session.data) return undefined;

  const token = forceRefresh
    ? await authClient.refreshToken({ useAccountCookie: true })
    : await authClient.getAccessToken({ useAccountCookie: true });
  if (token.error) {
    if (token.error.status === 401) return undefined;
    throw new GithubRequestError(
      token.error.status,
      token.error.message || "GitHub authentication could not be restored",
    );
  }
  return token.data?.accessToken;
}

async function refreshGithubAccessToken(rejectedToken: string): Promise<boolean> {
  if (accessToken && accessToken !== rejectedToken) return true;
  if (sessionRefreshPromise) return sessionRefreshPromise;

  const generation = authenticationGeneration;
  const refresh = (async () => {
    let token: string | undefined;
    try {
      token = await requestGithubSession(true);
    } catch (error) {
      if (
        generation === authenticationGeneration &&
        error instanceof GithubRequestError &&
        error.status >= 400 &&
        error.status < 500
      )
        clearGithubAuthentication();
      return false;
    }
    if (generation !== authenticationGeneration) return false;
    if (!token) {
      clearGithubAuthentication();
      return false;
    }
    accessToken = token;
    return true;
  })().finally(() => {
    if (sessionRefreshPromise === refresh) sessionRefreshPromise = undefined;
  });
  sessionRefreshPromise = refresh;
  return refresh;
}

function clearGithubAuthentication(): void {
  forgetBackupKeys();
  authenticationGeneration += 1;
  accessToken = undefined;
  authenticatedUser = undefined;
  sessionRefreshPromise = undefined;
  for (const listener of authenticationListeners) listener(undefined);
}

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
): Promise<GithubRequestResult<unknown>> {
  const controller = new AbortController();
  const externalSignal = init.signal;
  let timedOut = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let removeExternalListener: (() => void) | undefined;
  const timeoutRequest = new Promise<GithubRequestResult<unknown>>((_, reject) => {
    timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new GithubRequestTimeoutError());
    }, GITHUB_REQUEST_TIMEOUT_MS);
  });
  const requests = [timeoutRequest];
  if (externalSignal) {
    const externalAbort = new Promise<GithubRequestResult<unknown>>((_, reject) => {
      const abort = () => {
        controller.abort(externalSignal.reason);
        reject(externalSignal.reason ?? new DOMException("The request was aborted", "AbortError"));
      };
      if (externalSignal.aborted) abort();
      else {
        externalSignal.addEventListener("abort", abort, { once: true });
        removeExternalListener = () => externalSignal.removeEventListener("abort", abort);
      }
    });
    requests.push(externalAbort);
  }
  requests.push(
    Promise.resolve().then(async () => {
      const response = await fetch(input, { ...init, signal: controller.signal });
      const data = await response.json().catch((error) => {
        if (response.ok) throw error;
        return undefined;
      });
      return { response, data };
    }),
  );
  try {
    return await Promise.race(requests);
  } catch (error) {
    if (timedOut) throw new GithubRequestTimeoutError();
    throw error;
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    removeExternalListener?.();
  }
}

class GithubRequestTimeoutError extends Error {
  constructor() {
    super("GitHub request timed out. Try again shortly.");
    this.name = "GithubRequestTimeoutError";
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

const MAX_GITHUB_PAGES = 100;

async function collectGithubPages<T>(
  path: `/${string}`,
  parameters: URLSearchParams,
  pageSize: number,
  envelope?: "installations" | "repositories",
): Promise<T[]> {
  const items: T[] = [];
  if (!parameters.has("page")) parameters.set("page", "1");
  let page = 1;
  let nextPath = withGithubQuery(path, parameters);
  const visited = new Set<string>();
  while (visited.size < MAX_GITHUB_PAGES) {
    if (visited.has(nextPath)) {
      throw new Error("GitHub returned a repeated pagination link. Try again shortly.");
    }
    visited.add(nextPath);
    const result = await requestGithub<T[] | Record<string, T[]>>(nextPath);
    const entries = envelope
      ? (result.data as Record<string, T[]>)[envelope]
      : (result.data as T[]);
    items.push(...entries);
    const linkedNextPath = nextGithubPage(result.response);
    if (linkedNextPath === null || (linkedNextPath === undefined && entries.length < pageSize)) {
      return items;
    }
    if (linkedNextPath) {
      nextPath = linkedNextPath;
      continue;
    }
    page += 1;
    parameters.set("page", String(page));
    nextPath = withGithubQuery(path, parameters);
  }
  throw new Error("GitHub returned too many pages of results.");
}

function withGithubQuery(path: `/${string}`, parameters: URLSearchParams): `/${string}` {
  return `${path}?${parameters}` as `/${string}`;
}

function nextGithubPage(response: Response): `/${string}` | null | undefined {
  const link = response.headers.get("Link");
  if (!link) return undefined;
  const next = link
    .split(",")
    .map((part) => part.match(/<([^>]+)>\s*;\s*rel="([^"]+)"/))
    .find((match) => match?.[2].split(" ").includes("next"));
  if (!next) return null;
  try {
    const url = new URL(next[1], API_ROOT);
    if (url.origin !== API_ROOT) return null;
    return `${url.pathname}${url.search}` as `/${string}`;
  } catch {
    return null;
  }
}

function isRateLimited(response: Response, message?: string): boolean {
  return (
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.get("X-RateLimit-Remaining") === "0" ||
        /rate limit|secondary rate/i.test(message ?? "")))
  );
}

function githubRetryAt(response: Response): Date | undefined {
  const retryAfter = response.headers.get("Retry-After");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const timestamp = Number.isFinite(seconds)
      ? Date.now() + seconds * 1_000
      : Date.parse(retryAfter);
    if (Number.isFinite(timestamp)) return new Date(timestamp);
  }
  const reset = Number(response.headers.get("X-RateLimit-Reset"));
  return Number.isFinite(reset) && reset > 0 ? new Date(reset * 1_000) : undefined;
}

function exponentialDelay(attempt: number): number {
  const base = Math.min(1_000 * 2 ** attempt, 8_000);
  return base + Math.floor(Math.random() * Math.max(1, base / 4));
}

function retryDelay(milliseconds: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(signal?.reason ?? new DOMException("The request was aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  map: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: values.length });
  let nextIndex = 0;
  async function worker(): Promise<void> {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await map(values[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, () => worker()));
  return results;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("Could not encode a vault file"));
        return;
      }
      resolve(reader.result.split(",", 2)[1] ?? "");
    };
    reader.onerror = () => reject(reader.error ?? new Error("Could not read a vault file"));
    reader.readAsDataURL(blob);
  });
}

function repositoryApiPath(state: GithubBackupState): `/repos/${string}` {
  return `/repos/${encodeURIComponent(state.owner)}/${encodeURIComponent(state.repository)}`;
}

export async function validateGithubBackupRepository(state: GithubBackupState): Promise<void> {
  const user = requireAuthenticatedUser();
  if (!Number.isSafeInteger(state.githubAccountId) || state.githubAccountId !== user.id) {
    const configuredAccount = state.githubAccountLogin
      ? `@${state.githubAccountLogin}`
      : "another GitHub account";
    throw new Error(
      `This backup configuration belongs to ${configuredAccount}. Re-select a private repository for @${user.login}.`,
    );
  }
  validateBackupConfiguration(state);
  const repository = await githubRequest<GithubRepositoryResponse>(repositoryApiPath(state)).catch(
    (error: unknown) => {
      if (error instanceof GithubRequestError && error.status === 404) {
        throw new GithubRequestError(
          404,
          `Install the Onyx GitHub App on ${state.owner}/${state.repository} (or check the signed-in account), then retry. Your existing backup is unchanged.`,
        );
      }
      throw error;
    },
  );
  if (
    repository.owner.login.toLowerCase() !== state.owner.toLowerCase() ||
    repository.name.toLowerCase() !== state.repository.toLowerCase()
  ) {
    throw new Error("GitHub returned a different repository than the configured backup target");
  }
  if (!repository.private) {
    throw new Error("Onyx refuses to back up to a public GitHub repository");
  }
  if (repository.permissions?.push !== true) {
    throw new Error("The connected GitHub account does not have write access to this repository");
  }
  if (repository.archived || repository.disabled) {
    throw new Error("Choose an active GitHub repository for backups");
  }
}

function requireAuthenticatedUser(): GithubUser {
  if (!authenticatedUser) {
    throw new Error("Sign in with GitHub before configuring a backup repository");
  }
  return authenticatedUser;
}

function validateBackupConfiguration(state: GithubBackupState): void {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(state.owner)) {
    throw new Error("The configured GitHub repository owner is invalid");
  }
  if (
    !/^[\w.-]+$/.test(state.repository) ||
    state.repository === "." ||
    state.repository === ".."
  ) {
    throw new Error("The configured GitHub repository name is invalid");
  }
  if (
    !state.branch ||
    hasForbiddenCharacter(state.branch, 32, "~^:?*\\[") ||
    state.branch.includes("..") ||
    state.branch.includes("@{") ||
    state.branch.includes("//") ||
    state.branch.startsWith("/") ||
    state.branch.endsWith("/") ||
    state.branch.endsWith(".") ||
    state.branch === "@"
  ) {
    throw new Error("The configured GitHub branch is invalid");
  }
  const directory = normalizedDirectory(state.directory);
  if (
    directory &&
    (hasForbiddenCharacter(directory, 31, "\\") ||
      directory.split("/").some((segment) => !segment || segment === "." || segment === ".."))
  ) {
    throw new Error("The configured GitHub backup directory is invalid");
  }
}

function hasForbiddenCharacter(
  value: string,
  maximumCodePoint: number,
  forbidden: string,
): boolean {
  for (const character of value) {
    if (character.codePointAt(0)! <= maximumCodePoint || forbidden.includes(character)) return true;
  }
  return false;
}

function normalizedDirectory(directory: string): string {
  return directory.replace(/^\/+|\/+$/g, "");
}

async function gitBlobSha(contents: Blob): Promise<string> {
  const bytes = await contents.arrayBuffer();
  const header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`);
  const input = new Uint8Array(header.length + bytes.byteLength);
  input.set(header);
  input.set(new Uint8Array(bytes), header.length);
  return [...new Uint8Array(await crypto.subtle.digest("SHA-1", input))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function createGithubBlob(
  repositoryPath: `/repos/${string}`,
  contents: Blob,
): Promise<GithubBlobResponse> {
  return githubRequest<GithubBlobResponse>(`${repositoryPath}/git/blobs`, {
    method: "POST",
    body: JSON.stringify({ content: await blobToBase64(contents), encoding: "base64" }),
  });
}

async function getGithubTree(
  repositoryPath: `/repos/${string}`,
  sha: string,
): Promise<GithubTreeResponse> {
  const tree = await githubRequest<GithubTreeResponse>(
    `${repositoryPath}/git/trees/${sha}?recursive=1`,
  );
  if (tree.truncated) throw new Error("The GitHub backup is too large to restore safely");
  return tree;
}

function vaultBlobs(tree: GithubTreeResponse, directory: string): Map<string, string> {
  const prefix = normalizedDirectory(directory);
  const directoryPrefix = prefix ? `${prefix}/` : "";
  return new Map(
    tree.tree.flatMap((entry) =>
      entry.type === "blob" && entry.path.startsWith(directoryPrefix)
        ? [[entry.path.slice(directoryPrefix.length), entry.sha] as const]
        : [],
    ),
  );
}

function isVaultFile(path: string): boolean {
  return /^notes\/[^/]+\.md$/.test(path) || /^attachments\/[^/]+\/[^/]+$/.test(path);
}

async function downloadGithubBlob(repositoryPath: `/repos/${string}`, sha: string): Promise<Blob> {
  const blob = await githubRequest<GithubBlobResponse>(`${repositoryPath}/git/blobs/${sha}`);
  if (blob.encoding !== "base64" || blob.content === undefined) {
    throw new Error("GitHub returned an unsupported backup file");
  }
  const binary = atob(blob.content.replace(/\s/g, ""));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new Blob([bytes]);
}

function hasValidManifestPath(entry: unknown, pattern: RegExp): boolean {
  return (
    typeof entry === "object" &&
    entry !== null &&
    typeof (entry as { path?: unknown }).path === "string" &&
    pattern.test((entry as { path: string }).path)
  );
}

async function parseBackupManifest(blob: Blob): Promise<VaultBackupManifest> {
  const manifest = JSON.parse(await blob.text()) as Partial<VaultBackupManifest>;
  if (
    !manifest ||
    typeof manifest !== "object" ||
    manifest.version !== 1 ||
    !Array.isArray(manifest.notes) ||
    !Array.isArray(manifest.attachments) ||
    !manifest.notes.every((note) => hasValidManifestPath(note, /^notes\/[^/]+\.md$/)) ||
    !manifest.attachments.every((attachment) =>
      hasValidManifestPath(attachment, /^attachments\/[^/]+\/[^/]+$/),
    )
  ) {
    throw new Error("The selected commit has an invalid Onyx backup manifest");
  }
  return manifest as VaultBackupManifest;
}

function manifestBlobs(
  blobs: Map<string, string>,
  manifest?: VaultBackupManifest,
): Array<[string, string]> {
  const paths = manifest
    ? new Set([
        ...manifest.notes.map((note) => note.path),
        ...manifest.attachments.map((attachment) => attachment.path),
      ])
    : undefined;
  return [...blobs].filter(([path]) => isVaultFile(path) && (!paths || paths.has(path)));
}

async function unlockMergeKey(
  encryption: BackupEncryption,
  requestPassphrase?: GithubBackupOptions["requestPassphrase"],
): Promise<CryptoKey> {
  try {
    return await unlockBackupKey(encryption);
  } catch (error) {
    if (!requestPassphrase) throw error;
    const passphrase = await requestPassphrase(encryption);
    if (!passphrase) throw new Error("Backup unlock was cancelled. Local notes have not changed.");
    return unlockBackupKey(encryption, passphrase);
  }
}

async function readGithubBackup(
  repositoryPath: `/repos/${string}`,
  directory: string,
  commitSha: string,
  requestPassphrase?: GithubBackupOptions["requestPassphrase"],
  notesOnly = false,
): Promise<MergeVault> {
  const commit = await githubRequest<GithubCommitResponse>(
    `${repositoryPath}/git/commits/${commitSha}`,
  );
  const tree = await getGithubTree(repositoryPath, commit.tree.sha);
  const blobs = vaultBlobs(tree, directory);
  const manifestSha = blobs.get(".onyx.json");
  if (!manifestSha) throw new Error("The backup has no Onyx manifest to merge");
  const manifest = await parseBackupManifest(await downloadGithubBlob(repositoryPath, manifestSha));
  const encryptionKey = manifest.encryption
    ? await unlockMergeKey(manifest.encryption, requestPassphrase)
    : undefined;
  const files = await mapWithConcurrency(
    manifestBlobs(blobs, notesOnly ? { ...manifest, attachments: [] } : manifest),
    GITHUB_FILE_CONCURRENCY,
    async ([path, sha]) => ({
      path,
      contents: await readBackupFile(repositoryPath, path, sha, encryptionKey),
    }),
  );
  if (notesOnly && files.length !== manifest.notes.length)
    throw new Error("A note is missing from the backup.");
  return { manifest, files };
}

async function readBackupFile(
  repositoryPath: `/repos/${string}`,
  path: string,
  sha: string,
  key?: CryptoKey,
): Promise<Blob> {
  const contents = await downloadGithubBlob(repositoryPath, sha);
  return key ? decryptBackupFile(contents, key, path) : contents;
}

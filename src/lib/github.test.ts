import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  backupVaultToGithub,
  disconnectGithub,
  GithubBackupConflictError,
  GithubRequestError,
  githubRequest,
  listGithubBackupCommits,
  listGithubRepositories,
  restoreGithubSession,
  validateGithubBackupRepository,
} from "./github.js";
import type { Vault } from "./storage/index.js";

const auth = vi.hoisted(() => ({
  accessToken: undefined as string | undefined,
  tokenGate: undefined as Promise<void> | undefined,
  tokenError: undefined as Error | undefined,
  refreshError: undefined as Error | undefined,
  refreshedAccessToken: undefined as string | undefined,
}));

vi.mock("./auth-client.js", () => ({
  authClient: {
    getAccessToken: async () => {
      await auth.tokenGate;
      if (auth.tokenError) throw auth.tokenError;
      return { data: { accessToken: auth.accessToken }, error: null };
    },
    signOut: async () => ({ data: { success: true }, error: null }),
    getSession: async () => ({ data: auth.accessToken ? { session: {} } : null, error: null }),
    refreshToken: async () => {
      if (auth.refreshError) throw auth.refreshError;
      return { data: { accessToken: auth.refreshedAccessToken }, error: null };
    },
  },
}));

afterEach(() => {
  auth.accessToken = undefined;
  auth.tokenGate = undefined;
  auth.tokenError = undefined;
  auth.refreshError = undefined;
  auth.refreshedAccessToken = undefined;
  vi.unstubAllGlobals();
});

describe("githubRequest", () => {
  it("retries transient responses and reports long rate-limit windows", async () => {
    const reset = Math.ceil(Date.now() / 1_000) + 3_600;
    auth.accessToken = "token";
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { message: "Service unavailable" },
          { status: 503, headers: { "Retry-After": "0" } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({ avatar_url: "avatar", id: 1, login: "onyx", name: null }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { message: "API rate limit exceeded" },
          {
            status: 403,
            headers: { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(reset) },
          },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(restoreGithubSession()).resolves.toMatchObject({ login: "onyx" });
    await expect(githubRequest("/rate-limit")).rejects.toMatchObject({
      status: 403,
      retryAt: new Date(reset * 1_000),
    } satisfies Partial<GithubRequestError>);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("clears an existing session when restoring credentials fails", async () => {
    auth.accessToken = "token";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: 1, login: "onyx" })));
    await restoreGithubSession();
    auth.tokenError = new Error("Session unavailable");
    await expect(restoreGithubSession()).rejects.toThrow("Session unavailable");
    await expect(githubRequest("/user")).rejects.toThrow("Sign in with GitHub");
  });

  it("clears partial authentication when loading the GitHub user fails", async () => {
    auth.accessToken = "expired";
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ message: "Bad credentials" }, { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(restoreGithubSession()).rejects.toMatchObject({ status: 401 });
    await expect(githubRequest("/user")).rejects.toThrow(
      "Sign in with GitHub before using backup and sync",
    );
  });

  it("refreshes the access token once after GitHub rejects a request", async () => {
    auth.accessToken = "stale";
    auth.refreshedAccessToken = "fresh";
    const authorizationHeaders: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        "https://onyx.test",
      );
      if (url.pathname === "/user") {
        return Response.json({ avatar_url: "avatar", id: 1, login: "onyx", name: null });
      }
      if (url.pathname === "/resource") {
        const authorization = new Headers(init?.headers).get("Authorization") ?? "";
        authorizationHeaders.push(authorization);
        return authorization === "Bearer fresh"
          ? Response.json({ ok: true })
          : Response.json({ message: "Bad credentials" }, { status: 401 });
      }
      return Response.json({ message: "Unexpected request" }, { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await restoreGithubSession();

    await expect(githubRequest<{ ok: boolean }>("/resource")).resolves.toEqual({ ok: true });
    expect(authorizationHeaders).toEqual(["Bearer stale", "Bearer fresh"]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not retry non-idempotent writes after a transient response", async () => {
    auth.accessToken = "token";
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        "https://onyx.test",
      );
      if (url.pathname === "/user") {
        return Response.json({ avatar_url: "avatar", id: 1, login: "onyx", name: null });
      }
      return Response.json({ message: "Service unavailable" }, { status: 503 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await restoreGithubSession();
    await expect(
      githubRequest("/write", { method: "POST", body: JSON.stringify({ value: true }) }),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("aborts a request after the timeout without replaying a write", async () => {
    auth.accessToken = "token";
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        "https://onyx.test",
      );
      if (url.pathname === "/user") {
        return Response.json({ avatar_url: "avatar", id: 1, login: "onyx", name: null });
      }
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("The request was aborted", "AbortError")),
          { once: true },
        );
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    await restoreGithubSession();

    vi.useFakeTimers();
    try {
      const request = githubRequest("/slow-write", { method: "POST", body: "{}" });
      const assertion = expect(request).rejects.toThrow("GitHub request timed out");
      await vi.advanceTimersByTimeAsync(15_000);
      await assertion;
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("paginates repositories and backup commits", async () => {
    auth.accessToken = "token";
    const repository = (name: string) => ({
      default_branch: "main",
      name,
      owner: { login: "onyx" },
      permissions: { push: true },
      private: true,
    });
    const commit = (index: number) => ({
      author: { login: "onyx" },
      commit: {
        author: { date: "2026-01-01T00:00:00Z", name: "Onyx" },
        committer: { date: "2026-01-01T00:00:00Z", name: "Onyx" },
        message: `Backup ${index}`,
      },
      html_url: `https://github.com/onyx/vault/commit/${index}`,
      sha: index.toString(16).padStart(40, "0"),
    });
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        "https://onyx.test",
      );
      if (url.pathname === "/user") {
        return Response.json({ avatar_url: "avatar", id: 1, login: "onyx", name: null });
      }
      if (url.pathname === "/user/installations")
        return Response.json({ installations: [{ id: 42 }] });
      if (url.pathname === "/user/installations/42/repositories") {
        return Response.json({
          repositories:
            url.searchParams.get("page") === "2"
              ? [repository("repo-100")]
              : Array.from({ length: 100 }, (_, index) => repository(`repo-${index}`)),
        });
      }
      if (url.pathname === "/repos/onyx/vault") return Response.json(repository("vault"));
      if (url.pathname === "/repos/onyx/vault/commits") {
        if (url.searchParams.get("page") === "2") return Response.json([commit(50)]);
        const next = new URL(url);
        next.searchParams.set("page", "2");
        return Response.json(
          Array.from({ length: 50 }, (_, index) => commit(index)),
          {
            headers: { Link: `<${next}>; rel="next"` },
          },
        );
      }
      return Response.json({ message: "Unexpected request" }, { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await restoreGithubSession();
    await expect(listGithubRepositories()).resolves.toHaveLength(101);
    await expect(
      listGithubBackupCommits({
        branch: "main",
        directory: "vault",
        githubAccountId: 1,
        githubAccountLogin: "onyx",
        owner: "onyx",
        repository: "vault",
        updatedAt: new Date().toISOString(),
      }),
    ).resolves.toHaveLength(51);

    const requests = fetchMock.mock.calls.map(
      ([input]) =>
        new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
          "https://onyx.test",
        ),
    );
    expect(
      requests
        .filter(({ pathname }) => pathname === "/user/installations/42/repositories")
        .map((url) => url.searchParams.get("page")),
    ).toEqual(["1", "2"]);
    expect(
      requests
        .filter(({ pathname }) => pathname.endsWith("/commits"))
        .map((url) => url.searchParams.get("page")),
    ).toEqual(["1", "2"]);
  });

  it("backs up to an existing repository without administration access", async () => {
    auth.accessToken = "token";
    const initialCommitSha = "a".repeat(40);
    const commitSha = "b".repeat(40);
    class TestFileReader {
      error: DOMException | null = null;
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      result: string | null = null;

      readAsDataURL(blob: Blob): void {
        void blob.arrayBuffer().then((buffer) => {
          let binary = "";
          for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
          this.result = `data:;base64,${btoa(binary)}`;
          this.onload?.();
        }, this.onerror ?? undefined);
      }
    }
    vi.stubGlobal("FileReader", TestFileReader);
    const requests: Array<{ body?: string; method: string; path: string }> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url, "https://onyx.test").pathname;
      const method = init?.method ?? "GET";
      requests.push({ body: typeof init?.body === "string" ? init.body : undefined, method, path });
      if (path === "/user") {
        return Response.json({ avatar_url: "avatar", id: 1, login: "onyx", name: null });
      }
      if (path === "/repos/onyx/vault" && method === "GET") {
        return Response.json({
          default_branch: "main",
          name: "vault",
          owner: { login: "onyx" },
          permissions: { push: true },
          private: true,
        });
      }
      if (path.endsWith("/git/ref/heads/main")) {
        return Response.json({ object: { sha: initialCommitSha } });
      }
      if (path.endsWith(`/git/commits/${initialCommitSha}`)) {
        return Response.json({
          html_url: "initial-commit",
          sha: initialCommitSha,
          tree: { sha: "base" },
        });
      }
      if (path.endsWith("/git/trees/base")) {
        return Response.json({ sha: "base", tree: [] });
      }
      if (path.endsWith("/git/blobs") && method === "POST") {
        return Response.json({ sha: `blob-${requests.length}` });
      }
      if (path.endsWith("/git/trees") && method === "POST") {
        return Response.json({ sha: "tree", tree: [] });
      }
      if (path.endsWith("/git/commits") && method === "POST") {
        return Response.json({ html_url: "commit", sha: commitSha, tree: { sha: "tree" } });
      }
      if (path.endsWith("/git/refs/heads/main") && method === "PATCH") {
        return Response.json({ object: { sha: commitSha } });
      }
      return Response.json({ message: `Unexpected request: ${method} ${path}` }, { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await restoreGithubSession();
    const state = {
      githubAccountId: 1,
      githubAccountLogin: "onyx",
      owner: "onyx",
      repository: "vault",
      branch: "main",
      directory: "vault",
      updatedAt: new Date().toISOString(),
    };
    const completeGithubBackup = vi.fn(async (nextState) => nextState);
    const recordPendingGithubCommit = vi.fn().mockResolvedValue(undefined);
    const vault = {
      runBackupExclusive: <T>(task: () => Promise<T>) => task(),
      captureGithubBackup: vi.fn().mockResolvedValue({
        configuration: state,
        manifest: { version: 1, notes: [], attachments: [] },
        snapshot: {
          changes: [{ contents: new Blob(["# Edit"]), path: "notes/note.md" }],
          operationIds: ["operation"],
        },
      }),
      recordPendingGithubCommit,
      completeGithubBackup,
    } as unknown as Vault;

    await expect(backupVaultToGithub(vault, state)).resolves.toMatchObject({
      fileCount: 2,
      state: { lastCommitSha: commitSha },
    });
    expect(requests.some((request) => request.path === "/user/repos")).toBe(false);
    expect(requests).toContainEqual(
      expect.objectContaining({ method: "PATCH", path: "/repos/onyx/vault/git/refs/heads/main" }),
    );
    expect(requests).not.toContainEqual(
      expect.objectContaining({ method: "POST", path: "/repos/onyx/vault/git/refs" }),
    );
    expect(recordPendingGithubCommit).toHaveBeenCalledWith(state, commitSha);
    expect(completeGithubBackup).toHaveBeenCalledWith(
      expect.objectContaining({ lastCommitSha: commitSha }),
      ["operation"],
    );
  });

  it("retains pending operations when the remote branch changes during backup", async () => {
    auth.accessToken = "token";
    const parentSha = "a".repeat(40);
    class TestFileReader {
      error: DOMException | null = null;
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      result: string | null = null;

      readAsDataURL(blob: Blob): void {
        void blob.arrayBuffer().then((buffer) => {
          let binary = "";
          for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
          this.result = `data:;base64,${btoa(binary)}`;
          this.onload?.();
        }, this.onerror ?? undefined);
      }
    }
    vi.stubGlobal("FileReader", TestFileReader);
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url, "https://onyx.test").pathname;
      const method = init?.method ?? "GET";
      if (path === "/user") {
        return Response.json({ avatar_url: "avatar", id: 1, login: "onyx", name: null });
      }
      if (path === "/repos/onyx/vault" && method === "GET") {
        return Response.json({
          default_branch: "main",
          name: "vault",
          owner: { login: "onyx" },
          permissions: { push: true },
          private: true,
        });
      }
      if (path.endsWith("/git/ref/heads/main")) {
        return Response.json({ object: { sha: parentSha } });
      }
      if (path.endsWith(`/git/commits/${parentSha}`)) {
        return Response.json({ html_url: "commit", sha: parentSha, tree: { sha: "base" } });
      }
      if (path.endsWith("/git/trees/base")) {
        return Response.json({ sha: "base", tree: [] });
      }
      if (path.endsWith("/git/blobs") && method === "POST") {
        return Response.json({ sha: crypto.randomUUID() });
      }
      if (path.endsWith("/git/trees") && method === "POST") {
        return Response.json({ sha: "tree", tree: [] });
      }
      if (path.endsWith("/git/commits") && method === "POST") {
        return Response.json({ html_url: "commit", sha: "commit", tree: { sha: "tree" } });
      }
      if (path.endsWith("/git/refs/heads/main") && method === "PATCH") {
        return Response.json({ message: "Reference update failed" }, { status: 409 });
      }
      return Response.json({ message: `Unexpected request: ${method} ${path}` }, { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);
    await restoreGithubSession();

    const state = {
      branch: "main",
      directory: "vault",
      githubAccountId: 1,
      githubAccountLogin: "onyx",
      owner: "onyx",
      repository: "vault",
      updatedAt: new Date().toISOString(),
    };
    const completeGithubBackup = vi.fn(async (nextState) => nextState);
    const restoreBackup = vi.fn();
    const vault = {
      runBackupExclusive: <T>(task: () => Promise<T>) => task(),
      getVersion: vi.fn().mockResolvedValue(7),
      restoreBackup,
      captureGithubBackup: vi.fn().mockResolvedValue({
        configuration: state,
        manifest: { version: 1, notes: [], attachments: [] },
        snapshot: {
          changes: [{ contents: new Blob(["# Edit"]), path: "notes/note.md" }],
          operationIds: ["operation"],
        },
      }),
      recordPendingGithubCommit: vi.fn().mockResolvedValue(undefined),
      completeGithubBackup,
    } as unknown as Vault;

    await expect(backupVaultToGithub(vault, state)).rejects.toMatchObject({ status: 409 });
    expect(completeGithubBackup).not.toHaveBeenCalled();
  });
});

describe("backupVaultToGithub conflicts", () => {
  const remoteSha = "a".repeat(40);
  const state = {
    branch: "main",
    directory: "vault",
    githubAccountId: 1,
    githubAccountLogin: "onyx",
    owner: "onyx",
    repository: "vault",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };

  async function backUp(
    lastCommitSha: string | undefined,
    replaceNewerBackup = false,
    mergeNewerBackup = false,
    reviewedHead?: string,
  ) {
    auth.accessToken = "token";
    class TestFileReader {
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      result: string | null = null;

      readAsDataURL(blob: Blob): void {
        void blob.text().then((text) => {
          this.result = `data:;base64,${btoa(text)}`;
          this.onload?.();
        });
      }
    }
    vi.stubGlobal("FileReader", TestFileReader);
    const writes: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const path = new URL(url, "https://onyx.test").pathname;
        const method = init?.method ?? "GET";
        if (method !== "GET") writes.push(`${method} ${path}`);
        if (path === "/user") {
          return Response.json({ avatar_url: "avatar", id: 1, login: "onyx", name: null });
        }
        if (path === "/repos/onyx/vault") {
          return Response.json({
            default_branch: "main",
            name: "vault",
            owner: { login: "onyx" },
            permissions: { push: true },
            private: true,
          });
        }
        if (path.endsWith("/git/ref/heads/main"))
          return Response.json({ object: { sha: remoteSha } });
        if (path.endsWith(`/git/commits/${remoteSha}`)) {
          return Response.json({ html_url: "remote", sha: remoteSha, tree: { sha: "base" } });
        }
        if (path.endsWith("/git/trees/base")) {
          return Response.json({
            sha: "base",
            tree: [{ path: "vault/.onyx.json", sha: "manifest", type: "blob" }],
          });
        }
        if (path.endsWith("/git/blobs/manifest"))
          return Response.json({
            encoding: "base64",
            content: btoa(JSON.stringify({ version: 1, notes: [], attachments: [] })),
          });
        if (path.endsWith(`/git/commits/${"b".repeat(40)}`))
          return Response.json({ sha: "b".repeat(40), tree: { sha: "base" } });
        if (path.endsWith("/git/blobs")) return Response.json({ sha: crypto.randomUUID() });
        if (path.endsWith("/git/trees")) return Response.json({ sha: "tree", tree: [] });
        if (path.endsWith("/git/commits")) {
          return Response.json({ html_url: "commit", sha: "c".repeat(40), tree: { sha: "tree" } });
        }
        if (path.endsWith("/git/refs/heads/main")) return Response.json({ object: {} });
        return Response.json({ message: `Unexpected ${method} ${path}` }, { status: 500 });
      }),
    );
    await restoreGithubSession();
    let configuration = { ...state, lastCommitSha };
    const acknowledgeBackupOperations = vi.fn();
    const restoreBackup = vi.fn(async (_files, options) => {
      if (options?.githubBackup) configuration = options.githubBackup;
    });
    const vault = {
      runBackupExclusive: <T>(task: () => Promise<T>) => task(),
      getVersion: vi.fn().mockResolvedValue(7),
      restoreBackup,
      captureGithubBackup: vi.fn(async () => ({
        configuration,
        manifest: { version: 1, notes: [], attachments: [] },
        snapshot: {
          changes: [{ contents: new Blob(["# Edit"]), path: "notes/note.md" }],
          operationIds: ["operation"],
        },
      })),
      recordPendingGithubCommit: vi.fn().mockResolvedValue(undefined),
      completeGithubBackup: vi.fn(async (nextState, ids) => {
        acknowledgeBackupOperations(ids);
        return nextState;
      }),
    } as unknown as Vault;
    const result = backupVaultToGithub(vault, configuration, {
      replaceNewerBackup,
      mergeNewerBackup,
      reviewedHead,
    });
    return { result, writes, acknowledgeBackupOperations, restoreBackup };
  }

  it("refuses to build on an Onyx backup this device has not seen", async () => {
    const { result, writes, acknowledgeBackupOperations } = await backUp("b".repeat(40));

    await expect(result).rejects.toBeInstanceOf(GithubBackupConflictError);
    await expect(result).rejects.toMatchObject({ remoteCommitSha: remoteSha });
    expect(writes).toEqual([]);
    expect(acknowledgeBackupOperations).not.toHaveBeenCalled();
  });

  it.each(["merge", "overwrite"])(
    "asks again if GitHub moves after preview before %s",
    async (action) => {
      const { result, writes, restoreBackup } = await backUp(
        undefined,
        action === "overwrite",
        action === "merge",
        "old-head",
      );
      await expect(result).rejects.toMatchObject({ remoteCommitSha: remoteSha });
      expect(writes).toEqual([]);
      expect(restoreBackup).not.toHaveBeenCalled();
    },
  );

  it("refuses when this device has never backed up to a branch that has a backup", async () => {
    const { result } = await backUp(undefined);
    await expect(result).rejects.toBeInstanceOf(GithubBackupConflictError);
  });

  it("builds on the backup this device made or restored last", async () => {
    const { result, acknowledgeBackupOperations } = await backUp(remoteSha);
    await expect(result).resolves.toMatchObject({ state: { lastCommitSha: "c".repeat(40) } });
    expect(acknowledgeBackupOperations).toHaveBeenCalledWith(["operation"]);
  });

  it("merges with the base and remote manifest before a non-force backup", async () => {
    const { result, writes, restoreBackup } = await backUp("b".repeat(40), false, true);
    await expect(result).resolves.toMatchObject({ state: { lastCommitSha: "c".repeat(40) } });
    expect(restoreBackup).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({
        expectedVersion: 7,
        preserveTrash: true,
        githubBackup: expect.objectContaining({ lastCommitSha: remoteSha }),
        manifest: expect.objectContaining({ version: 1 }),
      }),
    );
    expect(writes).toContain("PATCH /repos/onyx/vault/git/refs/heads/main");
  });

  it("replaces the newer backup when asked to", async () => {
    const { result, writes } = await backUp("b".repeat(40), true);
    await expect(result).resolves.toMatchObject({ fileCount: 2 });
    expect(writes).toContain("PATCH /repos/onyx/vault/git/refs/heads/main");
  });
});

it("times out while reading a response body", async () => {
  auth.accessToken = "token";
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: 1, login: "onyx" }))
      .mockResolvedValue(new Response(new ReadableStream({ start() {} }))),
  );
  await restoreGithubSession();
  vi.useFakeTimers();
  try {
    const request = githubRequest("/slow-body", { method: "POST" });
    const rejected = expect(request).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;
  } finally {
    vi.useRealTimers();
  }
});

it("does not restore a session that was disconnected while loading", async () => {
  auth.accessToken = "late-token";
  let release!: () => void;
  auth.tokenGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const restoring = restoreGithubSession();
  await Promise.resolve();
  await disconnectGithub();
  release();
  await expect(restoring).resolves.toBeUndefined();
  await expect(githubRequest("/user")).rejects.toThrow("Sign in with GitHub");
});

it("explains installation access when an existing backup repository is unavailable", async () => {
  auth.accessToken = "token";
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ id: 1, login: "onyx" }))
      .mockResolvedValueOnce(Response.json({ message: "Not Found" }, { status: 404 })),
  );
  await restoreGithubSession();
  await expect(
    validateGithubBackupRepository({
      githubAccountId: 1,
      githubAccountLogin: "onyx",
      owner: "onyx",
      repository: "vault",
      branch: "main",
      directory: "vault",
      updatedAt: new Date().toISOString(),
    }),
  ).rejects.toThrow("Install the Onyx GitHub App on onyx/vault");
});

it.each([
  [new Error("Network unavailable"), false],
  [new GithubRequestError(400, "Refresh token revoked"), true],
])("only forgets authentication after a permanent refresh rejection", async (error, cleared) => {
  auth.accessToken = "token";
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ id: 1, login: "onyx" }))
      .mockResolvedValueOnce(Response.json({ message: "Expired" }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ id: 1, login: "onyx" })),
  );
  await restoreGithubSession();
  auth.refreshError = error;
  await expect(githubRequest("/resource")).rejects.toMatchObject({ status: 401 });
  if (cleared) await expect(githubRequest("/user")).rejects.toThrow("Sign in");
  else await expect(githubRequest("/user")).resolves.toMatchObject({ id: 1 });
});

it("deletes obsolete remote manifest blobs on replacement backup without touching unrelated files", async () => {
  auth.accessToken = "token";
  vi.stubGlobal(
    "FileReader",
    class {
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      result: string | null = null;
      readAsDataURL(blob: Blob): void {
        void blob.text().then((text) => {
          this.result = `data:;base64,${btoa(text)}`;
          this.onload?.();
        });
      }
    },
  );
  const remoteSha = "a".repeat(40);
  const previousManifest = {
    version: 1,
    notes: [
      {
        id: "old",
        path: "notes/old.md",
        title: "Old",
        tags: [],
        revision: 1,
        size: 3,
        createdAt: "",
        updatedAt: "",
      },
    ],
    attachments: [],
  };
  let postedTree: Array<{ path: string; sha: string | null }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      const method = init?.method ?? "GET";
      if (url.pathname === "/user") return Response.json({ id: 1, login: "onyx" });
      if (url.pathname === "/repos/onyx/vault") {
        return Response.json({
          id: 1,
          name: "vault",
          full_name: "onyx/vault",
          private: true,
          default_branch: "main",
          owner: { login: "onyx" },
          permissions: { push: true },
        });
      }
      if (url.pathname === "/repos/onyx/vault/git/ref/heads/main") {
        return Response.json({ object: { sha: remoteSha } });
      }
      if (url.pathname === `/repos/onyx/vault/git/commits/${remoteSha}`) {
        return Response.json({ tree: { sha: "tree-remote" } });
      }
      if (url.pathname === "/repos/onyx/vault/git/trees/tree-remote") {
        return Response.json({
          sha: "tree-remote",
          truncated: false,
          tree: [
            { path: "README.md", type: "blob", sha: "readme-sha" },
            { path: "vault/.onyx.json", type: "blob", sha: "manifest-remote" },
            { path: "vault/notes/old.md", type: "blob", sha: "old-sha" },
          ],
        });
      }
      if (url.pathname === "/repos/onyx/vault/git/blobs/manifest-remote") {
        return Response.json({
          encoding: "base64",
          content: btoa(JSON.stringify(previousManifest)),
        });
      }
      if (url.pathname === "/repos/onyx/vault/git/blobs" && method === "POST") {
        return Response.json({ sha: "new-blob-sha" });
      }
      if (url.pathname === "/repos/onyx/vault/git/trees" && method === "POST") {
        postedTree = (
          JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
            tree: typeof postedTree;
          }
        ).tree;
        return Response.json({ sha: "new-tree-sha", truncated: false, tree: [] });
      }
      if (url.pathname === "/repos/onyx/vault/git/commits" && method === "POST") {
        return Response.json({ sha: "c".repeat(40), tree: { sha: "new-tree-sha" } });
      }
      if (url.pathname === "/repos/onyx/vault/git/refs/heads/main" && method === "PATCH") {
        return Response.json({ object: { sha: "c".repeat(40) } });
      }
      throw new Error(`Unexpected ${method} ${url.pathname}`);
    }),
  );
  await restoreGithubSession();
  const backupState = {
    branch: "main",
    directory: "vault",
    githubAccountId: 1,
    githubAccountLogin: "onyx",
    lastCommitSha: "b".repeat(40),
    owner: "onyx",
    repository: "vault",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
  const vault = {
    runBackupExclusive: <T>(task: () => Promise<T>) => task(),
    captureGithubBackup: vi.fn().mockResolvedValue({
      configuration: backupState,
      manifest: { version: 1, notes: [], attachments: [] },
      snapshot: { changes: [], operationIds: [] },
    }),
    recordPendingGithubCommit: vi.fn().mockResolvedValue(undefined),
    completeGithubBackup: vi.fn(async (nextState) => nextState),
  } as unknown as Vault;
  await backupVaultToGithub(vault, backupState, {
    replaceNewerBackup: true,
    reviewedHead: remoteSha,
  });
  expect(postedTree).toContainEqual({
    path: "vault/notes/old.md",
    mode: "100644",
    type: "blob",
    sha: null,
  });
  expect(postedTree.some((entry) => entry.path === "README.md")).toBe(false);
});

it("aborts a replacement backup without advancing the branch when the old manifest cannot be read", async () => {
  auth.accessToken = "token";
  const remoteSha = "a".repeat(40);
  const writes: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        "https://onyx.example",
      );
      const method = init?.method ?? "GET";
      if (method !== "GET") writes.push(`${method} ${url.pathname}`);
      if (url.pathname === "/user") {
        return Response.json({ id: 1, login: "onyx", name: "Onyx", avatar_url: "" });
      }
      if (url.pathname === "/repos/onyx/vault") {
        return Response.json({
          name: "vault",
          default_branch: "main",
          private: true,
          owner: { login: "onyx" },
          permissions: { push: true },
        });
      }
      if (url.pathname === "/repos/onyx/vault/git/ref/heads/main") {
        return Response.json({ object: { sha: remoteSha } });
      }
      if (url.pathname === `/repos/onyx/vault/git/commits/${remoteSha}`) {
        return Response.json({ sha: remoteSha, tree: { sha: "base-tree" } });
      }
      if (url.pathname === "/repos/onyx/vault/git/trees/base-tree") {
        return Response.json({
          sha: "base-tree",
          truncated: false,
          tree: [
            { path: "vault/.onyx.json", mode: "100644", type: "blob", sha: "manifest-sha" },
            { path: "vault/notes/old.md", mode: "100644", type: "blob", sha: "old-sha" },
          ],
        });
      }
      if (url.pathname === "/repos/onyx/vault/git/blobs/manifest-sha") {
        return new Response("Not Found", { status: 404 });
      }
      throw new Error(`Unexpected ${method} ${url.pathname}`);
    }),
  );
  await restoreGithubSession();
  const backupState = {
    branch: "main",
    directory: "vault",
    githubAccountId: 1,
    githubAccountLogin: "onyx",
    lastCommitSha: "b".repeat(40),
    owner: "onyx",
    repository: "vault",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
  const recordPendingGithubCommit = vi.fn().mockResolvedValue(undefined);
  const completeGithubBackup = vi.fn(async (nextState) => nextState);
  const vault = {
    runBackupExclusive: <T>(task: () => Promise<T>) => task(),
    captureGithubBackup: vi.fn().mockResolvedValue({
      configuration: backupState,
      manifest: { version: 1, notes: [], attachments: [] },
      snapshot: { changes: [], operationIds: [] },
    }),
    recordPendingGithubCommit,
    completeGithubBackup,
  } as unknown as Vault;
  await expect(
    backupVaultToGithub(vault, backupState, {
      replaceNewerBackup: true,
      reviewedHead: remoteSha,
    }),
  ).rejects.toThrow(/previous GitHub backup manifest/);
  expect(writes).toEqual([]);
  expect(recordPendingGithubCommit).not.toHaveBeenCalled();
  expect(completeGithubBackup).not.toHaveBeenCalled();
});

it("fails when GitHub pagination links cycle", async () => {
  auth.accessToken = "token";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        "https://onyx.example",
      );
      if (url.pathname === "/user") {
        return Response.json({ id: 1, login: "onyx", name: "Onyx", avatar_url: "" });
      }
      if (url.pathname === "/user/installations") {
        return Response.json(
          { installations: [{ id: 1 }] },
          {
            headers: {
              link: '<https://api.github.com/user/installations?per_page=100&page=1>; rel="next"',
            },
          },
        );
      }
      throw new Error(`Unexpected ${url.pathname}`);
    }),
  );
  await restoreGithubSession();
  await expect(listGithubRepositories()).rejects.toThrow(/repeated pagination link/);
});

it.each(["malformed-manifest", "missing-tree"] as const)(
  "aborts a replacement backup without writes on %s",
  async (failureMode) => {
    auth.accessToken = "token";
    const remoteSha = "a".repeat(40);
    const writes: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
          "https://onyx.example",
        );
        const method = init?.method ?? "GET";
        if (method !== "GET") writes.push(`${method} ${url.pathname}`);
        if (url.pathname === "/user") {
          return Response.json({ id: 1, login: "onyx", name: "Onyx", avatar_url: "" });
        }
        if (url.pathname === "/repos/onyx/vault") {
          return Response.json({
            name: "vault",
            default_branch: "main",
            private: true,
            owner: { login: "onyx" },
            permissions: { push: true },
          });
        }
        if (url.pathname === "/repos/onyx/vault/git/ref/heads/main") {
          return Response.json({ object: { sha: remoteSha } });
        }
        if (url.pathname === `/repos/onyx/vault/git/commits/${remoteSha}`) {
          return Response.json({ sha: remoteSha, tree: { sha: "base-tree" } });
        }
        if (url.pathname === "/repos/onyx/vault/git/trees/base-tree") {
          if (failureMode === "missing-tree") return new Response("Not Found", { status: 404 });
          return Response.json({
            sha: "base-tree",
            truncated: false,
            tree: [
              { path: "vault/.onyx.json", mode: "100644", type: "blob", sha: "manifest-sha" },
              { path: "vault/notes/old.md", mode: "100644", type: "blob", sha: "old-sha" },
            ],
          });
        }
        if (url.pathname === "/repos/onyx/vault/git/blobs/manifest-sha") {
          return Response.json({
            encoding: "base64",
            content: btoa(JSON.stringify({ version: 1, notes: [{}], attachments: [] })),
          });
        }
        throw new Error(`Unexpected ${method} ${url.pathname}`);
      }),
    );
    await restoreGithubSession();
    const backupState = {
      branch: "main",
      directory: "vault",
      githubAccountId: 1,
      githubAccountLogin: "onyx",
      lastCommitSha: "b".repeat(40),
      owner: "onyx",
      repository: "vault",
      updatedAt: "2026-10-01T00:00:00.000Z",
    };
    const vault = {
      runBackupExclusive: <T>(task: () => Promise<T>) => task(),
      captureGithubBackup: vi.fn().mockResolvedValue({
        configuration: backupState,
        manifest: { version: 1, notes: [], attachments: [] },
        snapshot: { changes: [], operationIds: [] },
      }),
      recordPendingGithubCommit: vi.fn().mockResolvedValue(undefined),
      completeGithubBackup: vi.fn(async (nextState) => nextState),
    } as unknown as Vault;
    await expect(
      backupVaultToGithub(vault, backupState, {
        replaceNewerBackup: true,
        reviewedHead: remoteSha,
      }),
    ).rejects.toThrow();
    expect(writes).toEqual([]);
  },
);

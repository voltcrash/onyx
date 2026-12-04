import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  createBackupKey,
  encryptBackupFile,
  forgetBackupKeys,
  LockedBackupError,
  unlockBackupKey,
} from "./backup-crypto.ts";
import {
  GithubBackupConflictError,
  backupVaultToGithub,
  restoreGithubSession,
  restoreVaultFromGithub,
} from "./github.ts";
import type { GithubBackupState, Vault, VaultBackupManifest } from "./storage/index.ts";

vi.mock("./auth-client.js", () => ({
  authClient: {
    getAccessToken: async () => ({ data: { accessToken: "token" }, error: null }),
    getSession: async () => ({ data: { session: {} }, error: null }),
  },
}));

afterEach(() => {
  forgetBackupKeys();
  vi.unstubAllGlobals();
});

async function encryptedFixture() {
  const remoteSha = "a".repeat(40),
    baseSha = "b".repeat(40);
  const blobs = new Map<string, Blob>();
  const manifests: VaultBackupManifest[] = [];
  for (const side of ["remote", "base"]) {
    const { key, encryption } = await createBackupKey("secret");
    const note = {
      id: side,
      path: `notes/${side}.md`,
      title: side,
      tags: [],
      revision: 1,
      size: 5,
      createdAt: "",
      updatedAt: "",
    };
    const manifest: VaultBackupManifest = {
      version: 1,
      notes: [note],
      attachments: [],
      encryption,
    };
    manifests.push(manifest);
    blobs.set(`${side}-manifest`, new Blob([JSON.stringify(manifest)]));
    blobs.set(`${side}-note`, await encryptBackupFile(new Blob([side]), key, note.path));
  }
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        "https://onyx.test",
      ).pathname;
      requests.push(path);
      if (path === "/user") return Response.json({ id: 1, login: "onyx" });
      if (path === "/repos/onyx/vault")
        return Response.json({
          owner: { login: "onyx" },
          name: "vault",
          private: true,
          permissions: { push: true },
        });
      if (path.endsWith("/git/ref/heads/main"))
        return Response.json({ object: { sha: remoteSha } });
      for (const [side, sha] of [
        ["remote", remoteSha],
        ["base", baseSha],
      ]) {
        if (path.endsWith(`/git/commits/${sha}`))
          return Response.json({ sha, tree: { sha: side } });
        if (path.endsWith(`/git/trees/${side}`))
          return Response.json({
            tree: [
              { path: "vault/.onyx.json", sha: `${side}-manifest`, type: "blob" },
              { path: `vault/notes/${side}.md`, sha: `${side}-note`, type: "blob" },
              { path: "vault/notes/remote-only.md", sha: "plaintext", type: "blob" },
              { path: "vault/attachments/orphan/file", sha: "plaintext", type: "blob" },
            ],
          });
      }
      const blob = blobs.get(path.split("/").at(-1)!);
      if (blob) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        return Response.json({ encoding: "base64", content: btoa(String.fromCharCode(...bytes)) });
      }
      if (path.endsWith("/git/blobs/plaintext"))
        return Response.json({ encoding: "base64", content: btoa("left behind") });
      if (init?.method === "POST")
        return Response.json({ message: "upload stopped" }, { status: 422 });
      return Response.json({ message: `Unexpected ${path}` }, { status: 422 });
    }),
  );
  vi.stubGlobal(
    "FileReader",
    class {
      result = "";
      onload?: () => void;
      readAsDataURL(blob: Blob) {
        void blob.arrayBuffer().then((buffer) => {
          this.result = `data:;base64,${btoa(String.fromCharCode(...new Uint8Array(buffer)))}`;
          this.onload?.();
        });
      }
    },
  );
  await restoreGithubSession();
  const state: GithubBackupState = {
    owner: "onyx",
    repository: "vault",
    branch: "main",
    directory: "vault",
    githubAccountId: 1,
    githubAccountLogin: "onyx",
    updatedAt: "",
    lastCommitSha: baseSha,
  };
  let configuration: GithubBackupState = state;
  const restoreBackup = vi.fn(async (_files, options) => {
    if (options?.githubBackup) configuration = options.githubBackup;
  });
  const vault = {
    runBackupExclusive: <T>(task: () => Promise<T>) => task(),
    getVersion: async () => 1,
    restoreBackup,
    captureGithubBackup: async () => ({
      configuration,
      manifest: { version: 1, notes: [], attachments: [] },
      snapshot: { changes: [], operationIds: [] },
    }),
    recordPendingGithubCommit: vi.fn().mockResolvedValue(undefined),
    completeGithubBackup: vi.fn(async (nextState) => nextState),
  } as unknown as Vault;
  return { vault, state, remoteSha, restoreBackup, requests, manifests };
}

it.each(["restore", "merge"])(
  "ignores unlisted plaintext files in an encrypted %s",
  async (mode) => {
    const { vault, state, remoteSha, restoreBackup, requests } = await encryptedFixture();
    if (mode === "restore") await restoreVaultFromGithub(vault, state, remoteSha);
    else
      await expect(backupVaultToGithub(vault, state, { mergeNewerBackup: true })).rejects.toThrow(
        "upload stopped",
      );
    expect(restoreBackup).toHaveBeenCalledOnce();
    const files = restoreBackup.mock.calls[0][0];
    expect(files.map((file: { path: string }) => file.path)).toEqual(["notes/remote.md"]);
    expect(await files[0].contents.text()).toBe("remote");
    expect(requests.some((path) => path.endsWith("/git/blobs/plaintext"))).toBe(false);
  },
);

it("unlocks remote and base descriptors separately before merging", async () => {
  const { vault, state, restoreBackup, manifests } = await encryptedFixture();
  forgetBackupKeys();
  const requestPassphrase = vi.fn().mockResolvedValue("secret");
  await expect(
    backupVaultToGithub(vault, state, { mergeNewerBackup: true, requestPassphrase }),
  ).rejects.toThrow("upload stopped");
  expect(requestPassphrase.mock.calls.map(([descriptor]) => descriptor)).toEqual(
    manifests.map((manifest) => manifest.encryption),
  );
  expect(restoreBackup).toHaveBeenCalledOnce();
});

it.each(["wrong", undefined])(
  "leaves local data untouched when merge unlock returns %s",
  async (passphrase) => {
    const { vault, state, restoreBackup } = await encryptedFixture();
    forgetBackupKeys();
    const requestPassphrase = vi.fn().mockResolvedValue(passphrase);
    await expect(
      backupVaultToGithub(vault, state, { mergeNewerBackup: true, requestPassphrase }),
    ).rejects.toThrow();
    expect(requestPassphrase).toHaveBeenCalledOnce();
    expect(restoreBackup).not.toHaveBeenCalled();
  },
);

it("notifies the workspace immediately after local merge and before uploading", async () => {
  const { vault, state, restoreBackup, requests } = await encryptedFixture();
  const onLocalMerge = vi.fn(async () => {
    expect(restoreBackup).toHaveBeenCalledOnce();
    expect(requests.some((path) => path.endsWith("/git/blobs"))).toBe(false);
  });
  await expect(
    backupVaultToGithub(vault, state, { mergeNewerBackup: true, onLocalMerge }),
  ).rejects.toThrow("upload stopped");
  expect(onLocalMerge).toHaveBeenCalledOnce();
});

it("allows a read-only preview after unlocking the remote and base backups", async () => {
  const { vault, state, restoreBackup, requests, manifests } = await encryptedFixture();
  forgetBackupKeys();
  const conflict = await backupVaultToGithub(vault, state).catch((error: unknown) => error);
  if (!(conflict instanceof GithubBackupConflictError)) throw new Error("Expected conflict");
  for (const manifest of manifests) {
    await expect(conflict.preview()).rejects.toBeInstanceOf(LockedBackupError);
    await unlockBackupKey(manifest.encryption!, "secret");
  }
  await expect(conflict.preview()).resolves.toMatchObject([
    { id: "remote", remoteChange: "Added" },
  ]);
  expect(requests.some((path) => path.endsWith("/git/blobs/plaintext"))).toBe(false);
  expect(restoreBackup).not.toHaveBeenCalled();
});

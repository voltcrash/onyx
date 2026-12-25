const CONCURRENT_WRITES = 8;

export interface VaultFileStorage {
  listFiles(): Promise<Array<{ contents: Blob; path: string }>>;
  read(path: string): Promise<File>;
  readText(path: string): Promise<string>;
  remove(path: string, options?: { recursive?: boolean; ignoreMissing?: boolean }): Promise<void>;
  replace(
    files: Array<{ contents: Blob; path: string }>,
    commit: (generation?: string) => Promise<void>,
  ): Promise<void>;
  write(path: string, contents: Blob): Promise<void>;
  writeText(path: string, contents: string): Promise<void>;
}

export class VaultFilesystem implements VaultFileStorage {
  readonly #root: FileSystemDirectoryHandle;

  private constructor(root: FileSystemDirectoryHandle) {
    this.#root = root;
  }

  static async open(directoryName: string): Promise<VaultFilesystem> {
    if (!navigator.storage?.getDirectory) {
      throw new Error("Origin private file system is not available in this browser");
    }

    const storageRoot = await navigator.storage.getDirectory();
    const root = await storageRoot.getDirectoryHandle(directoryName, { create: true });
    await root.getDirectoryHandle("notes", { create: true });
    await root.getDirectoryHandle("attachments", { create: true });
    return new VaultFilesystem(root);
  }

  static async fromDirectory(root: FileSystemDirectoryHandle): Promise<VaultFilesystem> {
    await root.getDirectoryHandle("notes", { create: true });
    await root.getDirectoryHandle("attachments", { create: true });
    const filesystem = new VaultFilesystem(root);
    await filesystem.recover();
    return filesystem;
  }

  async writeText(path: string, contents: string): Promise<void> {
    await this.write(path, new Blob([contents], { type: "text/markdown;charset=utf-8" }));
  }

  async write(path: string, contents: Blob): Promise<void> {
    const { directory, name } = await this.#resolveParent(path, true);
    const handle = await directory.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(contents);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
  }

  async readText(path: string): Promise<string> {
    return (await this.read(path)).text();
  }

  async read(path: string): Promise<File> {
    const { directory, name } = await this.#resolveParent(path, false);
    return (await directory.getFileHandle(name)).getFile();
  }

  async remove(
    path: string,
    options?: { recursive?: boolean; ignoreMissing?: boolean },
  ): Promise<void> {
    try {
      const { directory, name } = await this.#resolveParent(path, false);
      await directory.removeEntry(name, { recursive: options?.recursive });
    } catch (error) {
      if (options?.ignoreMissing && error instanceof DOMException && error.name === "NotFoundError")
        return;
      throw error;
    }
  }

  async replace(
    files: Array<{ contents: Blob; path: string }>,
    commit: (generation?: string) => Promise<void>,
  ): Promise<void> {
    const generation = crypto.randomUUID();
    const recoveryRoot = await this.#root.getDirectoryHandle(".onyx-recovery", { create: true });
    const recovery = new VaultFilesystem(recoveryRoot);
    await recovery.#replaceFiles(await this.listFiles());
    await this.writeText(".onyx-replacement.json", JSON.stringify({ generation }));
    try {
      await this.#replaceFiles(files);
      await commit(generation);
    } catch (error) {
      try {
        await this.recover();
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Vault recovery is required before more writes",
        );
      }
      throw error;
    }
    await this.#finishReplacement().catch(() => undefined);
  }

  /** Finishes or undoes an interrupted replacement. The commit is looked up only if there is one. */
  async recover(committedGeneration?: () => Promise<string | undefined>): Promise<void> {
    let generation: string;
    try {
      const record = JSON.parse(await this.readText(".onyx-replacement.json")) as {
        generation: string;
      };
      if (typeof record.generation !== "string") throw new Error("Invalid vault recovery journal");
      generation = record.generation;
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") return;
      throw error;
    }
    if (generation !== (await committedGeneration?.())) {
      const root = await this.#root.getDirectoryHandle(".onyx-recovery");
      await this.#replaceFiles(await new VaultFilesystem(root).listFiles());
    }
    await this.#finishReplacement();
  }

  async #finishReplacement(): Promise<void> {
    await this.#root.removeEntry(".onyx-replacement.json").catch(ignoreMissing);
    await this.#root.removeEntry(".onyx-recovery", { recursive: true }).catch(ignoreMissing);
  }

  async #replaceFiles(files: Array<{ contents: Blob; path: string }>): Promise<void> {
    const snapshots = await Promise.all(
      files.map(async (file) => ({
        path: file.path,
        contents: new Blob([await file.contents.arrayBuffer()], { type: file.contents.type }),
      })),
    );
    await this.#root.removeEntry("notes", { recursive: true }).catch(ignoreMissing);
    await this.#root.removeEntry("attachments", { recursive: true }).catch(ignoreMissing);
    await this.#root.getDirectoryHandle("notes", { create: true });
    await this.#root.getDirectoryHandle("attachments", { create: true });
    await writeTogether(snapshots, (file) => this.write(file.path, file.contents));
  }

  async listFiles(): Promise<Array<{ contents: Blob; path: string }>> {
    const files = await Promise.all(
      ["notes", "attachments"].map(async (name) =>
        collectFiles(await this.#root.getDirectoryHandle(name, { create: true }), name),
      ),
    );
    return files.flat();
  }

  async #resolveParent(
    path: string,
    create: boolean,
  ): Promise<{ directory: FileSystemDirectoryHandle; name: string }> {
    const parts = path.split("/").filter(Boolean);
    const name = parts.pop();
    if (!name || [name, ...parts].some((part) => part === "." || part === "..")) {
      throw new Error(`Invalid vault path: ${path}`);
    }

    let directory = this.#root;
    for (const part of parts) {
      directory = await directory.getDirectoryHandle(part, { create });
    }
    return { directory, name };
  }
}

export class MirroredVaultFilesystem implements VaultFileStorage {
  #mirror?: VaultFilesystem;

  constructor(
    readonly fallback: VaultFilesystem,
    private readonly onMirrorUnavailable: (reason: "error" | "permission") => void,
  ) {}

  attach(mirror: VaultFilesystem): void {
    this.#mirror = mirror;
  }

  detach(): void {
    this.#mirror = undefined;
  }

  listFiles(): Promise<Array<{ contents: Blob; path: string }>> {
    return this.fallback.listFiles();
  }

  read(path: string): Promise<File> {
    return this.fallback.read(path);
  }

  readText(path: string): Promise<string> {
    return this.fallback.readText(path);
  }

  async write(path: string, contents: Blob): Promise<void> {
    await this.fallback.write(path, contents);
    await this.#runMirror((mirror) => mirror.write(path, contents));
  }

  async writeText(path: string, contents: string): Promise<void> {
    await this.fallback.writeText(path, contents);
    await this.#runMirror((mirror) => mirror.writeText(path, contents));
  }

  async remove(
    path: string,
    options?: { recursive?: boolean; ignoreMissing?: boolean },
  ): Promise<void> {
    await this.fallback.remove(path, options);
    await this.#runMirror((mirror) => mirror.remove(path, options));
  }

  async replace(
    files: Array<{ contents: Blob; path: string }>,
    commit: (generation?: string) => Promise<void>,
  ): Promise<void> {
    const snapshots = this.#mirror
      ? await Promise.all(
          files.map(async ({ path, contents }) => ({
            path,
            contents: new Blob([await contents.arrayBuffer()], { type: contents.type }),
          })),
        )
      : files;
    await this.fallback.replace(snapshots, commit);
    await this.#runMirror((mirror) => mirror.replace(snapshots, async () => undefined));
  }

  async #runMirror(operation: (mirror: VaultFilesystem) => Promise<void>): Promise<void> {
    const mirror = this.#mirror;
    if (!mirror) return;
    try {
      await operation(mirror);
    } catch (error) {
      this.detach();
      this.onMirrorUnavailable(isPermissionError(error) ? "permission" : "error");
    }
  }
}

function isPermissionError(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "NotAllowedError" || error.name === "SecurityError")
  );
}

async function collectFiles(
  directory: FileSystemDirectoryHandle,
  prefix: string,
): Promise<Array<{ contents: Blob; path: string }>> {
  const entries: Array<[string, FileSystemDirectoryHandle | FileSystemFileHandle]> = [];
  for await (const entry of directory.entries()) entries.push(entry);
  const files = await Promise.all(
    entries.map(async ([name, handle]) => {
      const path = `${prefix}/${name}`;
      if (handle.kind === "directory") return collectFiles(handle, path);
      return [{ contents: await handle.getFile(), path }];
    }),
  );
  return files.flat();
}

/** Runs a few writes at once. After a failure, it returns only when none is still writing. */
async function writeTogether<T>(items: T[], write: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failed = false;
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(items.length, CONCURRENT_WRITES) }, async () => {
      while (next < items.length && !failed) {
        try {
          await write(items[next++]!);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

function ignoreMissing(error: unknown): void {
  if (error instanceof DOMException && error.name === "NotFoundError") return;
  throw error;
}

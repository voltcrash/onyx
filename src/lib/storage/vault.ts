import { repairNoteFiles } from "./repair.js";
import { findUnlinkedMentions, type NoteMention } from "../note-insights.ts";
import {
  createSearchPostings,
  VaultDatabase,
  type SearchDocument,
  type SearchPosting,
} from "./database.js";
import { detectBrowserStorageSupport } from "../browser-storage.js";
import {
  normalizeAttachmentFolder,
  titleFromMarkdown,
  rewriteLocalLinks,
} from "../markdown-utils.js";
import { isPathWithin, movePath, noteFilePath, parentPath } from "../paths.js";
import { createWikiLinkResolver, linksToNote, rewriteMovedWikiLinks } from "../wikilinks.js";
import { extractTags, normalizeTag, parseSearchQuery } from "../tags.js";
import { VaultCoordination } from "./coordination.js";
import { MirroredVaultFilesystem, VaultFilesystem } from "./filesystem.js";
import type {
  AddAttachmentInput,
  AttachmentMetadata,
  BackupOperation,
  FolderMetadata,
  GithubBackupState,
  ImportNoteInput,
  Note,
  NoteMetadata,
  NoteSnapshot,
  SaveNoteInput,
  VaultOptions,
  VaultBackupSnapshot,
  VaultBackupManifest,
  VaultRestoreFile,
  VaultRestoreResult,
  VaultSearchResult,
  VaultStorageUsage,
  VaultFileStorageStatus,
  VaultFileTree,
  VaultChangeEvent,
  VaultOperationContext,
  VaultOperationOptions,
} from "./types.js";
import { VaultConflictError, githubTargetKey } from "./types.js";

const DEFAULT_DATABASE_NAME = "onyx-vault";
const DEFAULT_DIRECTORY_NAME = "onyx";

const DERIVED_TAGS_VERSION = 1;

/** Trashed notes are permanently deleted after 30 days. */
export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;

export class Vault {
  readonly #database: VaultDatabase;
  readonly #filesystem: MirroredVaultFilesystem;
  readonly #coordination: VaultCoordination;
  #nativeDirectoryName?: string;
  #nativeHandle?: FileSystemDirectoryHandle;
  #storageReady = false;
  #nativeDirectoryPermission: VaultFileStorageStatus["nativeDirectoryPermission"];
  #activeOperation?: VaultOperationContext;
  readonly #pendingNoteFiles = new Set<string>();
  readonly #backupCoordination: VaultCoordination;

  private constructor(
    database: VaultDatabase,
    filesystem: MirroredVaultFilesystem,
    coordination: VaultCoordination,
    backupCoordination: VaultCoordination,
  ) {
    this.#database = database;
    this.#filesystem = filesystem;
    this.#coordination = coordination;
    this.#backupCoordination = backupCoordination;
    this.#nativeDirectoryPermission = detectBrowserStorageSupport().directoryPicker
      ? "not-configured"
      : "unsupported";
  }

  static async open(options: VaultOptions = {}): Promise<Vault> {
    assertBrowser();
    const support = detectBrowserStorageSupport();
    if (!support.indexedDb) {
      throw new Error(
        "IndexedDB is unavailable. Onyx cannot save or index notes in this browser. Try a current browser outside private mode.",
      );
    }
    if (!support.opfs) {
      throw new Error(
        "Origin private file storage (OPFS) is unavailable. Onyx cannot save note files in this browser. Try a current browser outside private mode.",
      );
    }

    let database: VaultDatabase;
    try {
      database = await VaultDatabase.open(options.databaseName ?? DEFAULT_DATABASE_NAME);
    } catch (cause) {
      throw new Error(
        "IndexedDB could not be opened. Check this site's browser storage permissions or leave private mode, then reload.",
        { cause },
      );
    }
    let vault: Vault | undefined;
    try {
      const opfs = await VaultFilesystem.open(options.directoryName ?? DEFAULT_DIRECTORY_NAME);
      const coordination = new VaultCoordination(
        options.databaseName ?? DEFAULT_DATABASE_NAME,
        options.directoryName ?? DEFAULT_DIRECTORY_NAME,
      );
      const filesystem = new MirroredVaultFilesystem(opfs, (reason) => {
        if (vault) vault.#nativeDirectoryPermission = reason === "permission" ? "prompt" : "error";
      });
      vault = new Vault(
        database,
        filesystem,
        coordination,
        new VaultCoordination(
          options.databaseName ?? DEFAULT_DATABASE_NAME,
          `${options.directoryName ?? DEFAULT_DIRECTORY_NAME}:backups`,
        ),
      );
      await vault.#restoreNativeDirectory();
      // Tags only make search and filtering better, so a failed backfill must not block opening.
      await vault.#deriveMissingTags().catch(() => undefined);
      return vault;
    } catch (cause) {
      if (vault) {
        await vault.close().catch(() => undefined);
        throw cause;
      }
      database.close();
      throw new Error(
        "Origin private file storage (OPFS) could not be opened. Check this site's browser storage permissions or leave private mode, then reload.",
        { cause },
      );
    }
  }

  getFileStorageStatus(): VaultFileStorageStatus {
    return {
      pendingNoteFiles: this.#pendingNoteFiles.size,
      nativeDirectoryAvailable: detectBrowserStorageSupport().directoryPicker,
      nativeDirectoryName: this.#nativeDirectoryName,
      nativeDirectoryPermission: this.#nativeDirectoryPermission,
      mode: this.#nativeDirectoryPermission === "granted" ? "native-directory" : "opfs",
    };
  }

  async connectNativeDirectory(): Promise<VaultFileStorageStatus> {
    if (typeof globalThis.showDirectoryPicker !== "function") return this.getFileStorageStatus();
    const handle = await globalThis.showDirectoryPicker({ id: "onyx-vault", mode: "readwrite" });
    const permission = await handle.requestPermission({ mode: "readwrite" });
    if (permission !== "granted") {
      return this.getFileStorageStatus();
    }
    return this.#withLock(async () => {
      const nativeFilesystem = await VaultFilesystem.fromDirectory(handle);
      await nativeFilesystem.replace(await this.#listCommittedFiles(), async () => undefined);
      await this.#database.setNativeDirectoryHandle(handle);
      this.#filesystem.attach(nativeFilesystem);
      this.#nativeHandle = handle;
      this.#storageReady = true;
      this.#nativeDirectoryName = handle.name;
      this.#nativeDirectoryPermission = "granted";
      return this.getFileStorageStatus();
    });
  }

  async disconnectNativeDirectory(): Promise<VaultFileStorageStatus> {
    return this.#withLock(async () => {
      await this.#database.deleteNativeDirectoryHandle();
      this.#filesystem.detach();
      this.#nativeHandle = undefined;
      this.#nativeDirectoryName = undefined;
      this.#nativeDirectoryPermission = detectBrowserStorageSupport().directoryPicker
        ? "not-configured"
        : "unsupported";
      return this.getFileStorageStatus();
    });
  }

  async close(): Promise<void> {
    await this.#backupCoordination.close();
    await this.#coordination.close();
    this.#database.close();
  }

  runBackupExclusive<T>(task: () => Promise<T>): Promise<T> {
    return this.#backupCoordination.runExclusive(task);
  }

  getVersion(): Promise<number> {
    return this.#withLock(() => this.#getVaultVersion());
  }

  async verifyNoteFiles(): Promise<void> {
    let afterId: string | undefined;
    do {
      afterId = await this.#withLock(() => this.#repairNoteFileBatch(afterId));
    } while (afterId !== undefined);
  }

  async #repairNoteFileBatch(afterId?: string): Promise<string | undefined> {
    const { files, lastId } = await this.#database.getNoteFileBatch(afterId);
    await repairNoteFiles(files, this.#filesystem, this.#pendingNoteFiles);
    return lastId;
  }

  async #listCommittedFiles(): Promise<Array<{ path: string; contents: Blob }>> {
    const [files, notes, contents] = await Promise.all([
      this.#filesystem.listFiles(),
      this.#database.getNotes(),
      this.#database.getNoteContents(),
    ]);
    // OPFS can contain an interrupted write until verification reaches the note.
    const byPath = new Map(files.map((file) => [file.path, file]));
    const markdownById = new Map(contents.map((note) => [note.noteId, note.markdown]));
    for (const { id, path } of notes) {
      const markdown = markdownById.get(id);
      if (markdown !== undefined) byPath.set(path, { path, contents: new Blob([markdown]) });
    }
    return [...byPath.values()];
  }

  subscribe(listener: (event: VaultChangeEvent) => void): () => void {
    return this.#coordination.subscribe(listener);
  }

  runExclusive<T>(task: (context: VaultOperationContext) => Promise<T>): Promise<T> {
    return this.#withLock(task);
  }

  // Notes saved before tags were derived from their text get them once per vault.
  async #deriveMissingTags(): Promise<void> {
    if ((await this.#database.getDerivedTagsVersion()) >= DERIVED_TAGS_VERSION) return;
    await this.#withLock(async () => {
      const entries = [];
      for (const note of await this.#database.getNotes()) {
        const markdown =
          (await this.#database.getNoteMarkdown(note.id)) ??
          (await this.#filesystem.readText(note.path).catch(() => ""));
        const tags = extractTags(markdown);
        if (tags.join("\n") === note.tags.join("\n")) continue;
        const updated = { ...note, tags };
        const searchDocument = toSearchDocument(updated, markdown);
        entries.push({
          note: updated,
          searchDocument,
          searchPostings: createSearchPostings(searchDocument),
        });
      }
      await this.#database.updateDerivedTags(entries, DERIVED_TAGS_VERSION);
    });
  }

  async requestPersistentStorage(): Promise<boolean> {
    try {
      const storage = navigator.storage;
      return typeof storage?.persist === "function" ? await storage.persist() : false;
    } catch {
      return false;
    }
  }

  async isStoragePersistent(): Promise<boolean> {
    try {
      const storage = navigator.storage;
      return typeof storage?.persisted === "function" ? await storage.persisted() : false;
    } catch {
      return false;
    }
  }

  async getStorageUsage(): Promise<VaultStorageUsage> {
    return this.#withLock(async () => {
      const [notes, attachments, persistent, estimate] = await Promise.all([
        this.#database.getNotes(),
        this.#database.getAttachments(),
        this.isStoragePersistent(),
        navigator.storage.estimate?.() ?? Promise.resolve({} as StorageEstimate),
      ]);
      return {
        attachmentBytes: attachments.reduce((total, attachment) => total + attachment.size, 0),
        attachmentCount: attachments.length,
        noteBytes: notes.reduce((total, note) => total + note.size, 0),
        noteCount: notes.length,
        persistent,
        persistentStorageAvailable:
          typeof navigator.storage?.persist === "function" &&
          typeof navigator.storage?.persisted === "function",
        quota: estimate.quota,
        usage: estimate.usage,
        fileStorage: this.getFileStorageStatus(),
      };
    });
  }

  async #restoreNativeDirectory(): Promise<void> {
    await this.#withLock(async () => {
      await this.#filesystem.fallback.recover(await this.#database.getFileGeneration());
      await this.#syncNativeDirectory();
      this.#storageReady = true;
    });
  }

  async #syncNativeDirectory(): Promise<void> {
    if (!detectBrowserStorageSupport().directoryPicker) return;
    try {
      const handle = await this.#database.getNativeDirectoryHandle();
      if (!handle) {
        this.#filesystem.detach();
        this.#nativeHandle = undefined;
        this.#nativeDirectoryName = undefined;
        this.#nativeDirectoryPermission = "not-configured";
        return;
      }
      this.#nativeDirectoryName = handle.name;
      const permission = await handle.queryPermission({ mode: "readwrite" });
      const same =
        this.#nativeHandle &&
        (this.#nativeHandle === handle || (await this.#nativeHandle.isSameEntry(handle)));
      if (same && permission === "granted" && this.#nativeDirectoryPermission === "granted") return;
      this.#filesystem.detach();
      this.#nativeHandle = undefined;
      this.#nativeDirectoryPermission = permission;
      if (permission !== "granted") return;
      const mirror = await VaultFilesystem.fromDirectory(handle);
      await mirror.replace(await this.#listCommittedFiles(), async () => undefined);
      this.#filesystem.attach(mirror);
      this.#nativeHandle = handle;
    } catch {
      this.#filesystem.detach();
      this.#nativeHandle = undefined;
      this.#nativeDirectoryPermission = "error";
    }
  }

  listNoteSnapshots(noteId: string): Promise<NoteSnapshot[]> {
    return this.#database.getNoteSnapshots(noteId);
  }

  async restoreNoteSnapshot(noteId: string, snapshotId: string): Promise<void> {
    const snapshot = (await this.listNoteSnapshots(noteId)).find(
      (snapshot) => snapshot.id === snapshotId,
    );
    if (!snapshot) throw new Error("That snapshot no longer exists");
    await this.updateFileTree((tree) => {
      const note = tree.notes.find((note) => note.id === noteId && !note.deletedAt);
      if (!note) throw new Error("The note no longer exists");
      note.markdown = snapshot.markdown;
      note.title = titleFromMarkdown(snapshot.markdown);
    });
  }

  async saveNote(input: SaveNoteInput, options: VaultOperationOptions = {}): Promise<Note> {
    const id = input.id ?? crypto.randomUUID();
    return this.#withLock(async () => {
      const existing = await this.#database.getNote(id);
      const actualRevision = existing?.revision ?? 0;
      if (input.expectedRevision !== undefined && input.expectedRevision !== actualRevision) {
        throw new VaultConflictError(id, input.expectedRevision, actualRevision);
      }

      if (existing?.deletedAt) throw new Error("Restore the note from Trash before editing it");
      if (input.sourcePath) {
        const occupied = (await this.#database.getNotes()).some(
          (note) =>
            note.id !== id &&
            !note.deletedAt &&
            note.sourcePath?.toLocaleLowerCase() === input.sourcePath!.toLocaleLowerCase(),
        );
        if (occupied) throw new Error("A note already uses that file path");
      }
      const now = new Date().toISOString();
      const path = existing?.path ?? `notes/${id}.md`;
      const markdown = input.markdown;
      const metadata: NoteMetadata = {
        id,
        title: input.title.trim() || "Untitled",
        path,
        tags: extractTags(markdown),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        revision: actualRevision + 1,
        size: utf8ByteLength(markdown),
        sourcePath: input.sourcePath ?? existing?.sourcePath,
        ...(existing?.pinned ? { pinned: true } : {}),
        // Saving a trashed note must not resurrect it; trash state only changes via trash/restore.
        ...(existing?.deletedAt ? { deletedAt: existing.deletedAt } : {}),
      };

      const previousMarkdown = existing
        ? ((await this.#database.getNoteMarkdown(id)) ?? (await this.#filesystem.readText(path)))
        : undefined;
      let fileSaved = true;
      try {
        await this.#filesystem.writeText(path, markdown);
      } catch (error) {
        if (!isQuotaExceededError(error)) throw error;
        fileSaved = false;
      }
      try {
        const searchDocument = toSearchDocument(metadata, markdown);
        await this.#database.putNote(
          metadata,
          markdown,
          searchDocument,
          createSearchPostings(searchDocument),
          {
            id: crypto.randomUUID(),
            kind: "note:upsert",
            entityId: id,
            noteId: id,
            path,
            revision: metadata.revision,
            createdAt: now,
          },
        );
      } catch (error) {
        if (fileSaved && !(error instanceof VaultConflictError)) {
          await this.#restoreNoteFile(path, previousMarkdown, error);
        }
        throw error;
      }
      if (fileSaved) this.#pendingNoteFiles.delete(id);
      else this.#pendingNoteFiles.add(id);
      this.#publish({ kind: "note", noteId: id });
      return { ...metadata, markdown };
    }, options.context);
  }

  async getNote(id: string): Promise<Note | undefined> {
    return this.#withLock(async () => {
      const metadata = await this.#database.getNote(id);
      if (!metadata) return undefined;
      const markdown =
        (await this.#database.getNoteMarkdown(id)) ??
        (await this.#filesystem.readText(metadata.path));
      return { ...metadata, markdown };
    });
  }

  async setNotePinned(noteId: string, pinned: boolean): Promise<boolean> {
    const changed = await this.#withLock(() => this.#database.setNotePinned(noteId, pinned));
    if (changed) this.#publish({ kind: "note", noteId });
    return changed;
  }

  async listNotes(): Promise<NoteMetadata[]> {
    return this.#withLock(async () => activeNotes(await this.#database.getNotes()));
  }

  /** Reads backlinks and mentions from one consistent vault snapshot. */
  async listNoteConnections(noteId: string): Promise<{
    backlinks: NoteMetadata[];
    mentions: Array<NoteMention & { noteId: string; title: string }>;
  }> {
    return this.#withLock(async () => {
      const [notes, contents] = await Promise.all([
        this.#database.getNotes().then(activeNotes),
        this.#database.getNoteContents(),
      ]);
      const target = notes.find((note) => note.id === noteId);
      if (!target) return { backlinks: [], mentions: [] };
      const names = [
        target.title,
        noteFilePath(target)
          .replace(/^.*\//, "")
          .replace(/\.(?:md|markdown)$/i, ""),
      ];
      const byId = new Map(contents.map((note) => [note.noteId, note.markdown]));
      const mentions = notes
        .filter((note) => note.id !== noteId)
        .flatMap((note) =>
          findUnlinkedMentions(byId.get(note.id) ?? "", names).map((mention) => ({
            ...mention,
            noteId: note.id,
            title: note.title,
          })),
        );
      const resolve = createWikiLinkResolver(notes);
      const backlinks = notes
        .filter(
          (note) =>
            note.id !== noteId &&
            linksToNote(byId.get(note.id) ?? "", noteFilePath(note), target, notes, resolve),
        )
        .sort((left, right) => left.title.localeCompare(right.title));
      return { backlinks, mentions };
    });
  }

  async linkMention(sourceId: string, targetId: string, start: number, end: number): Promise<void> {
    await this.updateFileTree((tree) => {
      const source = tree.notes.find((note) => note.id === sourceId && !note.deletedAt);
      const target = tree.notes.find((note) => note.id === targetId && !note.deletedAt);
      if (!source || !target) throw new Error("The note no longer exists");
      const name = noteFilePath(target).replace(/\.(?:md|markdown)$/i, "");
      const mention = findUnlinkedMentions(source.markdown, [
        target.title,
        name.replace(/^.*\//, ""),
      ]).find((mention) => mention.start === start && mention.end === end);
      if (!mention) throw new Error("That mention changed. Refresh the note before linking it.");
      source.markdown =
        source.markdown.slice(0, start) +
        `[[${name}|${mention.text}]]` +
        source.markdown.slice(end);
    });
  }

  async listTrashedNotes(): Promise<NoteMetadata[]> {
    return this.#withLock(async () => trashedNotes(await this.#database.getNotes()));
  }

  /** Reads the notes, trash, folders, and attachments under one lock and one metadata read. */
  async #readFileTree(): Promise<VaultFileTree> {
    const [notes, attachments, folders] = await Promise.all([
      this.#database.getNotes(),
      this.#database.getAttachments(),
      this.#database.getFileFolders(),
    ]);
    return {
      notes: activeNotes(notes),
      trashedNotes: trashedNotes(notes),
      folders,
      attachments: untrashedAttachments(notes, attachments),
    };
  }

  listFileTree(): Promise<VaultFileTree> {
    return this.#withLock(() => this.#readFileTree());
  }

  ensureInitialNote(create: () => Promise<SaveNoteInput> | SaveNoteInput): Promise<VaultFileTree> {
    return this.#withLock(async (context) => {
      const tree = await this.#readFileTree();
      if (tree.notes.length > 0) return tree;
      await this.saveNote(await create(), { context });
      return this.#readFileTree();
    });
  }

  /** Moves a note to the trash, keeping its files so it can be restored. */
  async trashNote(noteId: string): Promise<boolean> {
    return this.#withLock(async () => {
      const note = await this.#database.getNote(noteId);
      if (!note || note.deletedAt) return false;
      const attachments = await this.#database.getAttachments(noteId);
      const now = new Date().toISOString();
      const attachmentOperations: BackupOperation[] = attachments.map(
        (attachment): BackupOperation => ({
          id: crypto.randomUUID(),
          kind: "attachment:delete",
          entityId: attachment.id,
          noteId,
          path: attachment.path,
          revision: 1,
          createdAt: now,
        }),
      );
      const operation: BackupOperation = {
        id: crypto.randomUUID(),
        kind: "note:delete",
        entityId: noteId,
        noteId,
        path: note.path,
        revision: note.revision + 1,
        createdAt: now,
      };
      const trashed = await this.#database.trashNote(
        noteId,
        now,
        now,
        operation,
        attachmentOperations,
      );
      if (trashed) this.#publish({ kind: "note", noteId });
      return trashed;
    });
  }

  /** Restores a trashed note to its former folder, renaming on path conflicts. */
  async restoreNote(noteId: string): Promise<boolean> {
    return this.#withLock(async () => {
      const note = await this.#database.getNote(noteId);
      if (!note || !note.deletedAt) return false;
      const [notes, attachments] = await Promise.all([
        this.#database.getNotes(),
        this.#database.getAttachments(noteId),
      ]);
      const now = new Date().toISOString();
      const taken = new Set(
        notes
          .filter((candidate) => candidate.id !== noteId && !candidate.deletedAt)
          .flatMap((candidate) =>
            candidate.sourcePath ? [candidate.sourcePath.toLocaleLowerCase()] : [],
          ),
      );
      const sourcePath =
        note.sourcePath && taken.has(note.sourcePath.toLocaleLowerCase())
          ? uniqueRestoreSourcePath(note.sourcePath, taken)
          : undefined;
      const attachmentOperations: BackupOperation[] = attachments.map(
        (attachment): BackupOperation => ({
          id: crypto.randomUUID(),
          kind: "attachment:upsert",
          entityId: attachment.id,
          noteId,
          path: attachment.path,
          revision: 1,
          createdAt: now,
        }),
      );
      const operation: BackupOperation = {
        id: crypto.randomUUID(),
        kind: "note:upsert",
        entityId: noteId,
        noteId,
        path: note.path,
        revision: note.revision + 1,
        createdAt: now,
      };
      const restored = await this.#database.restoreNote(
        noteId,
        now,
        operation,
        attachmentOperations,
        sourcePath,
      );
      if (restored) this.#publish({ kind: "note", noteId });
      return restored;
    });
  }

  /** Permanently deletes one trashed note and its files. Cannot be undone. */
  async purgeNote(noteId: string, expectedDeletedAt?: string): Promise<boolean> {
    return this.#withLock(async () => {
      const note = await this.#database.getNote(noteId);
      if (
        !note?.deletedAt ||
        (expectedDeletedAt !== undefined && note.deletedAt !== expectedDeletedAt)
      )
        return false;
      const attachments = await this.#database.getAttachments(noteId);
      const now = new Date().toISOString();
      const operations: BackupOperation[] = [
        ...attachments.map((attachment): BackupOperation => ({
          id: crypto.randomUUID(),
          kind: "attachment:delete",
          entityId: attachment.id,
          noteId,
          path: attachment.path,
          revision: 1,
          createdAt: now,
        })),
        {
          id: crypto.randomUUID(),
          kind: "note:delete",
          entityId: noteId,
          noteId,
          path: note.path,
          revision: note.revision + 1,
          createdAt: now,
        },
      ];

      const removed = new Set([note.path, ...attachments.map((attachment) => attachment.path)]);
      const retained = (await this.#listCommittedFiles()).filter((file) => !removed.has(file.path));
      await this.#filesystem.replace(retained, (generation) =>
        this.#database.deleteNote(
          noteId,
          attachments.map((attachment) => attachment.id),
          operations,
          generation,
        ),
      );
      this.#publish({ kind: "note", noteId });
      return true;
    });
  }

  /** Permanently deletes every trashed note. Cannot be undone. */
  async emptyTrash(): Promise<number> {
    const trashed = await this.listTrashedNotes();
    let purged = 0;
    for (const note of trashed) {
      if (await this.purgeNote(note.id, note.deletedAt)) purged += 1;
    }
    return purged;
  }

  /** Permanently deletes trashed notes older than the retention window. */
  async purgeExpiredTrash(
    now: Date = new Date(),
    retentionMs: number = TRASH_RETENTION_MS,
  ): Promise<string[]> {
    const trashed = await this.listTrashedNotes();
    const cutoff = now.getTime() - retentionMs;
    const purged: string[] = [];
    for (const note of trashed) {
      const deletedAt = note.deletedAt ? Date.parse(note.deletedAt) : Number.NaN;
      if (Number.isNaN(deletedAt) || deletedAt > cutoff) continue;
      if (await this.purgeNote(note.id, note.deletedAt)) purged.push(note.id);
    }
    return purged;
  }

  listFolders(): Promise<FolderMetadata[]> {
    return this.#withLock(() => this.#database.getFileFolders());
  }

  async updateFolders(
    update: (folders: FolderMetadata[], notes: NoteMetadata[]) => FolderMetadata[],
  ): Promise<FolderMetadata[]> {
    return this.#withLock(async () => {
      const folders = await this.#database.getFileFolders();
      const notes = activeNotes(await this.#database.getNotes());
      const next = update(folders, notes);
      await this.#database.setFileFolders(next);
      this.#publish({ kind: "vault" });
      return next;
    });
  }

  async updateFileTree(
    update: (tree: {
      notes: Note[];
      attachments: AttachmentMetadata[];
      folders: FolderMetadata[];
    }) => void,
  ): Promise<void> {
    await this.#withLock(async () => {
      const version = await this.#getVaultVersion();
      const metadata = await this.#database.getNotes();
      const notes = await Promise.all(
        metadata.map(async (note) => ({
          ...note,
          markdown:
            (await this.#database.getNoteMarkdown(note.id)) ??
            (await this.#filesystem.readText(note.path)),
        })),
      );
      const attachments = await this.#database.getAttachments();
      const folders = await this.#database.getFileFolders();
      const previous = new Map(notes.map((note) => [note.id, JSON.stringify(note)]));
      const previousAttachments = new Map(
        attachments.map((attachment) => [attachment.id, attachment]),
      );
      const tree = { notes, attachments, folders };
      update(tree);
      const occupied = new Set<string>();
      for (const note of tree.notes.filter((note) => !note.deletedAt)) {
        const path = noteFilePath(note).toLocaleLowerCase();
        if (occupied.has(path)) throw new Error("A note already uses that file path");
        occupied.add(path);
      }
      const now = new Date().toISOString();
      const operations = await this.#database.getBackupOperations();
      const enqueue = (
        kind: BackupOperation["kind"],
        id: string,
        noteId: string,
        path: string,
        revision = 1,
      ) =>
        operations.push({
          id: crypto.randomUUID(),
          kind,
          entityId: id,
          noteId,
          path,
          revision,
          createdAt: now,
        });
      for (const note of tree.notes) {
        if (previous.get(note.id) === JSON.stringify(note)) continue;
        note.revision += 1;
        note.updatedAt = now;
        note.tags = extractTags(note.markdown);
        note.size = utf8ByteLength(note.markdown);
        enqueue(
          note.deletedAt ? "note:delete" : "note:upsert",
          note.id,
          note.id,
          note.path,
          note.revision,
        );
        if (note.deletedAt)
          for (const attachment of tree.attachments.filter(
            (attachment) => attachment.noteId === note.id,
          ))
            enqueue("attachment:delete", attachment.id, note.id, attachment.path);
      }
      for (const [id, attachment] of previousAttachments) {
        if (!tree.attachments.some((candidate) => candidate.id === id))
          enqueue("attachment:delete", id, attachment.noteId, attachment.path);
      }
      enqueue("metadata:upsert", "vault", "vault", ".onyx.json");
      const files = [
        ...tree.notes.map((note) => ({
          path: note.path,
          contents: new Blob([note.markdown], { type: "text/markdown;charset=utf-8" }),
        })),
        ...(await Promise.all(
          tree.attachments.map(async (attachment) => ({
            path: attachment.path,
            contents: await this.#filesystem.read(attachment.path),
          })),
        )),
      ];
      const documents = tree.notes.map((note) => toSearchDocument(note, note.markdown));
      await this.#filesystem.replace(files, (generation) =>
        this.#database.replaceVault(
          tree.notes.map(({ markdown, ...note }) => {
            void markdown;
            return note;
          }),
          tree.notes.map((note) => ({ noteId: note.id, markdown: note.markdown })),
          tree.attachments,
          documents,
          documents.flatMap(createSearchPostings),
          operations,
          version,
          { folders: tree.folders, generation },
        ),
      );
      this.#publish({ kind: "vault" });
    });
  }

  async moveNote(noteId: string, nextPath: string, pinnedFolder: string): Promise<void> {
    await this.updateFileTree((tree) => {
      const note = tree.notes.find((candidate) => candidate.id === noteId && !candidate.deletedAt);
      if (!note) throw new Error("The note no longer exists");
      const previousNotes = tree.notes
        .filter((note) => !note.deletedAt)
        .map((note) => ({ ...note }));
      const previousPath = noteFilePath(note);
      const paths = new Map<string, string>();
      for (const attachment of tree.attachments) {
        const path = attachment.sourcePath;
        if (
          attachment.noteId === noteId &&
          path &&
          isPathWithin(path, parentPath(previousPath)) &&
          !isPathWithin(path, pinnedFolder)
        )
          paths.set(path, movePath(path, parentPath(previousPath), parentPath(nextPath)));
      }
      note.sourcePath = nextPath;
      paths.set(previousPath, nextPath);
      for (const attachment of tree.attachments) {
        if (attachment.sourcePath && paths.has(attachment.sourcePath))
          attachment.sourcePath = paths.get(attachment.sourcePath);
      }
      assertUniqueAttachmentPaths(tree.attachments);
      const nextNotes = tree.notes.filter((candidate) => !candidate.deletedAt);
      const resolvePrevious = createWikiLinkResolver(previousNotes);
      const resolveNext = createWikiLinkResolver(nextNotes);
      for (const linkingNote of nextNotes) {
        const oldPath = linkingNote.id === noteId ? previousPath : noteFilePath(linkingNote);
        const newPath = noteFilePath(linkingNote);
        linkingNote.markdown = rewriteLocalLinks(
          rewriteMovedWikiLinks(
            linkingNote.markdown,
            previousNotes,
            nextNotes,
            oldPath,
            newPath,
            resolvePrevious,
            resolveNext,
          ),
          oldPath,
          newPath,
          (path) => paths.get(path) ?? path,
        );
      }
    });
  }

  async moveFolder(
    from: string,
    to: string,
    pinnedFolder: string,
    moveAttachments = false,
  ): Promise<void> {
    if (!from || isPathWithin(to, from)) throw new Error("A folder cannot be moved into itself");
    await this.updateFileTree((tree) => {
      const previousNotes = tree.notes
        .filter((note) => !note.deletedAt)
        .map((note) => ({ ...note }));
      const nextNotes = previousNotes.map((note) => ({
        ...note,
        sourcePath: isPathWithin(noteFilePath(note), from)
          ? movePath(noteFilePath(note), from, to)
          : noteFilePath(note),
      }));
      const notePaths = new Map(
        previousNotes.map((note, index) => [noteFilePath(note), noteFilePath(nextNotes[index]!)]),
      );

      const folderPaths = new Set(tree.folders.map((folder) => folder.path));
      for (const note of tree.notes.filter((note) => !note.deletedAt)) {
        for (let folder = parentPath(noteFilePath(note)); folder; folder = parentPath(folder))
          folderPaths.add(folder);
      }
      const destinations = new Set<string>();
      for (const path of folderPaths) {
        const next = isPathWithin(path, from) ? movePath(path, from, to) : path;
        if (destinations.has(next.toLocaleLowerCase()))
          throw new Error("A folder already uses that path");
        destinations.add(next.toLocaleLowerCase());
      }
      for (const folder of tree.folders)
        if (isPathWithin(folder.path, from)) {
          folder.path = movePath(folder.path, from, to);
          folder.updatedAt = new Date().toISOString();
        }
      const movedAttachments = new Map<string, string>();
      for (const attachment of tree.attachments) {
        const path = attachment.sourcePath;
        if (
          path &&
          isPathWithin(path, from) &&
          (moveAttachments || !isPathWithin(path, pinnedFolder))
        ) {
          const next = movePath(path, from, to);
          movedAttachments.set(path, next);
          attachment.sourcePath = next;
        }
      }
      assertUniqueAttachmentPaths(tree.attachments);
      const resolvePrevious = createWikiLinkResolver(previousNotes);
      const resolveNext = createWikiLinkResolver(nextNotes);
      for (const note of tree.notes) {
        if (note.deletedAt) continue;
        const previousPath = noteFilePath(note);
        const nextPath = isPathWithin(parentPath(previousPath), from)
          ? movePath(previousPath, from, to)
          : previousPath;
        note.markdown = rewriteLocalLinks(
          rewriteMovedWikiLinks(
            note.markdown,
            previousNotes,
            nextNotes,
            previousPath,
            nextPath,
            resolvePrevious,
            resolveNext,
          ),
          previousPath,
          nextPath,
          (path) =>
            movedAttachments.get(path) ??
            notePaths.get(path) ??
            (isPathWithin(path, pinnedFolder)
              ? path
              : isPathWithin(path, from)
                ? movePath(path, from, to)
                : path),
        );
        if (nextPath !== previousPath) note.sourcePath = nextPath;
      }
    });
  }

  async importNotes(inputs: ImportNoteInput[]): Promise<VaultRestoreResult> {
    if (inputs.length === 0) return { attachmentCount: 0, noteCount: 0 };

    return this.#withLock(async () => {
      const importedAt = new Date().toISOString();
      const [existingNotes, existingAttachments, operations, version] = await Promise.all([
        this.#database.getNotes(),
        this.#database.getAttachments(),
        this.#database.getBackupOperations(),
        this.#getVaultVersion(),
      ]);
      const existingNoteContents = await Promise.all(
        existingNotes.map(async (note) => ({
          markdown:
            (await this.#database.getNoteMarkdown(note.id)) ??
            (await this.#filesystem.readText(note.path)),
          note,
        })),
      );
      const existingNoteFiles = existingNoteContents.map(({ markdown, note }) => ({
        contents: new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
        path: note.path,
      }));
      const existingAttachmentFiles = await Promise.all(
        existingAttachments.map(async (attachment) => ({
          contents: (await this.#filesystem.read(attachment.path)) as Blob,
          path: attachment.path,
        })),
      );

      const importedNotes: NoteMetadata[] = [];
      const importedAttachments: AttachmentMetadata[] = [];
      const importedFiles: VaultRestoreFile[] = [];
      const importedOperations: BackupOperation[] = [];
      const markdownById = new Map(
        existingNoteContents.map(({ markdown, note }) => [note.id, markdown]),
      );
      for (const input of inputs) {
        const noteId = crypto.randomUUID();
        const notePath = `notes/${noteId}.md`;
        importedNotes.push({
          id: noteId,
          title: input.title.trim() || "Untitled",
          path: notePath,
          tags: extractTags(input.markdown),
          createdAt: importedAt,
          updatedAt: importedAt,
          revision: 1,
          size: utf8ByteLength(input.markdown),
          sourcePath: input.sourcePath,
        });
        importedFiles.push({
          contents: new Blob([input.markdown], { type: "text/markdown;charset=utf-8" }),
          path: notePath,
        });
        markdownById.set(noteId, input.markdown);
        importedOperations.push({
          id: crypto.randomUUID(),
          kind: "note:upsert",
          entityId: noteId,
          noteId,
          path: notePath,
          revision: 1,
          createdAt: importedAt,
        });

        for (const attachment of input.attachments) {
          const attachmentId = crypto.randomUUID();
          const attachmentPath = `attachments/${noteId}/${attachmentId}`;
          importedAttachments.push({
            id: attachmentId,
            noteId,
            name: attachment.name,
            path: attachmentPath,
            type: attachment.contents.type || "application/octet-stream",
            size: attachment.contents.size,
            createdAt: importedAt,
            updatedAt: importedAt,
            sourcePath: attachment.sourcePath,
          });
          importedFiles.push({ contents: attachment.contents, path: attachmentPath });
          importedOperations.push({
            id: crypto.randomUUID(),
            kind: "attachment:upsert",
            entityId: attachmentId,
            noteId,
            path: attachmentPath,
            revision: 1,
            createdAt: importedAt,
          });
        }
      }

      const awaitFolders = await this.#database.getFileFolders();
      const notes = [...existingNotes, ...importedNotes];
      const attachments = [...existingAttachments, ...importedAttachments];
      const documents = notes.map((note) =>
        toSearchDocument(note, markdownById.get(note.id) ?? ""),
      );
      await this.#filesystem.replace(
        [...existingNoteFiles, ...existingAttachmentFiles, ...importedFiles],
        (generation) =>
          this.#database.replaceVault(
            notes,
            notes.map((note) => ({ noteId: note.id, markdown: markdownById.get(note.id) ?? "" })),
            attachments,
            documents,
            documents.flatMap(createSearchPostings),
            [...operations, ...importedOperations],
            version,
            { folders: awaitFolders, generation },
          ),
      );
      this.#publish({ kind: "vault" });
      return { attachmentCount: importedAttachments.length, noteCount: importedNotes.length };
    });
  }

  async getAttachment(
    id: string,
  ): Promise<{ metadata: AttachmentMetadata; file: File } | undefined> {
    return this.#withLock(async () => {
      const metadata = await this.#database.getAttachment(id);
      if (!metadata) return undefined;
      return { metadata, file: await this.#filesystem.read(metadata.path) };
    });
  }

  listAttachments(noteId?: string): Promise<AttachmentMetadata[]> {
    return this.#withLock(async () => {
      if (noteId) return this.#database.getAttachments(noteId);
      const [notes, attachments] = await Promise.all([
        this.#database.getNotes(),
        this.#database.getAttachments(),
      ]);
      return untrashedAttachments(notes, attachments);
    });
  }

  /** Stores a file for a note under `folder`, renaming it if that vault path is already taken. */
  async addAttachment(input: AddAttachmentInput): Promise<AttachmentMetadata> {
    return this.#withLock(async () => {
      const owner = await this.#database.getNote(input.noteId);
      if (!owner || owner.deletedAt) {
        throw new Error("Save the note before adding attachments to it");
      }
      const taken = new Set(
        (await this.#database.getAttachments()).flatMap((attachment) =>
          attachment.sourcePath ? [attachment.sourcePath.toLocaleLowerCase()] : [],
        ),
      );
      const folder = normalizeAttachmentFolder(input.folder);
      if (!folder) throw new Error("The attachment folder name is invalid");
      const name = uniqueAttachmentName(sanitizeAttachmentName(input.name), (candidate) =>
        taken.has(`${folder}/${candidate}`.toLocaleLowerCase()),
      );
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const attachment: AttachmentMetadata = {
        id,
        noteId: input.noteId,
        name,
        path: `attachments/${input.noteId}/${id}`,
        type: input.contents.type || "application/octet-stream",
        size: input.contents.size,
        createdAt: now,
        updatedAt: now,
        sourcePath: folder ? `${folder}/${name}` : name,
      };
      await this.#filesystem.write(attachment.path, input.contents);
      try {
        await this.#database.putAttachment(attachment, {
          id: crypto.randomUUID(),
          kind: "attachment:upsert",
          entityId: id,
          noteId: input.noteId,
          path: attachment.path,
          revision: 1,
          createdAt: now,
        });
      } catch (error) {
        await this.#filesystem.remove(attachment.path, { ignoreMissing: true }).catch(() => {});
        throw error;
      }
      this.#publish({ kind: "note", noteId: input.noteId });
      return attachment;
    });
  }

  /** Moves every attachment stored under the vault folder `from` into `to`. */
  async moveAttachmentFolder(from: string, to: string): Promise<AttachmentMetadata[]> {
    return this.#withLock(async () => {
      if (!from || from === to) return [];
      const attachments = await this.#database.getAttachments();
      const now = new Date().toISOString();
      const moved = attachments.flatMap((attachment) => {
        const sourcePath = attachment.sourcePath;
        if (!sourcePath || sourcePath === from || !isPathWithin(sourcePath, from)) return [];
        return [{ ...attachment, sourcePath: movePath(sourcePath, from, to), updatedAt: now }];
      });
      const occupied = new Set(
        attachments
          .filter((attachment) => !moved.some((candidate) => candidate.id === attachment.id))
          .flatMap((attachment) =>
            attachment.sourcePath ? [attachment.sourcePath.toLocaleLowerCase()] : [],
          ),
      );
      const movedPaths = new Set<string>();
      for (const attachment of moved) {
        const sourcePath = attachment.sourcePath?.toLocaleLowerCase();
        if (!sourcePath || occupied.has(sourcePath) || movedPaths.has(sourcePath)) {
          throw new Error("The attachments folder contains a file with the same name");
        }
        movedPaths.add(sourcePath);
      }
      await this.#database.updateAttachments(moved);
      if (moved.length) this.#publish({ kind: "vault" });
      return moved;
    });
  }

  /** Permanently deletes one attachment with its stored bytes. */
  async deleteAttachment(id: string): Promise<AttachmentMetadata | undefined> {
    return this.#withLock(async () => {
      const attachment = await this.#database.getAttachment(id);
      if (!attachment) return undefined;
      const now = new Date().toISOString();
      const operation: BackupOperation = {
        id: crypto.randomUUID(),
        kind: "attachment:delete",
        entityId: attachment.id,
        noteId: attachment.noteId,
        path: attachment.path,
        revision: 1,
        createdAt: now,
      };
      const retained = (await this.#listCommittedFiles()).filter(
        (file) => file.path !== attachment.path,
      );
      await this.#filesystem.replace(retained, (generation) =>
        this.#database.deleteAttachments([attachment.id], [operation], generation),
      );
      this.#publish({ kind: "note", noteId: attachment.noteId });
      return attachment;
    });
  }

  /** Deletes every attachment whose vault link lives in `folder`, with its stored bytes. */
  async deleteAttachmentFolder(folder: string): Promise<AttachmentMetadata[]> {
    return this.#withLock(async () => {
      if (!folder) return [];
      const attachments = await this.#database.getAttachments();
      const targeted = attachments.filter(
        (attachment) =>
          attachment.sourcePath &&
          (attachment.sourcePath === folder || isPathWithin(attachment.sourcePath, folder)),
      );
      if (targeted.length === 0) return [];
      const now = new Date().toISOString();
      const operations: BackupOperation[] = targeted.map((attachment): BackupOperation => ({
        id: crypto.randomUUID(),
        kind: "attachment:delete",
        entityId: attachment.id,
        noteId: attachment.noteId,
        path: attachment.path,
        revision: 1,
        createdAt: now,
      }));
      const removed = new Set(targeted.map((attachment) => attachment.path));
      const retained = (await this.#listCommittedFiles()).filter((file) => !removed.has(file.path));
      await this.#filesystem.replace(retained, (generation) =>
        this.#database.deleteAttachments(
          targeted.map((attachment) => attachment.id),
          operations,
          generation,
        ),
      );
      this.#publish({ kind: "vault" });
      return targeted;
    });
  }

  /** Moves a note's attachments with it, except those kept in the shared `pinnedFolder`. */
  async moveAttachmentSourcePaths(
    noteId: string,
    from: string,
    to: string,
    pinnedFolder?: string,
  ): Promise<void> {
    await this.#withLock(async () => {
      const attachments = await this.#database.getAttachments(noteId);
      const now = new Date().toISOString();
      const moved = attachments.map((attachment) => {
        const sourcePath = attachment.sourcePath;
        if (!sourcePath || !isPathWithin(sourcePath, from)) return attachment;
        if (pinnedFolder && isPathWithin(sourcePath, pinnedFolder)) return attachment;
        return {
          ...attachment,
          sourcePath: movePath(sourcePath, from, to),
          updatedAt: now,
        };
      });
      if (moved.every((attachment, index) => attachment === attachments[index])) return;
      await this.#database.updateAttachments(moved);
      this.#publish({ kind: "note", noteId });
    });
  }

  async search(query: string, tags: string[] = []): Promise<VaultSearchResult[]> {
    return this.#withLock(async () => {
      const parsed = parseSearchQuery(query);
      const terms = tokenize(normalizeSearchText(parsed.text));
      const requiredTags = normalizeTags([...tags, ...parsed.tags]);
      if (terms.length === 0 && requiredTags.length === 0) {
        return activeNotes(await this.#database.getNotes()).map((note) => ({
          note,
          excerpt: "",
          score: 0,
        }));
      }
      if (terms.length === 0) {
        const [documents, notes] = await Promise.all([
          this.#database.getSearchDocuments(),
          this.#database.getNotes(),
        ]);
        const metadataById = new Map(
          notes.filter((note) => !note.deletedAt).map((note) => [note.id, note]),
        );
        return documents
          .filter((document) => requiredTags.every((tag) => document.tags.includes(tag)))
          .map((document) => scoreDocument(document, [], metadataById.get(document.noteId), []))
          .filter((result): result is VaultSearchResult => result !== undefined)
          .sort((left, right) => compareDescending(left.note.updatedAt, right.note.updatedAt));
      }

      const postingsByTerm = await Promise.all(
        terms.map((term) => this.#database.getSearchPostings(term)),
      );
      const matchingNoteIds = intersectPostingNoteIds(postingsByTerm);
      if (matchingNoteIds.length === 0) return [];

      const { documents, notes } = await this.#database.getSearchRecords(matchingNoteIds);
      const metadataById = new Map(
        notes.filter((note) => !note.deletedAt).map((note) => [note.id, note]),
      );
      const postingsByNote = new Map<string, SearchPosting[]>();
      for (const posting of postingsByTerm.flat()) {
        const postings = postingsByNote.get(posting.noteId) ?? [];
        postings.push(posting);
        postingsByNote.set(posting.noteId, postings);
      }

      return documents
        .filter((document) => requiredTags.every((tag) => document.tags.includes(tag)))
        .map((document) =>
          scoreDocument(
            document,
            terms,
            metadataById.get(document.noteId),
            postingsByNote.get(document.noteId) ?? [],
          ),
        )
        .filter((result): result is VaultSearchResult => result !== undefined)
        .sort(
          (left, right) =>
            right.score - left.score ||
            compareDescending(left.note.updatedAt, right.note.updatedAt),
        );
    });
  }

  captureExport(): Promise<{
    notes: Note[];
    attachments: Array<{ metadata: AttachmentMetadata; file: Blob }>;
  }> {
    return this.#withLock(async (context) => {
      const manifest = await this.createBackupManifest({ context });
      const notes = await Promise.all(
        manifest.notes.map(async (note) => ({
          ...note,
          markdown:
            (await this.#database.getNoteMarkdown(note.id)) ??
            (await this.#filesystem.readText(note.path)),
        })),
      );
      const attachments = await Promise.all(
        manifest.attachments.map(async (metadata) => ({
          metadata,
          file: new Blob([await (await this.#filesystem.read(metadata.path)).arrayBuffer()], {
            type: metadata.type,
          }),
        })),
      );
      return { notes, attachments };
    });
  }

  captureGithubBackup(): Promise<{
    snapshot: VaultBackupSnapshot;
    manifest: VaultBackupManifest;
    configuration?: GithubBackupState;
  }> {
    return this.#withLock(async (context) => {
      const snapshot = await this.createBackupSnapshot({ context });
      const manifest = await this.createBackupManifest({ context });
      const changes = new Map(snapshot.changes.map((change) => [change.path, change]));
      const activePaths = new Set([
        ...manifest.notes.map((note) => note.path),
        ...manifest.attachments.map((attachment) => attachment.path),
      ]);
      for (const change of changes.values())
        if (!activePaths.has(change.path)) change.contents = null;
      for (const note of manifest.notes) {
        const markdown =
          (await this.#database.getNoteMarkdown(note.id)) ??
          (await this.#filesystem.readText(note.path));
        changes.set(note.path, {
          path: note.path,
          contents: new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
        });
      }
      for (const attachment of manifest.attachments)
        changes.set(attachment.path, {
          path: attachment.path,
          contents: new Blob([await (await this.#filesystem.read(attachment.path)).arrayBuffer()]),
        });
      return {
        snapshot: { ...snapshot, changes: [...changes.values()] },
        manifest,
        configuration: await this.#database.getGithubBackupState(),
      };
    });
  }

  async recordPendingGithubCommit(expected: GithubBackupState, sha: string): Promise<void> {
    await this.#withLock(async () => {
      const current = await this.#database.getGithubBackupState();
      if (!current || githubTargetKey(current) !== githubTargetKey(expected))
        throw new Error("The backup target changed. Start a new backup.");
      await this.#database.setGithubBackupState({ ...current, pendingCommitSha: sha });
    });
  }

  async completeGithubBackup(
    state: GithubBackupState,
    operationIds: string[],
  ): Promise<GithubBackupState> {
    return this.#withLock(async () => {
      const current = await this.#database.getGithubBackupState();
      if (!current || githubTargetKey(current) !== githubTargetKey(state))
        throw new Error("The backup target changed. Start a new backup.");
      const next = {
        ...state,
        autoBackup: current.autoBackup,
        encryption: current.encryption,
        pendingCommitSha: undefined,
      };
      await this.#database.completeGithubBackup(next, operationIds);
      this.#publish({ kind: "backup" });
      return next;
    });
  }

  async setAutoBackup(enabled: boolean): Promise<GithubBackupState | undefined> {
    return this.#withLock(async () => {
      const current = await this.#database.getGithubBackupState();
      if (!current) return undefined;
      const next = { ...current, autoBackup: enabled, updatedAt: new Date().toISOString() };
      await this.#database.setGithubBackupState(next);
      this.#publish({ kind: "backup" });
      return next;
    });
  }

  getGithubBackupState(): Promise<GithubBackupState | undefined> {
    return this.#withLock(() => this.#database.getGithubBackupState());
  }

  saveGithubBackupState(
    state: Omit<GithubBackupState, "updatedAt">,
    options: VaultOperationOptions = {},
  ): Promise<void> {
    return this.#withLock(async () => {
      await this.#database.setGithubBackupState({
        ...state,
        updatedAt: new Date().toISOString(),
      });
      this.#publish({ kind: "backup" });
    }, options.context);
  }

  clearGithubBackupState(options: VaultOperationOptions = {}): Promise<void> {
    return this.#withLock(async () => {
      await this.#database.deleteGithubBackupState();
      this.#publish({ kind: "backup" });
    }, options.context);
  }

  async clear(expectedVersion?: number): Promise<void> {
    await this.#withLock(async () => {
      const actualVersion = await this.#getVaultVersion();
      if (expectedVersion !== undefined && expectedVersion !== actualVersion)
        throw new VaultConflictError("vault", expectedVersion, actualVersion);
      const now = new Date().toISOString();
      const [notes, attachments, version] = await Promise.all([
        this.#database.getNotes(),
        this.#database.getAttachments(),
        this.#getVaultVersion(),
      ]);
      const operations = [
        ...attachments.map((attachment): BackupOperation => ({
          id: crypto.randomUUID(),
          kind: "attachment:delete",
          entityId: attachment.id,
          noteId: attachment.noteId,
          path: attachment.path,
          revision: 1,
          createdAt: now,
        })),
        ...notes.map((note): BackupOperation => ({
          id: crypto.randomUUID(),
          kind: "note:delete",
          entityId: note.id,
          noteId: note.id,
          path: note.path,
          revision: note.revision + 1,
          createdAt: now,
        })),
      ];
      const pending = await this.#database.getBackupOperations();
      await this.#filesystem.replace([], (generation) =>
        this.#database.replaceVault([], [], [], [], [], [...pending, ...operations], version, {
          folders: [],
          clearHistory: true,
          generation,
        }),
      );
      this.#publish({ kind: "vault" });
    });
  }

  getPendingBackupOperations(): Promise<BackupOperation[]> {
    return this.#withLock(() => this.#database.getBackupOperations());
  }

  /** Counts queued backup operations without reading them. */
  countPendingBackupOperations(): Promise<number> {
    return this.#withLock(() => this.#database.countBackupOperations());
  }

  async createBackupSnapshot(options: VaultOperationOptions = {}): Promise<VaultBackupSnapshot> {
    return this.#withLock(async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const { operations, noteContents, version } = await this.#getBackupSnapshotRecords();
        const latestByPath = new Map<string, BackupOperation>();
        for (const operation of operations) {
          if (operation.kind !== "metadata:upsert") latestByPath.set(operation.path, operation);
        }

        const changes = await Promise.all(
          [...latestByPath.values()].map(async (operation) => {
            if (operation.kind.endsWith(":delete")) {
              return { contents: null, path: operation.path };
            }
            if (operation.kind === "note:upsert") {
              const markdown = noteContents.get(operation.noteId);
              if (markdown !== undefined) {
                return {
                  contents: new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
                  path: operation.path,
                };
              }
            }
            return { contents: await this.#filesystem.read(operation.path), path: operation.path };
          }),
        );
        if (version === (await this.#getVaultVersion())) {
          return { changes, operationIds: operations.map((operation) => operation.id) };
        }
      }
      throw new VaultConflictError("vault", 0, 1);
    }, options.context);
  }

  acknowledgeBackupOperations(ids: string[], options: VaultOperationOptions = {}): Promise<void> {
    return this.#withLock(async () => {
      await this.#database.removeBackupOperations(ids);
      this.#publish({ kind: "backup" });
    }, options.context);
  }

  async createBackupManifest(options: VaultOperationOptions = {}): Promise<VaultBackupManifest> {
    return this.#withLock(async () => {
      const [notes, attachments, folders] = await Promise.all([
        this.#database.getNotes(),
        this.#database.getAttachments(),
        this.#database.getFileFolders(),
      ]);
      const activeNotes = notes.filter((note) => !note.deletedAt);
      const activeIds = new Set(activeNotes.map((note) => note.id));
      return {
        version: 1,
        folders,
        notes: activeNotes,
        attachments: attachments.filter((attachment) => activeIds.has(attachment.noteId)),
      };
    }, options.context);
  }

  async restoreBackup(
    files: VaultRestoreFile[],
    options: {
      manifest?: VaultBackupManifest;
      pendingPaths?: string[];
      preserveTrash?: boolean;
      restoredAt: string;
      context?: VaultOperationContext;
      expectedVersion?: number;
      githubBackup?: GithubBackupState;
    },
  ): Promise<VaultRestoreResult> {
    return this.#withLock(async () => {
      const workingFiles = [...files];
      const filesByPath = new Map(workingFiles.map((file) => [file.path, file]));
      if (filesByPath.size !== workingFiles.length)
        throw new Error("The backup contains duplicate file paths");
      const notes = options.manifest
        ? validateManifestNotes(options.manifest.notes, filesByPath)
        : await inferNotes(workingFiles, options.restoredAt);
      const noteIds = new Set(notes.map((note) => note.id));
      const attachments = options.manifest
        ? validateManifestAttachments(options.manifest.attachments, filesByPath, noteIds)
        : inferAttachments(workingFiles, noteIds, options.restoredAt);
      const existingNotes = await this.#database.getNotes();
      if (options.preserveTrash) {
        const trash = trashedNotes(existingNotes);
        const trashIds = new Set(trash.map((note) => note.id));
        const trashAttachments = (await this.#database.getAttachments()).filter((attachment) =>
          trashIds.has(attachment.noteId),
        );
        for (const note of notes) {
          if (!trashIds.has(note.id)) continue;
          const previousId = note.id;
          const previousPath = note.path;
          note.id = crypto.randomUUID();
          note.path = `notes/${note.id}.md`;
          workingFiles.push({ path: note.path, contents: filesByPath.get(previousPath)!.contents });
          for (const attachment of attachments) {
            if (attachment.noteId !== previousId) continue;
            const contents = filesByPath.get(attachment.path)!.contents;
            attachment.noteId = note.id;
            attachment.id = crypto.randomUUID();
            attachment.path = `attachments/${note.id}/${attachment.id}`;
            workingFiles.push({ path: attachment.path, contents });
          }
        }
        for (const note of trash) {
          const markdown =
            (await this.#database.getNoteMarkdown(note.id)) ??
            (await this.#filesystem.readText(note.path));
          workingFiles.push({ path: note.path, contents: new Blob([markdown]) });
        }
        for (const attachment of trashAttachments)
          workingFiles.push({
            path: attachment.path,
            contents: await this.#filesystem.read(attachment.path),
          });
        notes.push(...trash);
        attachments.push(...trashAttachments);
      }
      const acceptedPaths = new Set([
        ...notes.map((note) => note.path),
        ...attachments.map((attachment) => attachment.path),
      ]);
      const restoredFiles = [
        ...new Map(workingFiles.map((file) => [file.path, file])).values(),
      ].filter((file) => acceptedPaths.has(file.path));
      const markdownByPath = new Map(
        await Promise.all(
          restoredFiles
            .filter((file) => file.path.startsWith("notes/"))
            .map(async (file) => [file.path, await file.contents.text()] as const),
        ),
      );
      const existingById = new Map(existingNotes.map((note) => [note.id, note]));
      for (const note of notes) {
        const nextMarkdown = markdownByPath.get(note.path) ?? "";
        note.tags = extractTags(nextMarkdown);
        const existing = existingById.get(note.id);
        if (!existing || note.deletedAt || note.revision > existing.revision) continue;
        const existingMarkdown =
          (await this.#database.getNoteMarkdown(existing.id)) ??
          (await this.#filesystem.readText(existing.path).catch(() => undefined));
        if (
          existingMarkdown !== nextMarkdown ||
          existing.title !== note.title ||
          existing.sourcePath !== note.sourcePath
        ) {
          note.revision = existing.revision + 1;
        }
      }
      const documents = notes.map((note) =>
        toSearchDocument(note, markdownByPath.get(note.path) ?? ""),
      );
      const operations = (options.pendingPaths ?? [])
        .map((path) => restoreOperation(path, acceptedPaths.has(path), options.restoredAt))
        .filter((operation): operation is BackupOperation => operation !== undefined);
      const version = await this.#getVaultVersion();
      if (options.expectedVersion !== undefined && options.expectedVersion !== version)
        throw new VaultConflictError("vault", options.expectedVersion, version);

      await this.#filesystem.replace(restoredFiles, async (generation) => {
        await this.#database.replaceVault(
          notes,
          notes.map((note) => ({ noteId: note.id, markdown: markdownByPath.get(note.path) ?? "" })),
          attachments,
          documents,
          documents.flatMap(createSearchPostings),
          operations,
          version,
          {
            folders: options.manifest?.folders ?? [],
            generation,
            githubBackup: options.githubBackup,
          },
        );
      });
      this.#publish({ kind: "vault" });
      return { attachmentCount: attachments.length, noteCount: notes.length };
    }, options.context);
  }

  async #getVaultVersion(): Promise<number> {
    const database = this.#database as unknown as {
      getVaultVersion?: () => Promise<number>;
    };
    return typeof database.getVaultVersion === "function"
      ? database.getVaultVersion.call(this.#database)
      : 0;
  }

  async #getBackupSnapshotRecords(): Promise<{
    operations: BackupOperation[];
    noteContents: Map<string, string>;
    version: number;
  }> {
    const database = this.#database as unknown as {
      getBackupSnapshotRecords?: () => Promise<{
        operations: BackupOperation[];
        noteContents: Map<string, string>;
        version: number;
      }>;
    };
    if (typeof database.getBackupSnapshotRecords === "function") {
      return database.getBackupSnapshotRecords.call(this.#database);
    }

    const operations = await this.#database.getBackupOperations();
    const noteIds = [
      ...new Set(
        operations
          .filter((operation) => operation.kind === "note:upsert")
          .map((operation) => operation.noteId),
      ),
    ];
    const noteContents = new Map(
      (
        await Promise.all(
          noteIds.map(
            async (noteId) => [noteId, await this.#database.getNoteMarkdown(noteId)] as const,
          ),
        )
      ).filter((entry): entry is readonly [string, string] => entry[1] !== undefined),
    );
    return { operations, noteContents, version: await this.#getVaultVersion() };
  }

  async #withLock<T>(
    task: (context: VaultOperationContext) => Promise<T>,
    context?: VaultOperationContext,
  ): Promise<T> {
    if (context && context === this.#activeOperation) return task(context);
    return this.#coordination.runExclusive(async () => {
      const operation = { id: crypto.randomUUID() } satisfies VaultOperationContext;
      const previous = this.#activeOperation;
      this.#activeOperation = operation;
      try {
        if (this.#storageReady) {
          await this.#filesystem.fallback.recover(await this.#database.getFileGeneration());
          await this.#syncNativeDirectory();
        }
        return await task(operation);
      } finally {
        this.#activeOperation = previous;
      }
    });
  }

  #publish(change: Pick<VaultChangeEvent, "kind" | "noteId">): void {
    this.#coordination.publish(change);
  }

  async #restoreNoteFile(
    path: string,
    previousMarkdown: string | undefined,
    error: unknown,
  ): Promise<never> {
    try {
      if (previousMarkdown === undefined) {
        await this.#filesystem.remove(path, { ignoreMissing: true });
      } else {
        await this.#filesystem.writeText(path, previousMarkdown);
      }
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], "Failed to save note and restore its file");
    }
    throw error;
  }
}

/** The entry an unfiltered search lists for a note, so one saved note can be updated in place. */
export function listedSearchResult(note: NoteMetadata, markdown: string): VaultSearchResult {
  return { note, excerpt: excerpt(normalizeSearchText(markdown), ""), score: 0 };
}

/** The UTF-8 size of `value`, as a Blob of it would report, without copying it. */
export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && isLowSurrogate(value.charCodeAt(index + 1))) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

// ISO timestamps sort as plain strings, which is far cheaper than a locale-aware comparison.
function compareDescending(left: string, right: string): number {
  return left < right ? 1 : left > right ? -1 : 0;
}

function activeNotes(notes: NoteMetadata[]): NoteMetadata[] {
  return notes
    .filter((note) => !note.deletedAt)
    .sort((left, right) => compareDescending(left.updatedAt, right.updatedAt));
}

function trashedNotes(notes: NoteMetadata[]): NoteMetadata[] {
  return notes
    .filter((note) => Boolean(note.deletedAt))
    .sort((left, right) => compareDescending(left.deletedAt ?? "", right.deletedAt ?? ""));
}

function untrashedAttachments(
  notes: NoteMetadata[],
  attachments: AttachmentMetadata[],
): AttachmentMetadata[] {
  const trashedIds = new Set(notes.filter((note) => note.deletedAt).map((note) => note.id));
  return attachments.filter((attachment) => !trashedIds.has(attachment.noteId));
}

async function inferNotes(files: VaultRestoreFile[], restoredAt: string): Promise<NoteMetadata[]> {
  return Promise.all(
    files.flatMap((file) => {
      const match = file.path.match(/^notes\/([^/]+)\.md$/);
      if (!match) return [];
      return [
        file.contents.text().then((markdown): NoteMetadata => ({
          id: match[1],
          title: titleFromMarkdown(markdown),
          path: file.path,
          tags: [],
          createdAt: restoredAt,
          updatedAt: restoredAt,
          revision: 1,
          size: file.contents.size,
        })),
      ];
    }),
  );
}

function inferAttachments(
  files: VaultRestoreFile[],
  noteIds: Set<string>,
  restoredAt: string,
): AttachmentMetadata[] {
  return files.flatMap((file) => {
    const match = file.path.match(/^attachments\/([^/]+)\/([^/]+)$/);
    if (!match || !noteIds.has(match[1])) return [];
    return [
      {
        id: match[2],
        noteId: match[1],
        name: match[2],
        path: file.path,
        type: file.contents.type || "application/octet-stream",
        size: file.contents.size,
        createdAt: restoredAt,
        updatedAt: restoredAt,
      },
    ];
  });
}

function validateManifestNotes(
  notes: NoteMetadata[],
  files: Map<string, VaultRestoreFile>,
): NoteMetadata[] {
  const ids = new Set<string>();
  return notes.map((note) => {
    if (ids.has(note.id)) throw new Error("The backup manifest contains duplicate notes");
    ids.add(note.id);
    const file = files.get(note.path);
    if (!file || !note.path.match(/^notes\/[^/]+\.md$/) || note.path !== `notes/${note.id}.md`) {
      throw new Error("The backup manifest contains an invalid note");
    }
    return { ...note, tags: normalizeTags(note.tags), size: file.contents.size };
  });
}

function validateManifestAttachments(
  attachments: AttachmentMetadata[],
  files: Map<string, VaultRestoreFile>,
  noteIds: Set<string>,
): AttachmentMetadata[] {
  const ids = new Set<string>();
  return attachments.map((attachment) => {
    if (ids.has(attachment.id))
      throw new Error("The backup manifest contains duplicate attachments");
    ids.add(attachment.id);
    const file = files.get(attachment.path);
    if (
      !file ||
      !noteIds.has(attachment.noteId) ||
      attachment.path !== `attachments/${attachment.noteId}/${attachment.id}`
    ) {
      throw new Error("The backup manifest contains an invalid attachment");
    }
    return { ...attachment, size: file.contents.size };
  });
}

function restoreOperation(
  path: string,
  exists: boolean,
  restoredAt: string,
): BackupOperation | undefined {
  const note = path.match(/^notes\/([^/]+)\.md$/);
  if (note) {
    return {
      id: crypto.randomUUID(),
      kind: exists ? "note:upsert" : "note:delete",
      entityId: note[1],
      noteId: note[1],
      path,
      revision: 1,
      createdAt: restoredAt,
    };
  }
  const attachment = path.match(/^attachments\/([^/]+)\/([^/]+)$/);
  if (!attachment) return undefined;
  return {
    id: crypto.randomUUID(),
    kind: exists ? "attachment:upsert" : "attachment:delete",
    entityId: attachment[2],
    noteId: attachment[1],
    path,
    revision: 1,
    createdAt: restoredAt,
  };
}

function uniqueRestoreSourcePath(sourcePath: string, taken: Set<string>): string {
  const dot = sourcePath.lastIndexOf(".");
  const stem = dot > 0 ? sourcePath.slice(0, dot) : sourcePath;
  const extension = dot > 0 ? sourcePath.slice(dot) : "";
  const cleanedStem = stem.replace(/\s+\(restored(?:\s+\d+)?\)$/i, "") || stem;
  let candidate = `${cleanedStem} (restored)${extension}`;
  for (let index = 2; taken.has(candidate.toLocaleLowerCase()); index += 1) {
    candidate = `${cleanedStem} (restored ${index})${extension}`;
  }
  return candidate;
}

function sanitizeAttachmentName(name: string): string {
  let cleaned = name
    .replace(/[\\/]/g, "-")
    .replace(/[<>:"|?*#%\p{Cc}]/gu, "-")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/u, "");
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu.test(cleaned)) {
    cleaned = `file-${cleaned}`;
  }
  return cleaned || "file";
}

function uniqueAttachmentName(name: string, taken: (candidate: string) => boolean): string {
  if (!taken(name)) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  for (let index = 1; ; index += 1) {
    const candidate = `${stem}-${index}${extension}`;
    if (!taken(candidate)) return candidate;
  }
}

function assertBrowser(): void {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    throw new Error("The vault can only be opened in a browser");
  }
}

function isQuotaExceededError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "QuotaExceededError";
}

function normalizeTags(tags: string[]): string[] {
  return [...new Set(tags.map(normalizeTag).filter(Boolean))].sort();
}

function normalizeSearchText(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
}

function toSearchDocument(note: NoteMetadata, markdown: string): SearchDocument {
  return {
    noteId: note.id,
    title: normalizeSearchText(note.title),
    body: normalizeSearchText(markdown),
    tags: note.tags,
    updatedAt: note.updatedAt,
  };
}

function scoreDocument(
  document: SearchDocument,
  terms: string[],
  note: NoteMetadata | undefined,
  postings: SearchPosting[],
): VaultSearchResult | undefined {
  if (!note) return undefined;
  if (terms.length === 0) return { note, excerpt: excerpt(document.body, ""), score: 0 };

  const score = postings.reduce(
    (total, posting) =>
      total + posting.titleMatches * 5 + posting.tagMatches * 3 + posting.bodyMatches,
    0,
  );

  return { note, excerpt: excerpt(document.body, terms[0]), score };
}

function intersectPostingNoteIds(groups: SearchPosting[][]): string[] {
  if (groups.length === 0) return [];
  let matches = new Set(groups[0].map((posting) => posting.noteId));
  for (const group of groups.slice(1)) {
    const noteIds = new Set(group.map((posting) => posting.noteId));
    matches = new Set([...matches].filter((id) => noteIds.has(id)));
  }
  return [...matches];
}

function tokenize(value: string): string[] {
  return [...new Set(value.match(/[\p{L}\p{M}\p{N}]+(?:['’_-][\p{L}\p{M}\p{N}]+)*/gu) ?? [])];
}

function assertUniqueAttachmentPaths(attachments: AttachmentMetadata[]): void {
  const seen = new Set<string>();
  for (const attachment of attachments) {
    if (!attachment.sourcePath) continue;
    const normalized = attachment.sourcePath.toLocaleLowerCase();
    if (seen.has(normalized)) throw new Error("An attachment already uses that path");
    seen.add(normalized);
  }
}

function excerpt(body: string, term: string): string {
  const position = term ? body.indexOf(term) : 0;
  const start = Math.max(0, position - 80);
  const value = body.slice(start, start + 200).trim();
  return start > 0 ? `…${value}` : value;
}

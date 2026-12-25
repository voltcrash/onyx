import type { ImagePreviewState, SaveState, TransferState } from "#lib/components/app-types.ts";
import { type LocalAttachmentUrl } from "#lib/markdown-utils.ts";
import { Vault } from "#lib/storage/index.ts";
import type { FolderMetadata, NoteMetadata } from "#lib/storage/types.ts";
import type { FolderIcon } from "#lib/folder-icons.ts";
import {
  basename,
  fileStem,
  isPathWithin,
  joinPath,
  normalizeFileName,
  normalizeFolderName,
  noteFilePath,
  noteFolderPath,
  parentPath,
} from "#lib/paths.ts";
import type { MarkdownEditor } from "#lib/markdown-editor.ts";
import type { ConfirmationOptions } from "./confirmation.svelte.ts";

interface ControllerHost {
  readonly vault: Vault | undefined;
  readonly transfer: {
    readonly transferState: TransferState;
    copyToClipboard: (write: () => Promise<void>) => Promise<void>;
  };
  settleDraft: () => Promise<boolean>;
  readonly draft: { status: SaveState; lastSavedMarkdown: string };
  searchQuery: string;
  loadNote: (id: string) => Promise<void>;
  refreshFileTree: () => Promise<NoteMetadata[]>;
  readonly editor: MarkdownEditor | undefined;
  storageError: string;
  readonly markdown: string;
  folders: FolderMetadata[];
  pendingBackupCount: number;
  readonly attachmentFolder: string;
  readonly activeNoteId: string;
  moveAttachmentFolder: (requested: string) => Promise<boolean>;
  resetActiveNote: () => void;
  readonly imagePreview: ImagePreviewState | undefined;
  closeImagePreview: () => void;
  localAttachmentUrls: LocalAttachmentUrl[];
  readonly preview: { invalidate(): void };
  openNote: (id: string) => Promise<void>;
  readonly confirmation: { ask: (options: ConfirmationOptions) => Promise<boolean> };
  readonly trashedNotes: NoteMetadata[];
  readonly paletteOpen: boolean;
  closePalette: () => void;
  readonly find: { close: () => void };
}
export function createFileTreeController(host: ControllerHost) {
  let trashOpen = $state(false);

  /** The vault, unless a transfer is using it. */
  const idleVault = () => (host.transfer.transferState === "working" ? undefined : host.vault);

  /** The vault once the draft is saved. A draft that cannot be saved stops the action. */
  async function settledVault(required = false): Promise<Vault | undefined> {
    const vault = idleVault();
    if (!vault || (await host.settleDraft())) return vault;
    if (required) throw new Error("Save or recover the current draft first.");
  }

  async function refresh(): Promise<NoteMetadata[]> {
    const notes = await host.refreshFileTree();
    host.storageError = "";
    return notes;
  }

  async function reload(): Promise<NoteMetadata[]> {
    if (host.activeNoteId) await host.loadNote(host.activeNoteId);
    return refresh();
  }

  async function openFirst(notes: NoteMetadata[]): Promise<void> {
    if (notes[0]) await host.loadNote(notes[0].id);
    else host.resetActiveNote();
  }

  async function assertUnusedPath(vault: Vault, path: string, noteId?: string): Promise<void> {
    const key = path.toLocaleLowerCase();
    const notes = await vault.listNotes();
    if (notes.some((note) => note.id !== noteId && noteFilePath(note).toLocaleLowerCase() === key))
      throw new Error(`A file named “${basename(path)}” already exists here.`);
  }

  async function createNote(parent = "", requestedName = ""): Promise<void> {
    const vault = await settledVault(true);
    if (!vault) return;
    host.draft.status = "loading";
    try {
      const path = joinPath(parent, normalizeFileName(requestedName || "Untitled"));
      await assertUnusedPath(vault, path);
      const note = await vault.saveNote({ title: fileStem(path), markdown: "", sourcePath: path });
      host.searchQuery = "";
      await host.loadNote(note.id);
      await refresh();
      requestAnimationFrame(() => host.editor?.focus());
    } catch (error) {
      host.draft.status = host.markdown === host.draft.lastSavedMarkdown ? "saved" : "error";
      throw error;
    }
  }

  async function createFolder(parent = "", requestedName = ""): Promise<void> {
    const vault = idleVault();
    if (!vault) return;
    const name = normalizeFolderName(requestedName || "New folder");
    const path = joinPath(parent, name);
    await vault.updateFolders((existing, notes) => {
      if (
        [...existing.map((folder) => folder.path), ...notes.map(noteFolderPath)].some((candidate) =>
          isPathWithin(candidate.toLocaleLowerCase(), path.toLocaleLowerCase()),
        )
      )
        throw new Error(`A folder named “${name}” already exists here.`);
      const now = new Date().toISOString();
      return [...existing, { id: crypto.randomUUID(), path, createdAt: now, updatedAt: now }];
    });
    host.searchQuery = "";
    await refresh();
  }

  async function renameFile(noteId: string, requestedName: string): Promise<void> {
    const vault = await settledVault(true);
    const note = await vault?.getNote(noteId);
    if (!vault || !note) return;
    const path = joinPath(noteFolderPath(note), normalizeFileName(requestedName));
    await assertUnusedPath(vault, path, noteId);
    await vault.moveNote(noteId, path, host.attachmentFolder);
    await reload();
  }

  async function renameFolder(path: string, requestedName: string): Promise<void> {
    const vault = await settledVault(true);
    if (!vault) return;
    if (path === host.attachmentFolder) {
      if (!(await host.moveAttachmentFolder(requestedName)))
        throw new Error("The folder could not be renamed.");
      return;
    }
    await relocateFolder(
      vault,
      path,
      joinPath(parentPath(path), normalizeFolderName(requestedName)),
    );
  }

  async function updateFolderAppearance(
    path: string,
    changes: Pick<Partial<FolderMetadata>, "icon" | "pinned">,
  ): Promise<void> {
    const vault = idleVault();
    if (!vault) return;
    host.folders = await vault.updateFolders((existing) => {
      const current = existing.find((folder) => folder.path === path);
      if (!current && !changes.icon && !changes.pinned) return existing;
      const now = new Date().toISOString();
      const next: FolderMetadata = {
        ...(current ?? { id: crypto.randomUUID(), path, createdAt: now }),
        ...changes,
        updatedAt: now,
      };
      if (!next.icon) delete next.icon;
      if (!next.pinned) delete next.pinned;
      return current
        ? existing.map((folder) => (folder.path === path ? next : folder))
        : [...existing, next];
    });
    host.pendingBackupCount = await vault.countPendingBackupOperations();
    host.storageError = "";
  }

  async function setFolderIcon(path: string, icon?: FolderIcon): Promise<void> {
    if (!isPathWithin(path, host.attachmentFolder)) await updateFolderAppearance(path, { icon });
  }

  async function setFolderPinned(path: string, pinned: boolean): Promise<void> {
    await updateFolderAppearance(path, { pinned });
  }

  async function setNotePinned(noteId: string, pinned: boolean): Promise<void> {
    const vault = await settledVault();
    if (await vault?.setNotePinned(noteId, pinned)) await reload();
  }

  async function moveFile(noteId: string, targetFolder: string): Promise<void> {
    const vault = await settledVault();
    const note = await vault?.getNote(noteId);
    if (!vault || !note) return;
    const path = joinPath(targetFolder, basename(noteFilePath(note)));
    await vault.moveNote(noteId, path, host.attachmentFolder);
    await reload();
  }

  async function relocateFolder(vault: Vault, path: string, nextPath: string): Promise<void> {
    if (path === nextPath) return;
    const { attachmentFolder } = host;
    await vault.moveFolder(path, nextPath, attachmentFolder, isPathWithin(path, attachmentFolder));
    await reload();
  }

  async function moveFolder(path: string, targetParent: string): Promise<void> {
    if (!idleVault()) return;
    if (isPathWithin(targetParent, path))
      throw new Error("A folder cannot be moved into itself or one of its children.");
    const vault = await settledVault();
    if (vault) await relocateFolder(vault, path, joinPath(targetParent, basename(path)));
  }

  async function deleteFile(noteId: string): Promise<void> {
    const vault = await settledVault();
    const note = await vault?.getNote(noteId);
    if (!vault || !note || note.deletedAt) return;
    await vault.trashNote(noteId);
    const notes = await refresh();
    if (host.activeNoteId === noteId) await openFirst(notes);
  }

  async function deleteFolder(path: string): Promise<void> {
    const vault = await settledVault();
    if (!vault) return;
    // Trashed notes keep their attachments, so a folder that shows none has none to remove.
    const removeAttachments =
      isPathWithin(path, host.attachmentFolder) &&
      (await vault.listAttachments()).some(
        ({ sourcePath }) => sourcePath && isPathWithin(sourcePath, path),
      );
    await vault.updateFileTree((tree) => {
      const now = new Date().toISOString();
      for (const note of tree.notes)
        if (!note.deletedAt && isPathWithin(noteFolderPath(note), path)) note.deletedAt = now;
      if (removeAttachments)
        tree.attachments = tree.attachments.filter(
          (attachment) => !attachment.sourcePath || !isPathWithin(attachment.sourcePath, path),
        );
      tree.folders = tree.folders.filter((folder) => !isPathWithin(folder.path, path));
    });
    const notes = await refresh();
    if (!host.activeNoteId) return;
    if (notes.some((note) => note.id === host.activeNoteId)) await host.loadNote(host.activeNoteId);
    else await openFirst(notes);
  }

  async function deleteAttachment(id: string): Promise<void> {
    const attachment = await idleVault()?.deleteAttachment(id);
    if (!attachment) return;
    if (host.imagePreview?.id === attachment.id) host.closeImagePreview();
    const { sourcePath } = attachment;
    const removed = host.localAttachmentUrls.filter(
      (candidate) => sourcePath && candidate.sourcePath === sourcePath,
    );
    if (removed.length) {
      for (const { url } of removed) URL.revokeObjectURL(url);
      host.localAttachmentUrls = host.localAttachmentUrls.filter(
        (candidate) => !removed.includes(candidate),
      );
      host.preview.invalidate();
    }
    await refresh();
  }

  async function restoreFile(noteId: string): Promise<void> {
    const vault = await settledVault();
    if (!(await vault?.restoreNote(noteId))) return;
    await refresh();
    trashOpen = false;
    await host.openNote(noteId);
  }

  async function purgeFile(noteId: string): Promise<void> {
    const note = await idleVault()?.getNote(noteId);
    if (!note?.deletedAt) return;
    const confirmed = await host.confirmation.ask({
      eyebrow: "Trash",
      title: "Delete forever?",
      message: `“${fileStem(noteFilePath(note))}” and its attachments will be permanently deleted. This cannot be undone.`,
      confirmLabel: "Delete forever",
      danger: true,
    });
    const vault = confirmed ? await settledVault() : undefined;
    if (!vault) return;
    await vault.purgeNote(noteId, note.deletedAt);
    const notes = await refresh();
    if (host.activeNoteId === noteId) await openFirst(notes);
  }

  async function emptyTrash(): Promise<void> {
    const count = host.trashedNotes.length;
    if (!idleVault() || count === 0) return;
    const confirmed = await host.confirmation.ask({
      eyebrow: "Trash",
      title: "Empty trash?",
      message: `${count} ${count === 1 ? "note" : "notes"} in Trash will be permanently deleted. This cannot be undone.`,
      confirmLabel: "Empty trash",
      danger: true,
    });
    const vault = confirmed ? await settledVault() : undefined;
    if (!vault) return;
    await vault.emptyTrash();
    await refresh();
  }

  function toggleTrash(): void {
    if (!trashOpen) {
      if (host.paletteOpen) host.closePalette();
      host.find.close();
    }
    trashOpen = !trashOpen;
  }

  async function copyFilePath(path: string): Promise<void> {
    await host.transfer.copyToClipboard(() => navigator.clipboard.writeText(path));
  }
  return {
    createNote,
    createFolder,
    renameFile,
    renameFolder,
    setFolderIcon,
    setFolderPinned,
    setNotePinned,
    moveFile,
    moveFolder,
    deleteFile,
    deleteFolder,
    deleteAttachment,
    restoreFile,
    purgeFile,
    emptyTrash,
    toggleTrash,
    copyFilePath,
    get trashOpen() {
      return trashOpen;
    },
    set trashOpen(value) {
      trashOpen = value;
    },
  };
}

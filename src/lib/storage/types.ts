import type { BackupEncryption } from "../backup-crypto.ts";
import type { FolderIcon } from "../folder-icons.js";

export interface NoteMetadata {
  id: string;
  title: string;
  path: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  revision: number;
  size: number;
  sourcePath?: string;
  pinned?: boolean;
  deletedAt?: string;
}

export interface Note extends NoteMetadata {
  markdown: string;
}

export interface NoteSnapshot {
  id: string;
  noteId: string;
  markdown: string;
  createdAt: string;
}

export interface FolderMetadata {
  id: string;
  path: string;
  createdAt: string;
  updatedAt: string;
  icon?: FolderIcon;
  pinned?: boolean;
}

export interface SaveNoteInput {
  id?: string;
  expectedRevision?: number;
  title: string;
  markdown: string;
  sourcePath?: string;
}

interface ImportAttachmentInput {
  contents: Blob;
  name: string;
  sourcePath: string;
}

export interface ImportNoteInput {
  attachments: ImportAttachmentInput[];
  markdown: string;
  sourcePath: string;
  title: string;
}

export interface AddAttachmentInput {
  contents: Blob;
  folder: string;
  name: string;
  noteId: string;
}

export interface AttachmentMetadata {
  id: string;
  noteId: string;
  name: string;
  path: string;
  type: string;
  size: number;
  createdAt: string;
  updatedAt: string;
  sourcePath?: string;
}

export interface GithubBackupState {
  encryption?: BackupEncryption;
  githubAccountId: number;
  githubAccountLogin: string;
  owner: string;
  repository: string;
  branch: string;
  directory: string;
  lastCommitSha?: string;
  pendingCommitSha?: string;
  lastBackedUpAt?: string;
  /** Back up pending changes on their own, shortly after editing stops. */
  autoBackup?: boolean;
  updatedAt: string;
}

type BackupOperationKind =
  | "attachment:delete"
  | "attachment:upsert"
  | "note:delete"
  | "note:upsert"
  | "metadata:upsert";

export interface BackupOperation {
  sequence?: number;
  id: string;
  kind: BackupOperationKind;
  entityId: string;
  noteId: string;
  path: string;
  revision: number;
  createdAt: string;
}

interface VaultBackupChange {
  contents: Blob | null;
  path: string;
}

export interface VaultBackupSnapshot {
  changes: VaultBackupChange[];
  operationIds: string[];
}

type VaultChangeKind = "backup" | "note" | "vault";

export interface VaultChangeEvent {
  kind: VaultChangeKind;
  noteId?: string;
  occurredAt: string;
  sourceId: string;
}

export interface VaultOperationContext {
  readonly id: string;
}

export interface VaultOperationOptions {
  context?: VaultOperationContext;
}

export interface VaultBackupManifest {
  encryption?: BackupEncryption;
  version: 1;
  folders?: FolderMetadata[];
  notes: NoteMetadata[];
  attachments: AttachmentMetadata[];
}

export interface VaultRestoreFile {
  contents: Blob;
  path: string;
}

export interface VaultRestoreResult {
  attachmentCount: number;
  noteCount: number;
}

export interface VaultStorageUsage {
  attachmentBytes: number;
  attachmentCount: number;
  noteBytes: number;
  noteCount: number;
  persistent: boolean;
  persistentStorageAvailable: boolean;
  quota?: number;
  usage?: number;
  fileStorage: VaultFileStorageStatus;
}

export interface VaultFileStorageStatus {
  pendingNoteFiles?: number;
  nativeDirectoryAvailable: boolean;
  nativeDirectoryName?: string;
  nativeDirectoryPermission:
    | "denied"
    | "error"
    | "granted"
    | "not-configured"
    | "prompt"
    | "unsupported";
  mode: "native-directory" | "opfs";
}

export interface VaultSearchResult {
  note: NoteMetadata;
  excerpt: string;
  score: number;
}

/** What the file tree shows, read together so it reflects one moment. */
export interface VaultFileTree {
  notes: NoteMetadata[];
  trashedNotes: NoteMetadata[];
  folders: FolderMetadata[];
  attachments: AttachmentMetadata[];
}

export interface VaultOptions {
  databaseName?: string;
  directoryName?: string;
}

export class VaultConflictError extends Error {
  constructor(
    readonly entityId: string,
    readonly expectedRevision: number,
    readonly actualRevision: number,
  ) {
    super(
      entityId === "vault"
        ? "The vault changed in another tab. Reload and try again."
        : "This note changed in another tab. Reload it before saving.",
    );
    this.name = "VaultConflictError";
  }
}

export function githubTargetKey(state: GithubBackupState): string {
  return JSON.stringify([
    state.githubAccountId,
    state.owner.toLowerCase(),
    state.repository.toLowerCase(),
    state.branch,
    state.directory.replace(/^\/+|\/+$/g, ""),
  ]);
}

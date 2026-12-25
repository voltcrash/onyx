import type {
  AttachmentMetadata,
  NoteMetadata,
  VaultBackupManifest,
  VaultRestoreFile,
} from "./storage/types.ts";
import { fileStem, noteFilePath, parentPath, joinPath } from "./paths.ts";

export interface MergeVault {
  manifest: VaultBackupManifest;
  files: VaultRestoreFile[];
}

async function fingerprint(blob: Blob | undefined): Promise<string | undefined> {
  if (!blob) return;
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function fileMaps(vaults: MergeVault[]) {
  return vaults.map((vault) => new Map(vault.files.map((file) => [file.path, file.contents])));
}

async function* compareEntities<T extends NoteMetadata | AttachmentMetadata>(
  vaults: MergeVault[],
  maps: Map<string, Blob>[],
  kind: "notes" | "attachments",
) {
  const entities = vaults.map(
    (vault) => new Map((vault.manifest[kind] as T[]).map((entity) => [entity.id, entity])),
  );
  const ids = new Set(entities.flatMap((map) => [...map.keys()]));
  for (const id of ids) {
    const [b, l, r] = entities.map((map) => map.get(id));
    const signatures = await Promise.all(
      [b, l, r].map(async (entity, index) =>
        entity
          ? JSON.stringify([
              await fingerprint(maps[index]!.get(entity.path)),
              entity.sourcePath,
              "title" in entity ? entity.title : undefined,
              "name" in entity ? [entity.name, entity.type, entity.noteId] : undefined,
              "pinned" in entity ? entity.pinned : undefined,
              "deletedAt" in entity ? entity.deletedAt : undefined,
            ])
          : undefined,
      ),
    );
    yield { id, l, r, bs: signatures[0], ls: signatures[1], rs: signatures[2] };
  }
}

export interface BackupNoteChange {
  id: string;
  path: string;
  localChange: string;
  remoteChange: string;
  versions?: { note?: NoteMetadata; markdown?: string }[];
}

export async function compareBackupNotes(base: MergeVault, local: MergeVault, remote: MergeVault) {
  const vaults = [base, local, remote];
  const maps = fileMaps(vaults);
  const changes: BackupNoteChange[] = [];
  function describe(base: string | undefined, side: string | undefined) {
    if (base === side) return side ? "Unchanged" : "Absent";
    if (!side) return "Deleted";
    return base ? "Edited" : "Added";
  }
  for await (const { id, l, r, bs, ls, rs } of compareEntities<NoteMetadata>(
    vaults,
    maps,
    "notes",
  )) {
    if (ls === rs) continue;
    const versions =
      ls !== bs && rs !== bs
        ? await Promise.all(
            [l, r].map(async (note, index) => ({
              note,
              markdown: note ? await maps[index + 1]!.get(note.path)!.text() : undefined,
            })),
          )
        : undefined;
    changes.push({
      id,
      path: noteFilePath((l ?? r)!),
      localChange: describe(bs, ls),
      remoteChange: describe(bs, rs),
      versions,
    });
  }
  return changes;
}

export async function mergeBackupFiles(
  base: MergeVault,
  local: MergeVault,
  remote: MergeVault,
  date = new Date().toISOString().slice(0, 10),
): Promise<MergeVault> {
  const files: VaultRestoreFile[] = [];
  const manifest: VaultBackupManifest = { version: 1, notes: [], attachments: [], folders: [] };
  const maps = fileMaps([base, local, remote]);
  const occupied = new Set(
    [...local.manifest.notes, ...remote.manifest.notes].map((note) =>
      noteFilePath(note).toLocaleLowerCase(),
    ),
  );
  const localIdsByPath = new Map<string, string[]>();
  for (const note of local.manifest.notes) {
    const path = noteFilePath(note).toLocaleLowerCase();
    localIdsByPath.set(path, [...(localIdsByPath.get(path) ?? []), note.id]);
  }
  const siblingPath = (path: string) => {
    const stem = fileStem(path);
    for (let index = 1; ; index += 1) {
      const candidate = joinPath(
        parentPath(path),
        `${stem} (conflict ${date})${index === 1 ? "" : ` ${index}`}.md`,
      );
      if (!occupied.has(candidate.toLocaleLowerCase())) {
        occupied.add(candidate.toLocaleLowerCase());
        return candidate;
      }
    }
  };
  async function mergeEntities<T extends NoteMetadata | AttachmentMetadata>(
    kind: "notes" | "attachments",
    destination: T[],
  ): Promise<void> {
    for await (const { id, l, r, bs, ls, rs } of compareEntities<T>(
      [base, local, remote],
      maps,
      kind,
    )) {
      let selected: T | undefined,
        side = 1;
      let conflict = false;
      if (ls === rs || rs === bs) selected = l;
      else if (ls === bs) {
        selected = r;
        side = 2;
      } else if (!l) {
        selected = r;
        side = 2;
      } else {
        selected = l;
        conflict = Boolean(r && kind === "notes");
      }
      if (selected) {
        const contents = maps[side]!.get(selected.path);
        if (!contents) throw new Error("A backup file is missing");
        let entry = { ...selected };
        if (side === 2 && kind === "notes") {
          const logical = noteFilePath(entry as NoteMetadata);
          const collision = localIdsByPath
            .get(logical.toLocaleLowerCase())
            ?.some((localId) => localId !== id);
          if (collision) entry = { ...entry, sourcePath: siblingPath(logical) };
          else occupied.add(logical.toLocaleLowerCase());
        }
        destination.push(entry);
        files.push({ path: entry.path, contents });
      }
      if (conflict && r) {
        const remoteNote = r as NoteMetadata;
        const conflictId = crypto.randomUUID();
        const copy = {
          ...remoteNote,
          id: conflictId,
          path: `notes/${conflictId}.md`,
          sourcePath: siblingPath(noteFilePath(remoteNote)),
          title: `${remoteNote.title} (conflict ${date})`,
          revision: 1,
        };
        const contents = maps[2]!.get(r.path);
        if (!contents) throw new Error("A backup file is missing");
        manifest.notes.push(copy);
        files.push({ path: copy.path, contents });
      }
      if (kind === "attachments" && l && r && ls !== rs && ls !== bs && rs !== bs) {
        const conflictId = crypto.randomUUID();
        const copy = {
          ...r,
          id: conflictId,
          path: `attachments/${(r as AttachmentMetadata).noteId}/${conflictId}`,
          sourcePath: `${r.sourcePath ?? (r as AttachmentMetadata).name}.conflict-${date}-${conflictId}`,
        } as AttachmentMetadata;
        const contents = maps[2]!.get(r.path);
        if (!contents) throw new Error("A backup file is missing");
        manifest.attachments.push(copy);
        files.push({ path: copy.path, contents });
      }
    }
  }
  await mergeEntities<NoteMetadata>("notes", manifest.notes);
  await mergeEntities<AttachmentMetadata>("attachments", manifest.attachments);
  const noteIds = new Set(manifest.notes.map((note) => note.id));
  for (const attachment of manifest.attachments) {
    if (noteIds.has(attachment.noteId)) continue;
    const source = [local, remote, base].find((vault) =>
      vault.manifest.notes.some((note) => note.id === attachment.noteId && !note.deletedAt),
    );
    const note = source?.manifest.notes.find((note) => note.id === attachment.noteId);
    const contents = source?.files.find((file) => file.path === note?.path)?.contents;
    if (!note || !contents) throw new Error("An attachment has no recoverable owner note");
    manifest.notes.push({ ...note });
    files.push({ path: note.path, contents });
    noteIds.add(note.id);
  }
  const folderMaps = [base, local, remote].map(
    (vault) => new Map((vault.manifest.folders ?? []).map((folder) => [folder.path, folder])),
  );
  const folderPaths = new Set(folderMaps.flatMap((map) => [...map.keys()]));
  for (const path of folderPaths) {
    const [b, l, r] = folderMaps.map((map) => map.get(path));
    const [bs, ls, rs] = [b, l, r].map((folder) =>
      folder ? JSON.stringify([folder.icon, Boolean(folder.pinned)]) : undefined,
    );
    const selected = ls === rs || rs === bs ? l : ls === bs ? r : (l ?? r);
    if (selected) manifest.folders!.push({ ...selected });
  }
  return { manifest, files };
}

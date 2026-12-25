import { extend } from "#lib/extend.ts";
import { errorMessage } from "#lib/errors.ts";
import type { Vault } from "#lib/storage/vault.ts";
import type { NoteSnapshot } from "#lib/storage/types.ts";

class NoteHistory {
  open = $state(false);
  snapshots = $state<NoteSnapshot[]>([]);
  selected = $state<NoteSnapshot>();
  error = $state("");
  busy = $state(false);
}

export function createHistoryController(host: {
  vault(): Vault | undefined;
  noteId(): string;
  settle(): Promise<boolean>;
  prepare(): Promise<void>;
  reload(): Promise<void>;
}) {
  const self = new NoteHistory();
  let source: { vault: Vault; noteId: string } | undefined;
  let sequence = 0;

  async function show(): Promise<void> {
    if (!(await host.settle())) return;
    const vault = host.vault(),
      noteId = host.noteId();
    if (!vault || !noteId) return;
    const request = ++sequence;
    const versions = await vault.listNoteSnapshots(noteId);
    await host.prepare();
    if (request !== sequence || vault !== host.vault() || noteId !== host.noteId()) return;
    source = { vault, noteId };
    self.snapshots = versions;
    self.selected = versions[0];
    self.error = "";
    self.open = true;
  }

  async function restore(): Promise<void> {
    if (!source || !self.selected || self.busy) return;
    const { vault, noteId } = source;
    const snapshotId = self.selected.id;
    if (vault !== host.vault() || noteId !== host.noteId()) return;
    self.busy = true;
    self.error = "";
    try {
      if (!(await host.settle())) return;
      if (vault !== host.vault() || noteId !== host.noteId()) return;
      await vault.restoreNoteSnapshot(noteId, snapshotId);
      if (vault !== host.vault() || noteId !== host.noteId()) return;
      await host.reload();
      self.snapshots = await vault.listNoteSnapshots(noteId);
      self.selected = self.snapshots.find((snapshot) => snapshot.id === snapshotId);
    } catch (cause) {
      self.error = errorMessage(cause, "The snapshot could not be restored.");
    } finally {
      self.busy = false;
    }
  }

  return extend(self, {
    show,
    restore,
    select(snapshot: NoteSnapshot) {
      if (!self.busy) self.selected = snapshot;
    },
    close() {
      if (!self.busy) {
        sequence += 1;
        self.open = false;
        source = undefined;
      }
    },
  });
}

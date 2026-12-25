import { extend } from "#lib/extend.ts";
import { errorMessage } from "#lib/errors.ts";
import type { Vault } from "#lib/storage/vault.ts";
import type { NoteMetadata } from "#lib/storage/types.ts";
import { fileStem, isPathWithin, joinPath, noteFilePath, parentPath } from "#lib/paths.ts";
import { rewriteLocalLinks, titleFromMarkdown } from "#lib/markdown-utils.ts";
import {
  dailyNoteDate,
  defaultNoteCreationPreferences,
  normalizeCreationPreferences,
  normalizeNotePath,
  readCreationPreferences,
  renderNoteTemplate,
  writeCreationPreferences,
  type NoteCreationPreferences,
} from "#lib/note-creation.ts";

class NoteCreation {
  preferences = $state<NoteCreationPreferences>({ ...defaultNoteCreationPreferences });
  templates = $state<NoteMetadata[]>([]);
  open = $state(false);
  selectedId = $state("");
  path = $state("");
  error = $state("");
  busy = $state(false);
}

export function createNoteCreationController(host: {
  vault(): Vault | undefined;
  vaultId(): string;
  settle(): Promise<boolean>;
  prepare(): Promise<void>;
  open(noteId: string): Promise<void>;
  refresh(): Promise<unknown>;
  showError(message: string): void;
}) {
  const self = new NoteCreation();
  let source: Vault | undefined;
  let sequence = 0;

  async function showTemplates(): Promise<void> {
    if (!(await host.settle())) return;
    const vault = host.vault();
    if (!vault) return;
    const request = ++sequence;
    const notes = await vault.listNotes();
    await host.prepare();
    if (request !== sequence || vault !== host.vault()) return;
    self.templates = notes.filter((note) =>
      isPathWithin(parentPath(noteFilePath(note)), self.preferences.templatesFolder),
    );
    self.selectedId = self.templates[0]?.id ?? "";
    self.path = "";
    self.error = "";
    source = vault;
    self.open = true;
  }
  async function createAtPath(
    vault: Vault,
    targetPath: string,
    template?: NoteMetadata,
    now = new Date(),
  ): Promise<void> {
    const contents = template ? (await vault.getNote(template.id))?.markdown : "# {{title}}\n";
    if (contents === undefined) throw new Error("The selected template no longer exists");
    if (vault !== host.vault()) return;
    const source = renderNoteTemplate(contents, fileStem(targetPath), now);
    const markdown = template
      ? rewriteLocalLinks(source, noteFilePath(template), targetPath, (path) => path)
      : source;
    const note = await vault.saveNote({
      sourcePath: targetPath,
      markdown,
      title: titleFromMarkdown(markdown),
    });
    if (vault !== host.vault()) return;
    await host.open(note.id);
    await host.refresh();
  }
  async function createFromTemplate(): Promise<void> {
    if (self.busy || !source || source !== host.vault()) return;
    const vault = source;
    self.busy = true;
    try {
      if (!(await host.settle())) return;
      const template = self.templates.find((note) => note.id === self.selectedId);
      if (!template) throw new Error("Choose a template first");
      await createAtPath(vault, normalizeNotePath(self.path), template);
      if (vault === host.vault()) self.open = false;
    } catch (cause) {
      self.error = errorMessage(cause, "The note could not be created.");
    } finally {
      self.busy = false;
    }
  }
  async function openDailyNote(): Promise<void> {
    const vault = host.vault();
    if (!vault || !(await host.settle())) return;
    try {
      const now = new Date(),
        notes = await vault.listNotes();
      const path = joinPath(self.preferences.dailyFolder, `${dailyNoteDate(now)}.md`);
      const existing = notes.find(
        (note) => noteFilePath(note).toLocaleLowerCase() === path.toLocaleLowerCase(),
      );
      if (vault !== host.vault()) return;
      if (existing) {
        await host.open(existing.id);
        return;
      }
      const template = self.preferences.dailyTemplate
        ? notes.find(
            (note) =>
              noteFilePath(note).toLocaleLowerCase() ===
              self.preferences.dailyTemplate.toLocaleLowerCase(),
          )
        : undefined;
      if (self.preferences.dailyTemplate && !template)
        throw new Error("The daily note template does not exist");
      await createAtPath(vault, path, template, now);
    } catch (cause) {
      host.showError(errorMessage(cause, "The daily note could not be opened."));
    }
  }
  return extend(self, {
    loadPreferences() {
      sequence += 1;
      self.open = false;
      source = undefined;
      self.preferences = readCreationPreferences(host.vaultId());
    },
    setPreferences(value: NoteCreationPreferences) {
      const next = normalizeCreationPreferences(value);
      writeCreationPreferences(host.vaultId(), next);
      self.preferences = next;
    },
    showTemplates,
    createFromTemplate,
    openDailyNote,
    close() {
      if (!self.busy) {
        sequence += 1;
        self.open = false;
        source = undefined;
      }
    },
  });
}

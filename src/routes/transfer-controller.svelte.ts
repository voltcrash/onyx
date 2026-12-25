import { errorMessage } from "#lib/errors.ts";
import type { TransferState } from "#lib/components/app-types.ts";
import type { CopyableNoteFormat, NoteFormat } from "#lib/components/note-formats.ts";
import {
  resolveLocalAttachmentUrl,
  titleFromMarkdown,
  type LocalAttachmentUrl,
} from "#lib/markdown-utils.ts";
import { Vault } from "#lib/storage/index.ts";
import type { NoteMetadata } from "#lib/storage/types.ts";
import { createNoteOutput, downloadBlob, type NoteSource } from "#lib/note-output.ts";
import type { MarkdownTransferFile } from "#lib/markdown-transfer.ts";
import { tick } from "svelte";
interface ControllerHost {
  readonly vault: Vault | undefined;
  settleDraft: () => Promise<boolean>;
  searchQuery: string;
  loadNote: (id: string) => Promise<void>;
  resetActiveNote: () => void;
  refreshFileTree: () => Promise<NoteMetadata[]>;
  readonly markdown: string;
  readonly localAttachmentUrls: LocalAttachmentUrl[];
  readonly activeNoteSourcePath: string | undefined;
  readonly preview: {
    loadMarkdownModule: () => Promise<typeof import("../lib/markdown.ts")>;
  };
  readonly activeNoteId: string;
  readonly noteTitle: string;
  selectNote: (id: string) => Promise<void>;
}
export function createTransferController(host: ControllerHost) {
  const noteOutput = createNoteOutput(() => host.preview.loadMarkdownModule());
  let printing = $state(false);
  let printHtml = $state("");
  let transferState = $state<TransferState>("idle");
  let transferMessage = $state("");
  let folderInput: HTMLInputElement | undefined = $state();
  let zipInput: HTMLInputElement | undefined = $state();

  /** Runs one import or export at a time, on a vault whose draft is saved. */
  async function transfer(
    fallback: string,
    action: (vault: Vault) => Promise<unknown>,
  ): Promise<void> {
    if (!host.vault || transferState === "working") return;
    transferState = "working";
    transferMessage = "";
    try {
      if (await host.settleDraft()) await action(host.vault);
      transferState = "idle";
    } catch (error) {
      showTransferError(error, fallback);
    }
  }

  async function importNotes(vault: Vault, files: MarkdownTransferFile[]): Promise<void> {
    const { importMarkdownFiles } = await import("#lib/markdown-transfer.ts");
    await importMarkdownFiles(vault, files);
    host.searchQuery = "";
    const notes = await vault.listNotes();
    if (notes[0]) await host.loadNote(notes[0].id);
    else host.resetActiveNote();
    await host.refreshFileTree();
  }

  async function importFolder(files: FileList | null): Promise<void> {
    if (!files?.length) return;
    await transfer("The folder could not be imported.", async (vault) => {
      const { readMarkdownFolder } = await import("#lib/markdown-transfer.ts");
      await importNotes(vault, readMarkdownFolder(files));
    });
    if (folderInput) folderInput.value = "";
  }

  async function importZip(files: FileList | null): Promise<void> {
    const file = files?.[0];
    if (!file) return;
    await transfer("The ZIP archive could not be imported.", async (vault) => {
      const { readMarkdownZip } = await import("#lib/markdown-transfer.ts");
      await importNotes(vault, await readMarkdownZip(file));
    });
    if (zipInput) zipInput.value = "";
  }

  async function savePdf(): Promise<void> {
    const source = host.markdown;
    const attachments = host.localAttachmentUrls;
    const path = host.activeNoteSourcePath;
    await import("./styles/print.css");
    const renderer = await host.preview.loadMarkdownModule();
    printHtml = renderer.renderMarkdown(source, (destination) =>
      resolveLocalAttachmentUrl(destination, path, attachments),
    );
    printing = true;
    try {
      await tick();
      window.print();
    } finally {
      printing = false;
      printHtml = "";
    }
  }

  async function noteSource(id: string): Promise<NoteSource | undefined> {
    if (id === host.activeNoteId)
      return {
        markdown: host.markdown,
        title: host.noteTitle,
        sourcePath: host.activeNoteSourcePath,
      };
    const note = await host.vault?.getNote(id);
    return (
      note && {
        markdown: note.markdown,
        title: titleFromMarkdown(note.markdown),
        sourcePath: note.sourcePath,
      }
    );
  }

  async function copyToClipboard(write: () => Promise<void>): Promise<void> {
    if (transferState === "working") return;
    try {
      await write();
    } catch (error) {
      transferMessage = errorMessage(error, "The clipboard could not be written.");
    }
  }

  async function copyNoteAs(id: string, format: CopyableNoteFormat): Promise<void> {
    await copyToClipboard(async () => {
      const source = await noteSource(id);
      if (source) await noteOutput.copy(source, format);
    });
  }

  async function exportNoteAs(id: string, format: NoteFormat): Promise<void> {
    try {
      if (format === "pdf") {
        if (id !== host.activeNoteId) await host.selectNote(id);
        if (id === host.activeNoteId) await savePdf();
        return;
      }
      const vault = host.vault;
      const source = await noteSource(id);
      if (!source) return;
      if (format === "html-images" && vault) {
        const { embedLocalImages } = await import("#lib/embed-local-images.ts");
        await noteOutput.downloadHtml(source, (body) =>
          embedLocalImages(body, vault, id, source.sourcePath),
        );
      } else {
        await noteOutput.download(source, format === "html-images" ? "html" : format);
      }
    } catch (error) {
      showTransferError(error, "The note could not be exported.");
    }
  }

  async function exportZip(): Promise<void> {
    await transfer("The ZIP archive could not be created.", async (vault) => {
      const { createMarkdownExport, createMarkdownZip } = await import("#lib/markdown-transfer.ts");
      const archive = await createMarkdownZip(await createMarkdownExport(vault));
      downloadBlob(archive, `onyx-markdown-${new Date().toISOString().slice(0, 10)}.zip`);
    });
  }

  async function exportFolder(): Promise<void> {
    if (!host.vault || transferState === "working") return;
    const fallback = "The notes could not be exported to that folder.";
    if (typeof globalThis.showDirectoryPicker !== "function") {
      showTransferError(
        undefined,
        "This browser cannot export to a folder. Export a ZIP archive instead.",
      );
      return;
    }
    let directory: FileSystemDirectoryHandle;
    try {
      directory = await showDirectoryPicker({ mode: "readwrite" });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError"))
        showTransferError(error, fallback);
      return;
    }
    await transfer(fallback, async (vault) => {
      const { createMarkdownExport, writeMarkdownFolder } =
        await import("#lib/markdown-transfer.ts");
      await writeMarkdownFolder(directory, await createMarkdownExport(vault));
    });
  }

  function showTransferError(error: unknown, fallback: string): void {
    transferState = "error";
    transferMessage = errorMessage(error, fallback);
  }
  return {
    importFolder,
    importZip,
    copyToClipboard,
    copyNoteAs,
    exportNoteAs,
    exportZip,
    exportFolder,
    showTransferError,
    get transferState() {
      return transferState;
    },
    get transferMessage() {
      return transferMessage;
    },
    set transferMessage(value) {
      transferMessage = value;
    },
    get folderInput() {
      return folderInput;
    },
    set folderInput(value) {
      folderInput = value;
    },
    get zipInput() {
      return zipInput;
    },
    set zipInput(value) {
      zipInput = value;
    },
    get printing() {
      return printing;
    },
    get printHtml() {
      return printHtml;
    },
  };
}

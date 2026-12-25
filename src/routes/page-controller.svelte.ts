import { extend } from "#lib/extend.ts";
import { errorMessage } from "#lib/errors.ts";
import { track } from "#lib/track.ts";
import { createDraftController } from "./draft-controller.svelte.ts";
import { compareSidebarNotes } from "#lib/sidebar-sort.ts";
import { createNoteCreationController } from "./note-creation-controller.svelte.ts";
import {
  currentHeading,
  noteOutline,
  type NoteMention,
  type NoteHeading,
} from "#lib/note-insights.ts";
import { createHistoryController } from "./history-controller.svelte.ts";
import { createFileTreeController } from "./file-tree-controller.svelte.ts";
import { createPreferencesController } from "./preferences-controller.svelte.ts";
import { createTransferController } from "./transfer-controller.svelte.ts";
import { createGithubController } from "./github-controller.svelte.ts";
import { createLazyResource } from "#lib/lazy-resource.ts";
import { FileText } from "@lucide/svelte";
import type {
  ImagePreviewState,
  PaneEdge,
  PaneLayout,
  PaneOrder,
} from "#lib/components/app-types.ts";

import type { SettingsSection } from "#lib/components/settings-types.ts";
import {
  attachmentMarkdown,
  countLines,
  countWords,
  DEFAULT_ATTACHMENT_FOLDER,
  findNoteIdForPath,
  indentEditorLines,
  normalizeAttachmentFolder,
  parseRelativeNoteLink,
  pasteUrlOverSelection,
  resolveLocalAttachmentUrl,
  titleFromMarkdown,
  toggleCheckboxes,
  toggleInlineSyntax,
  type LocalAttachmentUrl,
} from "#lib/markdown-utils.ts";
import {
  browserStorageWarnings,
  subscribePreferenceWriteFailures,
  detectBrowserStorageSupport,
  persistenceDeniedMessage,
  readLocalStorage,
  writeLocalStorage,
} from "#lib/browser-storage.ts";
import { defaultFontChoices, type FontRole } from "#lib/fonts.ts";

import {
  defaultKeyboardShortcuts,
  shortcutsEqual,
  shortcutMatchesEvent,
  type ShortcutAction,
} from "#lib/keyboard-shortcuts.ts";
import {
  createVaultDescriptor,
  isDefaultVault,
  listedSearchResult,
  normalizeVaultName,
  loadVaultRegistry,
  uniqueVaultName,
  vaultOptions,
  Vault,
  writeVaultRegistry,
  type VaultChangeEvent,
  type VaultDescriptor,
  type VaultSearchResult,
} from "#lib/storage/index.ts";

import type { AttachmentMetadata, FolderMetadata, Note, NoteMetadata } from "#lib/storage/types.ts";
import { nextThemePreference } from "#lib/theme.ts";
import { createFindReplace } from "./find-replace.svelte.ts";
import { createPreviewRenderer } from "./preview-renderer.svelte.ts";
import { createConfirmation } from "./confirmation.svelte.ts";
import { createWikiLinkResolver, splitWikiTarget } from "#lib/wikilinks.ts";
import { paletteCommands, type PaletteActions, type PaletteCommand } from "./palette-commands.ts";

import { basename, decodePath, fileStem, isPathWithin, parentPath } from "#lib/paths.ts";

import { createInitialMarkdown } from "./welcome-note.ts";
import { startSidebarDrag, type SidebarSide } from "#lib/sidebar-drag.ts";
import {
  clampContentWidth,
  clampSidebarWidth,
  clampSplitRatio,
  DEFAULT_CONTENT_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
} from "#lib/layout.ts";
import type { EditorSelection } from "#lib/markdown-editor.ts";
import type { MarkdownEditor } from "#lib/markdown-editor.ts";
import { onMount, tick, untrack } from "svelte";
import { goto } from "$app/navigation";
import { page } from "$app/state";

const NOTE_PAGE_SIZE = 100;
const PREVIEW_SETTLE_MS = 160;
const DEFERRED_STARTUP_DELAY_MS = 8_000;
// Matches the single-column breakpoint in the responsive stylesheet.
const NARROW_VIEWPORT = "(max-width: 900px)";

const githubResource = createLazyResource(() => import("#lib/github.ts"));
const stylesResource = createLazyResource(() => import("#lib/lazy-styles.ts"));
const loadGithubModule = () => githubResource.load();
const loadLazyStylesModule = () => stylesResource.load();

function storedNumber(key: string, fallback: number): number {
  const value = Number(readLocalStorage(key));
  return Number.isFinite(value) ? value : fallback;
}

type SidebarState = { collapsed: boolean; open: boolean };

class PageState {
  vault = $state<Vault>();
  vaults = $state<VaultDescriptor[]>([]);
  activeVaultId = $state("");
  activeNoteId = $state("");
  markdown = $state("");
  results = $state.raw<VaultSearchResult[]>([]);
  folders = $state.raw<FolderMetadata[]>([]);
  notePage = $state(0);
  searchQuery = $state("");
  sourcePaneVisible = $state(true);
  renderedPaneVisible = $state(true);
  scrollSync = $state(true);
  paneOrder = $state<PaneOrder>("source-first");
  splitRatio = $state(50);
  contentWidth = $state(DEFAULT_CONTENT_WIDTH);
  notesLoaded = $state(false);
  editor: MarkdownEditor | undefined = $state();
  searchInput: HTMLInputElement | undefined = $state();
  sidebarOpen = $state(false);
  storageError = $state("");
  storageNotice = $state("");
  isOnline = $state(true);
  pendingBackupCount = $state(0);
  attachmentInput: HTMLInputElement | undefined = $state();
  attachmentFolder = $state(DEFAULT_ATTACHMENT_FOLDER);
  attachmentsHidden = $state(false);
  vaultAttachments = $state.raw<AttachmentMetadata[]>([]);
  trashedNotes = $state.raw<NoteMetadata[]>([]);
  backlinks = $state.raw<NoteMetadata[]>([]);
  unlinkedMentions = $state.raw<Array<NoteMention & { noteId: string; title: string }>>([]);
  paletteOpen = $state(false);
  sidebarCollapsed = $state(false);
  sidebarSide = $state<SidebarSide>("left");
  sidebarWidth = $state(DEFAULT_SIDEBAR_WIDTH);
  sidebarDropSide = $state<SidebarSide | undefined>();
  noteList: HTMLElement | undefined = $state();
  activeNoteSourcePath: string | undefined = $state();
  // Replaced rather than mutated, so a render can be matched to the list it resolved against.
  localAttachmentUrls = $state.raw<LocalAttachmentUrl[]>([]);
  imagePreview = $state<ImagePreviewState>();
  workspaceOperation = $state<string>();
  settingsOpen = $state(false);
  settingsSection = $state<SettingsSection>("editor");
  singlePaneMode = $state(false);
  storedPaneLayout = $state<PaneLayout>("columns");
  searchState = $state<
    | { status: "idle" }
    | { status: "pending" | "ready"; query: string }
    | { status: "failed"; query: string; message: string }
  >({ status: "idle" });
  disposed = false;

  searchPending = $derived(
    this.searchState.status === "pending" && Boolean(this.searchState.query.trim()),
  );
  searchError = $derived(this.searchState.status === "failed" ? this.searchState.message : "");
  activeVault = $derived(this.vaults.find(({ id }) => id === this.activeVaultId) ?? this.vaults[0]);
  vaultName = $derived(this.activeVault?.name ?? "Notes");
  notePageCount = $derived(Math.max(1, Math.ceil(this.results.length / NOTE_PAGE_SIZE)));
  hasContent = $derived(this.markdown.trim().length > 0);
  wordCount = $derived(countWords(this.markdown));
  readingMinutes = $derived(Math.ceil(this.wordCount / 220));
  noteTitle = $derived(titleFromMarkdown(this.markdown));
  markdownLineCount = $derived(countLines(this.markdown));
  // Narrow viewports show one pane at a time, where neither arrangement is visible.
  paneLayout = $derived<PaneLayout>(this.singlePaneMode ? "columns" : this.storedPaneLayout);
}

export function createPageController() {
  const self = new PageState();

  function resetSearch(): void {
    window.clearTimeout(searchTimer);
    searchTimer = undefined;
    searchSequence += 1;
  }

  const initialMarkdown = createInitialMarkdown("meta");
  self.markdown = initialMarkdown;
  const draft = createDraftController(initialMarkdown, {
    vault: () => (self.disposed ? undefined : self.vault),
    noteId: () => self.activeNoteId,
    markdown: () => self.markdown,
    clearing: () => clearingVault,
    reportError: (message) => {
      self.storageError = message;
    },
    async saved(opened, note) {
      appendNativeDirectoryNotice();
      try {
        await refreshResultsAfterSave(note);
        const pending = await opened.countPendingBackupOperations();
        if (opened === self.vault && !self.disposed) self.pendingBackupCount = pending;
      } catch {
        appendStorageNotice(
          "Your edit was saved, but the note list could not be refreshed. Reload to refresh it.",
        );
      }
    },
    async openCopy(id) {
      await loadNote(id);
      await refreshFileTree();
    },
  });
  const { saveDraft, settleDraft, queueSave, saveConflictCopy } = draft;

  const preferencesController = createPreferencesController();
  const confirmation = createConfirmation(loadDialogStyles);

  // Shared by the controllers below, which read it only once everything here exists.
  const host = extend(self, {
    draft,
    get preview(): ReturnType<typeof createPreviewRenderer> {
      return preview;
    },
    get find(): ReturnType<typeof createFindReplace> {
      return find;
    },
    get transfer(): ReturnType<typeof createTransferController> {
      return transferController;
    },
    confirmation,
    setSettingsSection,
    settleDraft,
    saveDraft,
    loadNote,
    openNote: selectNote,
    resetActiveNote,
    refreshFileTree,
    moveAttachmentFolder: renameAttachmentFolder,
    closeImagePreview,
    closePalette,
    resetSearch,
    openSettings,
    loadDialogStyles,
    loadGithubModule,
  });
  const fileTreeController = createFileTreeController(host);
  const transferController = createTransferController(host);
  const githubController = createGithubController(host);
  let previewMarkdown = $state(initialMarkdown);
  let observedVaultVersion = 0;
  let searchTimer: number | undefined = $state();
  let previewFrame: number | undefined = $state();
  let previewSettleTimer: number | undefined = $state();
  let pendingPreviewMarkdown = initialMarkdown;
  let searchSequence = 0;
  let settledSearchSequence = 0;
  let backlinksSequence = 0;
  let paletteNotes = $state.raw<NoteMetadata[]>([]);
  let recentNoteIds = $state<string[]>([]);
  let imagePreviewRequest = 0;
  const dialogStyles = createLazyResource(() =>
    loadLazyStylesModule().then((module) => module.loadDialogStyles()),
  );
  let serviceWorkerTimer: number | undefined;
  let settingsOpener: HTMLElement | undefined;
  let settingsRequest = 0;
  let sidebarDragCleanup: (() => void) | undefined;
  const startupDeadline = Date.now() + 5_000;
  let paletteOpener: HTMLElement | undefined;
  let paletteSidebarState: SidebarState | undefined;
  let unsubscribeVault: (() => void) | undefined;
  let remoteSyncRun: Promise<void> | undefined;
  let remoteSyncRequested = false;
  const remoteChanges: VaultChangeEvent[] = [];
  let noteLoadSequence = 0;
  let clearingVault = $state(false);
  // Escape, then Tab or Shift+Tab, moves focus out of the editor instead of indenting.
  let editorTabLeaves = false;
  let vaultGeneration = 0;
  let draftVersion = 0;
  let pendingNavigation: (() => Promise<void>) | undefined;
  let vaultPhase = $state<"closed" | "opening" | "ready" | "failed" | "closing">("closed");
  let startupFrame: number | undefined;

  function workspaceCommand<Args extends unknown[]>(
    action: (...args: Args) => Promise<void>,
    kind: "navigation" | "mutation" = "mutation",
    propagate = false,
  ): (...args: Args) => Promise<void> {
    return async (...args) => {
      if (self.disposed) return;
      if (self.workspaceOperation) {
        if (kind === "navigation")
          pendingNavigation = () => workspaceCommand(action, kind)(...args);
        if (propagate) throw new Error("Another workspace operation is still running. Try again.");
        return;
      }
      self.workspaceOperation = kind;
      try {
        if (remoteSyncRun) await remoteSyncRun;
        await action(...args);
        if (self.vault && vaultPhase === "ready")
          observedVaultVersion = await self.vault.getVersion().catch(() => observedVaultVersion);
      } catch (error) {
        self.storageError = errorMessage(error, "The operation could not be completed.");
        if (propagate) throw error;
      } finally {
        self.workspaceOperation = undefined;
        const next = pendingNavigation;
        pendingNavigation = undefined;
        if (next && !self.disposed) void next();
        else startRemoteSync();
      }
    };
  }

  const editorBlocked = $derived(
    self.workspaceOperation !== undefined ||
      (vaultPhase !== "ready" && vaultPhase !== "failed") ||
      (vaultPhase === "ready" && !self.activeNoteId) ||
      draft.status === "loading" ||
      clearingVault,
  );

  let verificationStartedFor: Vault | undefined;
  $effect(() => {
    if (editorBlocked || !self.vault || self.vault === verificationStartedFor) return;
    const opened = self.vault;
    verificationStartedFor = opened;
    void opened.verifyNoteFiles().then(
      () => {
        if (!self.disposed && self.vault === opened) appendNativeDirectoryNotice();
      },
      () => {
        if (!self.disposed && self.vault === opened)
          appendStorageNotice(
            "Some note files could not be verified. The latest saved text is in the browser database. Reload to retry.",
          );
      },
    );
  });

  const preview = createPreviewRenderer({
    source: () => previewMarkdown,
    attachments: () => self.localAttachmentUrls,
    noteSourcePath: () => self.activeNoteSourcePath,
    resolveAttachmentUrl,
  });
  const findCanEdit = $derived(!editorBlocked && transferController.transferState !== "working");
  const find = createFindReplace({
    markdown: () => self.markdown,
    canEdit: () => findCanEdit,
    editor: () => self.editor,
    editorSelection: () => getEditorSelection(),
    revealSource: () => {
      if (!self.sourcePaneVisible) {
        if (self.singlePaneMode) showOnlyPane("source");
        else toggleSourcePane();
      }
    },
    openSidebar: () => {
      const previous = { collapsed: self.sidebarCollapsed, open: self.sidebarOpen };
      self.sidebarCollapsed = false;
      if (self.singlePaneMode) self.sidebarOpen = true;
      return () => {
        self.sidebarCollapsed = previous.collapsed;
        self.sidebarOpen = previous.open;
      };
    },
    restoreFocus: restoreModalFocus,
  });
  const orderedResults = $derived(
    self.results.toSorted((left, right) =>
      compareSidebarNotes(left.note, right.note, preferencesController.sidebarSort),
    ),
  );
  const visibleResults = $derived(
    orderedResults.slice(self.notePage * NOTE_PAGE_SIZE, (self.notePage + 1) * NOTE_PAGE_SIZE),
  );

  const recentNotes = $derived(
    recentNoteIds
      .map((id) => paletteNotes.find((note) => note.id === id))
      .filter((note): note is NoteMetadata => Boolean(note)),
  );
  const fontsAreDefault = $derived(
    (Object.keys(defaultFontChoices) as FontRole[]).every(
      (role) => preferencesController.fonts[role] === defaultFontChoices[role],
    ),
  );
  const shortcutsAreDefault = $derived(
    (Object.keys(defaultKeyboardShortcuts) as ShortcutAction[]).every((action) =>
      shortcutsEqual(preferencesController.shortcuts[action], defaultKeyboardShortcuts[action]),
    ),
  );
  function paletteNoteItem(
    note: NoteMetadata,
    id: string,
    group: string,
    hint: string,
    keywords: string,
  ) {
    return {
      id,
      group,
      label: note.title || "Untitled",
      hint,
      icon: FileText,
      keywords,
      run: () => void workspaceCommand(selectNote, "navigation")(note.id),
    };
  }

  const paletteNoteItems = $derived.by(() => {
    if (self.searchQuery.trim()) {
      if (self.searchPending) return [];
      return self.results.map((result) =>
        paletteNoteItem(
          result.note,
          `search-note-${result.note.id}`,
          "Notes",
          result.excerpt || "Title match",
          `${self.searchQuery} note open jump ${result.note.sourcePath ?? ""} ${result.excerpt}`,
        ),
      );
    }

    return [
      ...recentNotes.map((note) =>
        paletteNoteItem(
          note,
          `recent-note-${note.id}`,
          "Recent",
          note.id === self.activeNoteId ? "Open note" : formatNoteDate(note.updatedAt),
          "recent note open jump",
        ),
      ),
      ...paletteNotes.map((note) =>
        paletteNoteItem(
          note,
          `note-${note.id}`,
          "Notes",
          note.id === self.activeNoteId ? "Open note" : formatNoteDate(note.updatedAt),
          "note open jump",
        ),
      ),
    ];
  });

  const paletteActions: PaletteActions = {
    shortcutLabel: preferencesController.shortcutLabel,
    createNote: workspaceCommand(fileTreeController.createNote),
    createNoteFromTemplate: () => void workspaceCommand(creation.showTemplates)(),
    openDailyNote: () => void workspaceCommand(creation.openDailyNote)(),
    showNoteHistory: () => void history.show(),
    saveDraft,
    toggleTrash: fileTreeController.toggleTrash,
    emptyTrash: workspaceCommand(fileTreeController.emptyTrash),
    attachFile: () => self.attachmentInput?.click(),
    setAttachmentsHidden,
    openSettings,
    openFind,
    insertSyntax,
    prefixLine,
    toggleCheckboxAtCaret,
    toggleSourcePane,
    toggleRenderedPane,
    swapPanes,
    togglePaneLayout,
    toggleScrollSync,
    toggleSidebar,
    setSidebarSide,
    setTheme: preferencesController.setTheme,
    beginBackup: workspaceCommand(githubController.beginBackup),
    openRestore: workspaceCommand(githubController.openRestore),
    importFolder: () => transferController.folderInput?.click(),
    importZip: () => transferController.zipInput?.click(),
    exportFolder: workspaceCommand(transferController.exportFolder),
    exportZip: workspaceCommand(transferController.exportZip),
    resetFonts: preferencesController.resetFonts,
    resetShortcuts: preferencesController.resetShortcuts,
    ensurePersistentStorage,
    copyNoteAs: transferController.copyNoteAs,
    exportNoteAs: workspaceCommand(transferController.exportNoteAs),
  };

  const paletteItems = $derived<PaletteCommand[]>([
    ...paletteNoteItems,
    ...paletteCommands(
      {
        activeNoteId: self.activeNoteId,
        attachmentFolder: self.attachmentFolder,
        attachmentsHidden: self.attachmentsHidden,
        effectivePaneLayout: self.paneLayout,
        fontsAreDefault,
        githubState: githubController.githubState,
        hasContent: self.hasContent,
        isOnline: self.isOnline,
        renderedPaneVisible: self.renderedPaneVisible,
        saveState: draft.status,
        scrollSync: self.scrollSync,
        shortcutsAreDefault,
        sidebarCollapsed: self.sidebarCollapsed,
        sidebarSide: self.sidebarSide,
        singlePaneMode: self.singlePaneMode,
        sourcePaneVisible: self.sourcePaneVisible,
        theme: preferencesController.theme,
        transferState: transferController.transferState,
        trashOpen: fileTreeController.trashOpen,
        trashedCount: self.trashedNotes.length,
      },
      paletteActions,
    ),
  ]);

  const creation = createNoteCreationController({
    vault: () => self.vault,
    vaultId: () => self.activeVaultId || "default",
    settle: settleDraft,
    prepare: loadDialogStyles,
    open: (id) => navigateToNote(id),
    refresh: async () => void (await refreshFileTree()),
    showError: (message) => {
      self.storageError = message;
    },
  });

  const history = createHistoryController({
    vault: () => self.vault,
    noteId: () => self.activeNoteId,
    settle: settleDraft,
    prepare: loadDialogStyles,
    reload: async () => {
      await loadNote(self.activeNoteId);
      await refreshFileTree();
    },
  });

  function loadDialogStyles(): Promise<void> {
    return dialogStyles.load();
  }

  function revealStartupShell(): void {
    const startupShell = document.getElementById("startup-shell");
    if (!startupShell) return;

    const app = document.querySelector<HTMLElement>(".app");
    const sidebar = document.querySelector<HTMLElement>(".sidebar");
    const editorShell = document.querySelector<HTMLElement>(".editor-shell");
    const appReady = app && getComputedStyle(app).display === "grid";
    const sidebarDisplay = sidebar ? getComputedStyle(sidebar).display : "";
    const sidebarReady = sidebarDisplay === "flex" || sidebarDisplay === "none";
    const editorReady = editorShell && getComputedStyle(editorShell).display === "grid";

    if ((!appReady || !sidebarReady || !editorReady) && Date.now() < startupDeadline) {
      startupFrame = window.requestAnimationFrame(() => {
        if (!self.disposed) revealStartupShell();
      });
      return;
    }

    startupShell.remove();
  }

  $effect(() => {
    const noteId = page.state.onyxNoteId;
    untrack(() => {
      const vaultId = page.state.onyxVaultId;
      if (
        typeof noteId !== "string" ||
        !noteId ||
        (noteId === self.activeNoteId && (!vaultId || vaultId === self.activeVaultId))
      )
        return;
      void workspaceCommand(async () => {
        if (vaultId && vaultId !== self.activeVaultId) await selectVault(vaultId);
        await selectNote(noteId);
      }, "navigation")();
    });
  });

  onMount(() => {
    revealStartupShell();
    preferencesController.load();
    if (preferencesController.primaryModifier === "control" && self.markdown === initialMarkdown) {
      self.markdown = createInitialMarkdown(preferencesController.primaryModifier);
      updatePreviewImmediately(self.markdown);
      draft.reset(self.markdown, 0);
      draft.status = "loading";
    }
    self.isOnline = navigator.onLine;
    const storageSupport = detectBrowserStorageSupport();
    self.storageNotice = browserStorageWarnings(storageSupport).join(" ");
    const listeners = new AbortController();
    const { signal } = listeners;
    const narrowQuery = matchMedia(NARROW_VIEWPORT);
    const onViewportChange = () => {
      self.singlePaneMode = narrowQuery.matches;
      applyPanePreferences();
    };
    onViewportChange();
    narrowQuery.addEventListener("change", onViewportChange, { signal });
    self.sidebarSide = readLocalStorage("onyx:sidebar-side") === "right" ? "right" : "left";
    self.sidebarWidth = clampSidebarWidth(storedNumber("onyx:sidebar-width", self.sidebarWidth));
    self.splitRatio = clampSplitRatio(storedNumber("onyx:split-ratio", self.splitRatio));
    self.contentWidth = clampContentWidth(storedNumber("onyx:content-width", self.contentWidth));
    const stopPreferenceWarnings = subscribePreferenceWriteFailures(() => {
      appendStorageNotice(
        "Browser preferences could not be saved. Changes apply to this tab until it closes.",
      );
    });
    const stopPreferenceWatch = preferencesController.watch();
    void loadVaultRegistry()
      .then(async (registry) => {
        if (self.disposed) return;
        self.vaults = registry.vaults;
        self.activeVaultId = registry.activeId;
        await workspaceCommand(openVault)();
      })
      .catch((error) => {
        self.storageError = errorMessage(error, "The vault registry could not be opened.");
        draft.status = "error";
        vaultPhase = "failed";
      })
      .then(() => syncHistoryState(self.activeNoteId, true))
      .finally(scheduleServiceWorkerRegistration);
    if (self.isOnline) githubController.scheduleRestore(DEFERRED_STARTUP_DELAY_MS);
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (self.markdown === draft.lastSavedMarkdown) return;
      event.preventDefault();
    };
    const onFocusIn = () => {
      editorTabLeaves = false;
    };
    const onOnline = () => {
      self.isOnline = true;
      void githubController.restoreGitHub();
    };
    const onOffline = () => {
      self.isOnline = false;
      if (githubController.restoreState !== "restoring") githubController.restoreModalOpen = false;
      githubController.cancelScheduledRestore();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden" && self.markdown !== draft.lastSavedMarkdown)
        void saveDraft();
      if (document.visibilityState === "visible") {
        const opened = self.vault;
        if (opened)
          void opened
            .getVersion()
            .then((version) => {
              if (!self.disposed && opened === self.vault && version !== observedVaultVersion)
                queueRemoteVaultSync({
                  kind: "vault",
                  occurredAt: new Date().toISOString(),
                  sourceId: "resume",
                });
            })
            .catch(() =>
              appendStorageNotice(
                "The vault could not be refreshed. Reload Onyx to reconnect storage.",
              ),
            );
        void loadVaultRegistry()
          .then((registry) => {
            if (!self.disposed) self.vaults = registry.vaults;
          })
          .catch(() => undefined);
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload, { signal });
    window.addEventListener("keydown", handleShortcut, { signal });
    window.addEventListener("focusin", onFocusIn, { signal });
    window.addEventListener("online", onOnline, { signal });
    window.addEventListener("offline", onOffline, { signal });
    document.addEventListener("visibilitychange", onVisibilityChange, { signal });
    return () => {
      self.disposed = true;
      vaultGeneration += 1;
      noteLoadSequence += 1;
      searchSequence += 1;
      confirmation.dispose();
      find.dispose();
      sidebarDragCleanup?.();
      if (startupFrame !== undefined) cancelAnimationFrame(startupFrame);
      listeners.abort();
      stopPreferenceWatch();
      stopPreferenceWarnings();
      void draft.cancelPending();
      window.clearTimeout(searchTimer);
      cancelPreview();
      window.clearTimeout(serviceWorkerTimer);
      githubController.dispose();
      unsubscribeVault?.();
      preview.dispose();
      releaseLocalAttachmentUrls();
      closeImagePreview();
      void self.vault?.close();
    };
  });

  function registerServiceWorker(): void {
    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/service-worker.js", { type: "module" }).catch(() => {
        if (!self.disposed)
          appendStorageNotice("Offline support could not be initialized. Reload to try again.");
      });
    }
  }

  function scheduleServiceWorkerRegistration(): void {
    if (self.disposed || serviceWorkerTimer !== undefined) return;
    serviceWorkerTimer = window.setTimeout(() => {
      serviceWorkerTimer = undefined;
      registerServiceWorker();
    }, DEFERRED_STARTUP_DELAY_MS);
  }

  function setSettingsSection(value: SettingsSection): void {
    self.settingsSection = value;
    if (value === "github" && self.isOnline && githubController.cancelScheduledRestore()) {
      void githubController.restoreGitHub();
    }
  }

  async function openSettings(target: SettingsSection = "editor"): Promise<void> {
    if (!self.settingsOpen && document.activeElement instanceof HTMLElement) {
      settingsOpener = document.activeElement;
    }
    const request = ++settingsRequest;
    setSettingsSection(target);
    await loadDialogStyles();
    if (!self.disposed && request === settingsRequest) self.settingsOpen = true;
  }

  function closeSettings(): void {
    settingsRequest += 1;
    self.settingsOpen = false;
    const opener = settingsOpener;
    settingsOpener = undefined;
    restoreModalFocus(opener);
  }

  function restoreModalFocus(opener: HTMLElement | undefined): void {
    if (!opener) return;
    requestAnimationFrame(() => {
      if (
        self.disposed ||
        self.paletteOpen ||
        find.isOpen ||
        self.settingsOpen ||
        githubController.restoreModalOpen ||
        self.imagePreview ||
        confirmation.request
      )
        return;
      if (opener.isConnected) opener.focus();
    });
  }

  async function clearVault(expectedVersion?: number): Promise<void> {
    if (!self.vault || clearingVault) return;
    clearingVault = true;
    const pendingSave = draft.cancelPending();
    try {
      if (pendingSave) await pendingSave;
      await self.vault.clear(expectedVersion);
      resetEditorAfterVaultClear();
      await runSearch("");
      self.pendingBackupCount = await self.vault.countPendingBackupOperations();
    } finally {
      clearingVault = false;
    }
  }

  async function syncHistoryState(noteId: string, replace = false): Promise<void> {
    try {
      await goto("", {
        shallow: true,
        ...(replace ? { replace: true } : {}),
        reset: false,
        state: { onyxVaultId: self.activeVaultId, onyxNoteId: noteId },
      });
    } catch {
      // History is best-effort; navigation still works without it.
    }
  }

  function resetEditorAfterVaultClear(): void {
    resetSearch();
    noteLoadSequence += 1;
    self.searchQuery = "";
    self.searchState = { status: "idle" };
    self.notePage = 0;
    self.results = [];
    self.folders = [];
    self.vaultAttachments = [];
    self.trashedNotes = [];
    fileTreeController.trashOpen = false;
    paletteNotes = [];
    self.activeNoteId = "";
    self.activeNoteSourcePath = undefined;
    releaseLocalAttachmentUrls();
    closeImagePreview();
    self.markdown = "";
    draft.reset("", 0);
    updatePreviewImmediately("");
    self.storageError = "";
    self.editor?.resetHistory();
  }

  $effect(() => {
    const due =
      githubController.githubBackup?.autoBackup === true &&
      self.pendingBackupCount > 0 &&
      self.isOnline &&
      githubController.githubState === "connected" &&
      !githubController.autoBackupPaused &&
      githubController.backupState !== "backing-up" &&
      self.workspaceOperation === undefined &&
      vaultPhase === "ready" &&
      draft.status === "saved" &&
      !githubController.restoreModalOpen &&
      !confirmation.request;
    // Each new pending change restarts the wait, so backups run once editing settles.
    track(self.pendingBackupCount);
    untrack(() => githubController.scheduleAutoBackup(due));
  });

  const noteDateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
  const commitDateFormatter = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

  function formatNoteDate(value: string): string {
    if (!value) return "";
    return `Edited ${noteDateFormatter.format(new Date(value))}`;
  }

  function formatCommitDate(value: string): string {
    if (!value) return "Unknown date";
    return commitDateFormatter.format(new Date(value));
  }

  async function openVault(): Promise<void> {
    const generation = ++vaultGeneration;
    vaultPhase = "opening";
    self.storageError = "";
    draft.status = "loading";
    self.notesLoaded = false;
    try {
      if (self.vaults.length === 0) {
        const registry = await loadVaultRegistry();
        self.vaults = registry.vaults;
        self.activeVaultId = registry.activeId;
      }
      readAttachmentPreferences();
      const opened = await Vault.open(self.activeVault ? vaultOptions(self.activeVault) : {});
      if (self.disposed || generation !== vaultGeneration) {
        await opened.close();
        return;
      }
      self.vault = opened;
      unsubscribeVault?.();
      unsubscribeVault = self.vault.subscribe(queueRemoteVaultSync);
      const tree = await self.vault.ensureInitialNote(async () => {
        const legacyDraft =
          self.activeVault && isDefaultVault(self.activeVault) ? await readLegacyDraft() : "";
        const contents =
          legacyDraft || createInitialMarkdown(preferencesController.primaryModifier);
        return {
          title: titleFromMarkdown(contents),
          markdown: contents,
        };
      });
      self.folders = tree.folders;
      await loadNote(tree.notes[0]!.id);
      self.vaultAttachments = tree.attachments;
      self.trashedNotes = tree.trashedNotes;
      paletteNotes = tree.notes;
      await runSearch("");
      if (self.searchQuery.trim()) await runSearch(self.searchQuery);
      const backup = await self.vault.getBackupStatus();
      githubController.githubBackup = backup.githubBackup;
      self.pendingBackupCount = backup.pendingCount;
      observedVaultVersion = backup.version;
      vaultPhase = "ready";
      void self.vault
        .purgeExpiredTrash()
        .then(async (purged) => {
          if (purged.length > 0 && opened === self.vault && !self.disposed) await refreshFileTree();
        })
        .catch(() => undefined);
      appendNativeDirectoryNotice();
      if (detectBrowserStorageSupport().persistentStorage) void ensurePersistentStorage();
    } catch (error) {
      if (generation !== vaultGeneration || self.disposed) return;
      const failed = self.vault;
      self.vault = undefined;
      await failed?.close();
      vaultPhase = "failed";
      self.storageError = errorMessage(error, "Your notes could not be opened.");
      draft.status = "error";
    }
  }

  async function selectVault(id: string): Promise<void> {
    if (id === self.activeVaultId || transferController.transferState === "working") return;
    if (!self.vaults.some((candidate) => candidate.id === id) || !(await settleDraft())) return;
    await activateVault(id, self.vaults);
  }

  async function activateVault(id: string, next: VaultDescriptor[]): Promise<void> {
    self.vaults = (await writeVaultRegistry({ activeId: id, vaults: next })).vaults;
    self.activeVaultId = id;
    await reopenVault();
  }

  async function createVault(name = "Notes"): Promise<void> {
    if (transferController.transferState === "working" || !(await settleDraft())) return;
    const descriptor = createVaultDescriptor(name, self.vaults);
    await activateVault(descriptor.id, [...self.vaults, descriptor]);
  }

  async function renameVault(id: string, name: string): Promise<void> {
    const target = self.vaults.find((candidate) => candidate.id === id);
    const trimmed = normalizeVaultName(name);
    if (!target || !trimmed || trimmed === target.name) return;
    const unique = uniqueVaultName(
      trimmed,
      self.vaults.filter((candidate) => candidate.id !== id),
    );
    const next = self.vaults.map((vault) => (vault.id === id ? { ...vault, name: unique } : vault));
    self.vaults = (
      await writeVaultRegistry({ activeId: self.activeVaultId, vaults: next }, id)
    ).vaults;
  }

  async function reopenVault(): Promise<void> {
    unsubscribeVault?.();
    unsubscribeVault = undefined;
    await draft.cancelPending();
    remoteChanges.length = 0;
    remoteSyncRequested = false;
    vaultPhase = "closing";
    vaultGeneration += 1;
    const previousVault = self.vault;
    self.vault = undefined;
    await previousVault?.close();
    resetEditorAfterVaultClear();
    githubController.resetForVaultSwitch();
    recentNoteIds = [];
    self.paletteOpen = false;
    find.close();
    self.pendingBackupCount = 0;
    self.sidebarOpen = false;
    await openVault();
  }

  async function ensurePersistentStorage(): Promise<void> {
    if (!self.vault || (await self.vault.isStoragePersistent())) return;
    if (await self.vault.requestPersistentStorage()) return;
    appendStorageNotice(persistenceDeniedMessage());
  }

  // Not persisted, so the warning returns on the next load if storage is still not durable.
  function dismissStorageNotice(): void {
    self.storageNotice = "";
  }

  function appendStorageNotice(message: string): void {
    if (self.storageNotice.includes(message)) return;
    self.storageNotice = self.storageNotice ? `${self.storageNotice} ${message}` : message;
  }

  function appendNativeDirectoryNotice(): void {
    const status = self.vault?.getFileStorageStatus();
    if (status?.pendingNoteFiles)
      appendStorageNotice(
        "Some note files need repair because storage is full. The latest text is saved in the browser database; export a ZIP or back up to GitHub.",
      );
    if (!status?.nativeDirectoryName || status.nativeDirectoryPermission === "granted") return;
    appendStorageNotice(
      status.nativeDirectoryPermission === "error"
        ? `${status.nativeDirectoryName} could not be updated. Onyx is using OPFS until you reconnect the folder in Settings → Storage.`
        : `Access to ${status.nativeDirectoryName} expired or was revoked. Onyx is using OPFS until you reconnect the folder in Settings → Storage.`,
    );
  }

  async function readLegacyDraft(): Promise<string> {
    try {
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle("onyx");
      const handle = await directory.getFileHandle("welcome-to-onyx.md");
      return await (await handle.getFile()).text();
    } catch {
      return "";
    }
  }

  async function loadNote(id: string): Promise<void> {
    if (!self.vault) return;
    const currentVault = self.vault;
    const sequence = ++noteLoadSequence;
    const version = draftVersion;
    const note = await currentVault.getNote(id);
    if (!note || note.deletedAt) return;
    const folder = self.attachmentFolder;
    const attachments = await currentVault.readAttachments(
      (attachment) =>
        attachment.noteId === note.id ||
        (attachment.sourcePath !== undefined && isPathWithin(attachment.sourcePath, folder)),
    );
    const nextUrls = attachments.map(({ metadata, file }): LocalAttachmentUrl => ({
      name: metadata.name,
      sourcePath: metadata.sourcePath,
      url: URL.createObjectURL(safeAttachmentBlob(file, metadata.type)),
    }));
    // Prepare previews when switching notes; with no active note, show the editor immediately.
    if (self.activeNoteId && sequence === noteLoadSequence) {
      await preview.render(note.markdown, {
        attachments: nextUrls,
        noteSourcePath: note.sourcePath,
      });
    }
    if (
      self.disposed ||
      currentVault !== self.vault ||
      sequence !== noteLoadSequence ||
      version !== draftVersion
    ) {
      for (const attachment of nextUrls) URL.revokeObjectURL(attachment.url);
      return;
    }
    releaseLocalAttachmentUrls();
    self.localAttachmentUrls = nextUrls;
    self.activeNoteSourcePath = note.sourcePath;
    self.activeNoteId = note.id;
    draftVersion += 1;
    self.markdown = note.markdown;
    updatePreviewImmediately(note.markdown);
    draft.reset(note.markdown, note.revision);
    self.editor?.resetHistory();
    self.storageError = "";
    self.sidebarOpen = false;
  }

  function queueRemoteVaultSync(change: VaultChangeEvent): void {
    remoteChanges.push(change);
    remoteSyncRequested = true;
    startRemoteSync();
  }

  function startRemoteSync(): void {
    if (self.disposed || self.workspaceOperation || remoteSyncRun || !remoteSyncRequested) return;
    const run = syncRemoteVault();
    remoteSyncRun = run;
    void run
      .finally(() => {
        if (remoteSyncRun === run) remoteSyncRun = undefined;
      })
      .catch(() => {
        self.storageError =
          "Changes made in another tab could not be loaded. Reload Onyx to see them.";
      });
  }

  async function syncRemoteVault(): Promise<void> {
    while (remoteSyncRequested) {
      remoteSyncRequested = false;
      const changes = remoteChanges.splice(0);
      const opened = self.vault;
      if (!opened || self.disposed) continue;
      const tree = await opened.listFileTree();
      if (opened !== self.vault || self.disposed) return;
      const notes = tree.notes;
      const activeChanged = changes.some(
        (change) => change.kind === "vault" || change.noteId === self.activeNoteId,
      );
      const hasUnsavedDraft = self.markdown !== draft.lastSavedMarkdown;
      const changedRevision =
        tree.notes.find((note) => note.id === self.activeNoteId)?.revision !== draft.revision;
      if (activeChanged && hasUnsavedDraft && changedRevision) {
        draft.markConflict();
      } else if (activeChanged && self.activeNoteId && !hasUnsavedDraft) {
        const activeNote = notes.find((note) => note.id === self.activeNoteId);
        if (activeNote) await loadNote(activeNote.id);
        else resetActiveNote();
      } else if (!self.activeNoteId && notes[0]) {
        await loadNote(notes[0].id);
      } else if (!notes.length && !hasUnsavedDraft) {
        resetActiveNote();
      }
      await runSearch(self.searchQuery);
      paletteNotes = notes;
      self.vaultAttachments = tree.attachments;
      self.trashedNotes = tree.trashedNotes;
      const backup = await opened.getBackupStatus();
      if (opened === self.vault && !self.disposed) {
        githubController.githubBackup = backup.githubBackup;
        self.pendingBackupCount = backup.pendingCount;
        observedVaultVersion = backup.version;
      }
    }
  }

  function resetActiveNote(): void {
    noteLoadSequence += 1;
    releaseLocalAttachmentUrls();
    self.activeNoteSourcePath = undefined;
    self.activeNoteId = "";
    self.markdown = "";
    updatePreviewImmediately("");
    draft.reset("", 0);
    self.editor?.resetHistory();
  }

  function resolveAttachmentUrl(destination: string): string | undefined {
    return resolveLocalAttachmentUrl(
      destination,
      self.activeNoteSourcePath,
      self.localAttachmentUrls,
    );
  }

  function releaseLocalAttachmentUrls(): void {
    for (const attachment of self.localAttachmentUrls) URL.revokeObjectURL(attachment.url);
    self.localAttachmentUrls = [];
  }

  function closeImagePreview(): void {
    imagePreviewRequest += 1;
    const preview = self.imagePreview;
    self.imagePreview = undefined;
    if (preview) URL.revokeObjectURL(preview.url);
  }

  async function selectNote(id: string): Promise<void> {
    if (id === self.activeNoteId || transferController.transferState === "working") return;
    if (!(await settleDraft())) return;
    await loadNote(id);
    if (self.activeNoteId !== id) return;
    recentNoteIds = [id, ...recentNoteIds.filter((recentId) => recentId !== id)].slice(0, 8);
  }

  async function scrollToNoteFragment(fragment: string): Promise<void> {
    if (!fragment) return;
    await tick();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const decoded = decodePath(fragment);
    const renderedPane = document.querySelector<HTMLElement>(".rendered-pane");
    const elementsWithIds = renderedPane?.querySelectorAll<HTMLElement>("[id]");
    for (const candidate of [
      decoded,
      `user-content-${decoded}`,
      fragment,
      `user-content-${fragment}`,
    ]) {
      if (!candidate) continue;
      const element =
        [...(elementsWithIds ?? [])].find(
          (candidateElement) => candidateElement.id === candidate,
        ) ?? (renderedPane ? undefined : document.getElementById(candidate));
      if (element) {
        element.scrollIntoView();
        return;
      }
    }
    const normalizedFragment = decoded.trim().toLocaleLowerCase();
    const heading = [
      ...(renderedPane?.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6") ?? []),
    ].find((candidate) => candidate.textContent?.trim().toLocaleLowerCase() === normalizedFragment);
    heading?.scrollIntoView();
  }

  /**
   * Opens a relative Markdown link (`other.md`, `./other.md`, `../other.md`,
   * `other.md#heading`) as its Onyx note. The rendered click handler already
   * prevented the browser navigation, so missing notes fail gracefully by doing
   * nothing instead of hitting a SvelteKit 404.
   */
  async function openNoteLink(href: string): Promise<void> {
    const parsed = parseRelativeNoteLink(href, self.activeNoteSourcePath);
    if (!parsed) return;
    const notes = await listNotesForLinks();
    const id = findNoteIdForPath(notes, parsed.path);
    if (id) await navigateToNote(id, parsed.fragment);
  }

  async function listNotesForLinks(): Promise<NoteMetadata[]> {
    try {
      return self.vault ? await self.vault.listNotes() : paletteNotes;
    } catch {
      return paletteNotes;
    }
  }

  /** Follows a [[wiki link]], offering to create the note when none has that name. */
  async function openWikiLink(target: string): Promise<void> {
    const { name, fragment } = splitWikiTarget(target);
    if (!name) {
      await navigateToNote(self.activeNoteId, fragment);
      return;
    }
    const note = createWikiLinkResolver(await listNotesForLinks())(name, self.activeNoteSourcePath);
    if (note) {
      await navigateToNote(note.id, fragment);
      return;
    }
    const fileName = basename(name);
    const confirmed = await confirmation.ask({
      eyebrow: "Wiki link",
      title: `Create “${fileStem(fileName)}”?`,
      message: `No note is named “${name}” yet. Onyx can create it${parentPath(name) ? ` in ${parentPath(name)}` : ""} and open it.`,
      confirmLabel: "Create note",
    });
    if (confirmed) await fileTreeController.createNote(parentPath(name), fileName);
  }

  // Backlinks only supplement the note, so a failed lookup shows none rather than an error.
  async function refreshBacklinks(): Promise<void> {
    const currentVault = self.vault;
    const noteId = self.activeNoteId;
    const sequence = ++backlinksSequence;
    let next: NoteMetadata[] = [];
    let mentions: typeof self.unlinkedMentions = [];
    if (currentVault && noteId) {
      try {
        ({ backlinks: next, mentions } = await currentVault.listNoteConnections(noteId));
      } catch {
        next = [];
      }
    }
    if (sequence === backlinksSequence) {
      self.backlinks = next;
      self.unlinkedMentions = mentions;
    }
  }

  $effect(() => {
    track(self.activeNoteId, paletteNotes);
    untrack(() => void refreshBacklinks());
  });

  async function linkUnlinkedMention(
    mention: (typeof self.unlinkedMentions)[number],
  ): Promise<void> {
    if (!self.vault || !(await settleDraft())) return;
    await self.vault.linkMention(mention.noteId, self.activeNoteId, mention.start, mention.end);
    await refreshFileTree();
    await refreshBacklinks();
  }

  async function navigateOutline(heading: NoteHeading, index: number): Promise<void> {
    const current =
      preview.outlineSource === self.markdown
        ? heading
        : currentHeading(preview.outline, index, noteOutline(self.markdown));
    if (!current) return;
    self.editor?.revealRange(current.start, current.end);
    await tick();
    const element = document.querySelectorAll<HTMLElement>(
      ".rendered-pane article :is(h1,h2,h3,h4,h5,h6)",
    )[index];
    if (element?.id) await scrollToNoteFragment(element.id);
    else element?.scrollIntoView();
  }

  function openTag(tag: string): void {
    openPalette();
    queueSearch(`#${tag}`);
  }

  // Records the jump in browser history so Back returns to the note the link was in.
  async function navigateToNote(id: string, fragment = ""): Promise<void> {
    if (id === self.activeNoteId) {
      if (fragment) {
        await preview.render(previewMarkdown);
        await scrollToNoteFragment(fragment);
      }
      return;
    }
    const sourceId = self.activeNoteId;
    await syncHistoryState(sourceId, true);
    await selectNote(id);
    if (self.activeNoteId !== id) return;
    await syncHistoryState(id);
    if (fragment) await scrollToNoteFragment(fragment);
  }

  async function refreshFileTree(): Promise<NoteMetadata[]> {
    const opened = self.vault;
    if (!opened) return [];
    const [tree, pending] = await Promise.all([
      opened.listFileTree(),
      opened.countPendingBackupOperations(),
    ]);
    if (opened === self.vault) self.pendingBackupCount = pending;
    self.folders = tree.folders;
    self.vaultAttachments = tree.attachments;
    self.trashedNotes = tree.trashedNotes;
    paletteNotes = tree.notes;
    if (self.searchQuery.trim()) await runSearch(self.searchQuery);
    else showAllNotes(tree.notes);
    return tree.notes;
  }

  function updateMarkdown(value: string): void {
    if (value === self.markdown) return;
    draftVersion += 1;
    self.markdown = value;
    preview.ensureFullParser();
    queuePreview(value);
    queueSave();
  }

  // Coalesce bursts of input without waiting for the editor to become idle.
  function queuePreview(value: string): void {
    pendingPreviewMarkdown = value;
    const show = () => {
      cancelPreview();
      previewMarkdown = pendingPreviewMarkdown;
    };
    window.clearTimeout(previewSettleTimer);
    previewSettleTimer = window.setTimeout(show, PREVIEW_SETTLE_MS);
    previewFrame ??= window.requestAnimationFrame(() => {
      previewFrame = undefined;
      previewMarkdown = pendingPreviewMarkdown;
    });
  }

  function cancelPreview(): void {
    if (previewFrame !== undefined) window.cancelAnimationFrame(previewFrame);
    window.clearTimeout(previewSettleTimer);
    previewFrame = undefined;
    previewSettleTimer = undefined;
  }

  function updatePreviewImmediately(value: string): void {
    cancelPreview();
    pendingPreviewMarkdown = value;
    previewMarkdown = value;
  }

  function setSplitRatio(value: number): void {
    self.splitRatio = clampSplitRatio(value);
  }

  function saveSplitRatio(): void {
    writeLocalStorage("onyx:split-ratio", self.splitRatio.toFixed(1));
  }

  function setContentWidth(value: number): void {
    self.contentWidth = clampContentWidth(value);
    writeLocalStorage("onyx:content-width", String(self.contentWidth));
  }

  // A single-pane viewport switches views instead of splitting, and leaves the stored split alone.
  function showOnlyPane(pane: "source" | "rendered"): void {
    self.sourcePaneVisible = pane === "source";
    self.renderedPaneVisible = pane === "rendered";
  }

  function swapPanes(): void {
    if (self.singlePaneMode) return;
    self.paneOrder = self.paneOrder === "source-first" ? "rendered-first" : "source-first";
    // The panes trade places, so the stored split has to follow them to keep their sizes.
    self.splitRatio = clampSplitRatio(100 - self.splitRatio);
    writeLocalStorage("onyx:pane-order", self.paneOrder);
    saveSplitRatio();
  }

  function togglePaneLayout(): void {
    if (self.singlePaneMode) return;
    self.storedPaneLayout = self.storedPaneLayout === "columns" ? "rows" : "columns";
    writeLocalStorage("onyx:pane-layout", self.storedPaneLayout);
  }

  function placePane(pane: "source" | "rendered", edge: PaneEdge): void {
    if (self.singlePaneMode) return;
    const layout: PaneLayout = edge === "left" || edge === "right" ? "columns" : "rows";
    const leads = edge === "left" || edge === "top";
    const order: PaneOrder = (pane === "rendered") === leads ? "rendered-first" : "source-first";
    if (order !== self.paneOrder) swapPanes();
    if (layout !== self.storedPaneLayout) togglePaneLayout();
  }

  function applyPanePreferences(): void {
    self.storedPaneLayout = readLocalStorage("onyx:pane-layout") === "rows" ? "rows" : "columns";
    self.paneOrder =
      readLocalStorage("onyx:pane-order") === "rendered-first" ? "rendered-first" : "source-first";
    const storedSourcePane = readLocalStorage("onyx:output-pane-visible");
    const storedRenderedPane = readLocalStorage("onyx:rendered-pane-visible");
    self.scrollSync = readLocalStorage("onyx:scroll-sync") !== "false";
    if (self.singlePaneMode) {
      showOnlyPane(
        storedRenderedPane === undefined || storedRenderedPane === "false" ? "source" : "rendered",
      );
      return;
    }
    self.sourcePaneVisible = storedSourcePane !== "false";
    self.renderedPaneVisible = storedRenderedPane !== "false";
    if (!self.sourcePaneVisible && !self.renderedPaneVisible) self.sourcePaneVisible = true;
  }

  function toggleSourcePane(): void {
    if (self.singlePaneMode) showOnlyPane(self.sourcePaneVisible ? "rendered" : "source");
    else if (!self.sourcePaneVisible || self.renderedPaneVisible) {
      self.sourcePaneVisible = !self.sourcePaneVisible;
      writeLocalStorage("onyx:output-pane-visible", String(self.sourcePaneVisible));
    }
  }

  function toggleRenderedPane(): void {
    if (self.singlePaneMode) showOnlyPane(self.renderedPaneVisible ? "source" : "rendered");
    else if (!self.renderedPaneVisible || self.sourcePaneVisible) {
      self.renderedPaneVisible = !self.renderedPaneVisible;
      writeLocalStorage("onyx:rendered-pane-visible", String(self.renderedPaneVisible));
    }
  }

  function toggleScrollSync(): void {
    self.scrollSync = !self.scrollSync;
    writeLocalStorage("onyx:scroll-sync", String(self.scrollSync));
  }

  function isEditorTarget(target: EventTarget | null): boolean {
    if (!self.editor) return false;
    if (target === null) return self.editor.hasFocus;
    return target instanceof Node && self.editor.contains(target);
  }

  function getEditorSelection(
    target: EventTarget | null = document.activeElement,
  ): EditorSelection | undefined {
    if (!self.editor || !isEditorTarget(target)) return;
    return { start: self.editor.selectionStart, end: self.editor.selectionEnd };
  }

  function replaceEditorSelection({ start, end }: EditorSelection, replacement: string): boolean {
    if (!self.editor || (start === end && !replacement)) return false;
    const current = self.editor.value;
    const caret = start + replacement.length;
    self.editor.setSelectionRange(start, end);
    self.editor.edit(`${current.slice(0, start)}${replacement}${current.slice(end)}`, {
      start: caret,
      end: caret,
    });
    self.editor.focus();
    return true;
  }

  function runEditorIndent(target: EventTarget | null, outdent: boolean): boolean {
    if (editorBlocked || !self.editor || !isEditorTarget(target)) return false;
    const edit = indentEditorLines(
      self.editor.value,
      self.editor.selectionStart,
      self.editor.selectionEnd,
      outdent ? -1 : 1,
    );
    self.editor.edit(edit.value, edit);
    return true;
  }

  function toggleCheckboxAtCaret(): boolean {
    if (editorBlocked || !self.editor) return false;
    const edit = toggleCheckboxes(
      self.editor.value,
      self.editor.selectionStart,
      self.editor.selectionEnd,
    );
    if (!edit) return false;
    self.editor.edit(edit.value, edit);
    return true;
  }

  /** Copies the selected text, returning the selection, or undefined when nothing was copied. */
  function copyEditorSelection(target: EventTarget | null): EditorSelection | undefined {
    const selection = getEditorSelection(target);
    if (!self.editor || !selection || selection.start === selection.end || !navigator.clipboard)
      return;
    const text = self.editor.value.slice(selection.start, selection.end);
    void navigator.clipboard.writeText(text).catch((error: unknown) => {
      transferController.showTransferError(error, "The clipboard could not be written.");
    });
    return selection;
  }

  function cutEditorSelection(target: EventTarget | null): boolean {
    const selection = copyEditorSelection(target);
    return selection !== undefined && replaceEditorSelection(selection, "");
  }

  function selectAllEditorContent(target: EventTarget | null): boolean {
    if (!self.editor || !isEditorTarget(target)) return false;
    self.editor.focus();
    self.editor.select();
    return true;
  }

  function handleEditorPaste(event: ClipboardEvent): void {
    const selection = getEditorSelection(event.currentTarget);
    if (!self.editor || !selection) return;
    const files = transferFiles(event.clipboardData);
    const text = event.clipboardData?.getData("text/plain");
    if (!files.length && text === undefined) return;
    event.preventDefault();
    if (files.length) void workspaceCommand(attachFiles)(files, selection);
    else if (text !== undefined) {
      const selected = self.editor.value.slice(selection.start, selection.end);
      replaceEditorSelection(selection, pasteUrlOverSelection(selected, text) ?? text);
    }
  }

  function handleEditorDragOver(event: DragEvent): void {
    if (!event.dataTransfer?.types.includes("Files") || !self.activeNoteId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }

  function handleEditorDrop(event: DragEvent): void {
    const files = transferFiles(event.dataTransfer);
    if (!files.length || !isEditorTarget(event.currentTarget)) return;
    event.preventDefault();
    const selection = dropSelection(event) ?? getEditorSelection(event.currentTarget);
    if (selection) void workspaceCommand(attachFiles)(files, selection);
  }

  function transferFiles(transfer: DataTransfer | null | undefined): File[] {
    if (!transfer) return [];
    if (transfer.files.length) return [...transfer.files];
    return [...transfer.items]
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
  }

  function dropSelection(event: DragEvent): EditorSelection | undefined {
    const position = self.editor?.positionAt(event.clientX, event.clientY);
    return position === undefined ? undefined : { start: position, end: position };
  }

  async function attachFiles(files: File[], selection?: EditorSelection): Promise<void> {
    if (
      !self.vault ||
      !self.activeNoteId ||
      files.length === 0 ||
      transferController.transferState === "working"
    )
      return;
    const currentVault = self.vault;
    const noteId = self.activeNoteId;
    const end = self.markdown.length;
    const target = selection ?? getEditorSelection() ?? { start: end, end };
    const urls: LocalAttachmentUrl[] = [];
    const sourcePath = self.activeNoteSourcePath;
    const folder = self.attachmentFolder;
    const version = draftVersion;
    let adopted = false;
    try {
      const snippets: string[] = [];
      for (const file of files) {
        const attachment = await currentVault.addAttachment({
          contents: file,
          folder,
          name: attachmentFileName(file),
          noteId,
        });
        urls.push({
          name: attachment.name,
          sourcePath: attachment.sourcePath,
          url: URL.createObjectURL(safeAttachmentBlob(file, attachment.type)),
        });
        snippets.push(
          attachmentMarkdown(
            attachment.name,
            attachment.sourcePath ?? attachment.name,
            sourcePath,
            attachment.type,
          ),
        );
      }
      if (
        self.disposed ||
        currentVault !== self.vault ||
        self.activeNoteId !== noteId ||
        version !== draftVersion
      ) {
        appendStorageNotice(
          "The attachments were saved, but their links were not inserted because the note changed.",
        );
        return;
      }
      self.localAttachmentUrls = [...self.localAttachmentUrls, ...urls];
      adopted = true;
      const before = self.markdown.slice(0, target.start);
      const separator = before && !before.endsWith("\n") && snippets.length > 1 ? "\n" : "";
      replaceEditorSelection(target, `${separator}${snippets.join("\n")}`);
      self.vaultAttachments = await currentVault.listAttachments();
      self.pendingBackupCount = await currentVault.countPendingBackupOperations();
      self.storageError = "";
    } catch (error) {
      self.storageError = errorMessage(error, "The file could not be attached.");
      if (currentVault === self.vault && !self.disposed)
        await refreshFileTree().catch(() => undefined);
    } finally {
      if (!adopted) for (const url of urls) URL.revokeObjectURL(url.url);
    }
  }

  function attachmentFileName(file: File): string {
    if (file.name && file.name !== "image.png") return file.name;
    const extension = file.type.split("/")[1]?.replace(/\+.*$/, "") || "png";
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
    return `${file.type.startsWith("image/") ? "image" : "file"}-${stamp}.${extension}`;
  }

  async function attachSelectedFiles(list: FileList | null): Promise<void> {
    const files = [...(list ?? [])];
    if (self.attachmentInput) self.attachmentInput.value = "";
    await attachFiles(files);
  }

  function attachmentPreferenceKey(name: string): string {
    return `onyx:${name}:${self.activeVaultId || "default"}`;
  }

  function readAttachmentPreferences(): void {
    creation.loadPreferences();
    self.attachmentFolder =
      normalizeAttachmentFolder(
        readLocalStorage(attachmentPreferenceKey("attachment-folder")) ?? "",
      ) ?? DEFAULT_ATTACHMENT_FOLDER;
    self.attachmentsHidden =
      readLocalStorage(attachmentPreferenceKey("attachments-hidden")) === "true";
  }

  function setAttachmentsHidden(hidden: boolean): void {
    self.attachmentsHidden = hidden;
    writeLocalStorage(attachmentPreferenceKey("attachments-hidden"), String(hidden));
  }

  async function renameAttachmentFolder(requested: string): Promise<boolean> {
    const next = normalizeAttachmentFolder(requested);
    if (!next)
      throw new Error(
        'Choose a folder name without . or .. segments or the characters < > : " | ? * # %.',
      );
    const previous = self.attachmentFolder;
    if (next === previous) return true;
    if (!self.vault || transferController.transferState === "working" || !(await settleDraft()))
      return false;
    if (self.folders.some((folder) => isPathWithin(folder.path, next)))
      throw new Error("Choose an unused attachment folder");
    await self.vault.moveFolder(previous, next, previous, true);
    self.attachmentFolder = next;
    writeLocalStorage(attachmentPreferenceKey("attachment-folder"), next);
    if (self.activeNoteId) await loadNote(self.activeNoteId);
    await refreshFileTree();
    self.storageError = "";
    return true;
  }

  async function previewAttachment(id: string): Promise<void> {
    const currentVault = self.vault;
    if (!currentVault) return;
    const request = ++imagePreviewRequest;
    const attachment = await currentVault.getAttachment(id);
    if (!attachment) return;
    if (self.disposed || currentVault !== self.vault || request !== imagePreviewRequest) return;
    if (!attachment.metadata.type.startsWith("image/")) {
      openAttachmentInNewTabData(attachment);
      return;
    }
    const previous = self.imagePreview;
    self.imagePreview = {
      id: attachment.metadata.id,
      name: attachment.metadata.name,
      url: URL.createObjectURL(safeAttachmentBlob(attachment.file, attachment.metadata.type)),
    };
    if (previous) URL.revokeObjectURL(previous.url);
  }

  async function openAttachmentInNewTab(id: string): Promise<void> {
    const attachment = await self.vault?.getAttachment(id);
    if (!attachment) return;
    openAttachmentInNewTabData(attachment);
  }

  function openAttachmentInNewTabData(attachment: {
    metadata: AttachmentMetadata;
    file: File;
  }): void {
    const url = URL.createObjectURL(safeAttachmentBlob(attachment.file, attachment.metadata.type));
    if (
      attachment.metadata.type.startsWith("image/") &&
      attachment.metadata.type !== "image/svg+xml"
    ) {
      window.open(url, "_blank", "noopener,noreferrer");
    } else {
      const link = document.createElement("a");
      link.href = url;
      link.download = attachment.metadata.name;
      link.rel = "noopener";
      link.click();
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  function safeAttachmentBlob(file: File, type: string): Blob {
    return type.startsWith("image/")
      ? new Blob([file], { type })
      : new Blob([file], { type: "application/octet-stream" });
  }

  function queueSearch(value: string): void {
    self.searchQuery = value;
    searchSequence += 1;
    self.searchState = { status: "pending", query: value };
    self.notePage = 0;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      searchTimer = undefined;
      void runSearch(value);
    }, 120);
  }

  // Without a query only the saved note's entry changes, so it is replaced rather than
  // re-reading every indexed note.
  async function refreshResultsAfterSave(saved: Note): Promise<void> {
    const searchInFlight = settledSearchSequence !== searchSequence;
    if (
      self.searchQuery.trim() ||
      !self.notesLoaded ||
      searchTimer !== undefined ||
      searchInFlight
    ) {
      await runSearch(self.searchQuery);
      return;
    }
    const { markdown: _contents, ...note } = saved;
    const others = self.results.filter((result) => result.note.id !== note.id);
    self.results = note.deletedAt
      ? others
      : [listedSearchResult(note), ...others].sort((left, right) =>
          left.note.updatedAt < right.note.updatedAt
            ? 1
            : left.note.updatedAt > right.note.updatedAt
              ? -1
              : 0,
        );
    self.notePage = 0;
    self.searchState = { status: "idle" };
  }

  // A blank search lists every note, so notes that were just read need no second read.
  function showAllNotes(notes: NoteMetadata[]): void {
    settledSearchSequence = ++searchSequence;
    self.results = notes.map(listedSearchResult);
    self.notePage = 0;
    self.notesLoaded = true;
    self.searchState = { status: "ready", query: self.searchQuery };
  }

  async function runSearch(query: string): Promise<void> {
    const opened = self.vault;
    if (!opened || self.disposed) return;
    const sequence = ++searchSequence;
    self.searchState = { status: "pending", query };
    try {
      const nextResults = await opened.search(query);
      if (
        self.disposed ||
        opened !== self.vault ||
        sequence !== searchSequence ||
        query !== self.searchQuery
      )
        return;
      self.results = nextResults;
      self.notePage = 0;
      self.notesLoaded = true;
      self.searchState = { status: "ready", query };
      settledSearchSequence = sequence;
    } catch (error) {
      if (
        self.disposed ||
        opened !== self.vault ||
        sequence !== searchSequence ||
        query !== self.searchQuery
      )
        return;
      self.results = [];
      self.searchState = {
        status: "failed",
        query,
        message: errorMessage(error, "Search is unavailable. Try another query."),
      };
      settledSearchSequence = sequence;
    }
  }

  function changeNotePage(page: number): void {
    self.notePage = Math.min(Math.max(page, 0), self.notePageCount - 1);
    self.noteList?.scrollTo({ top: 0 });
  }

  function insertSyntax(before: string, after = before, placeholder = "text"): void {
    const target = self.editor;
    if (!target || editorBlocked) return;
    const edit = toggleInlineSyntax(
      target.value,
      target.selectionStart,
      target.selectionEnd,
      before,
      after,
      placeholder,
    );
    target.edit(edit.value, edit);
    target.focus();
  }

  function prefixLine(prefix: string): void {
    const target = self.editor;
    if (!target || editorBlocked) return;
    const current = target.value;
    const relativeCursor = target.selectionStart;
    const start = current.lastIndexOf("\n", relativeCursor - 1) + 1;
    const nextCursor = relativeCursor + prefix.length;
    target.edit(`${current.slice(0, start)}${prefix}${current.slice(start)}`, {
      start: nextCursor,
      end: nextCursor,
    });
    target.focus();
  }

  function handleShortcut(event: KeyboardEvent): void {
    // Track Escape before the editor's own Escape binding can mark the event handled.
    if (event.key === "Escape") editorTabLeaves = isEditorTarget(event.target);
    else if (event.key !== "Tab" && !["Shift", "Control", "Alt", "Meta"].includes(event.key))
      editorTabLeaves = false;
    if (event.defaultPrevented) return;
    if (
      history.open ||
      creation.open ||
      confirmation.request ||
      self.settingsOpen ||
      githubController.restoreModalOpen ||
      self.imagePreview
    )
      return;
    if (
      self.workspaceOperation &&
      shortcutMatchesEvent(
        preferencesController.shortcuts.newNote,
        event,
        preferencesController.primaryModifier,
      )
    ) {
      event.preventDefault();
      return;
    }
    if (
      find.isOpen &&
      !event.altKey &&
      (event.key === "F3" ||
        (event.key.toLowerCase() === "g" &&
          (preferencesController.primaryModifier === "meta" ? event.metaKey : event.ctrlKey)))
    ) {
      event.preventDefault();
      if (event.shiftKey) find.previous();
      else find.next();
      return;
    }
    // Tab indents code and lists instead of leaving the editor.
    if (event.key === "Tab" && !event.isComposing && isEditorTarget(event.target)) {
      if (editorTabLeaves) editorTabLeaves = false;
      else if (runEditorIndent(event.target, event.shiftKey)) event.preventDefault();
      return;
    }
    const action = (Object.keys(preferencesController.shortcuts) as ShortcutAction[]).find(
      (candidate) =>
        shortcutMatchesEvent(
          preferencesController.shortcuts[candidate],
          event,
          preferencesController.primaryModifier,
        ),
    );

    // Paste carries files in its ClipboardEvent, which the keydown cannot see.
    // Let the browser fire the native paste so images land on the first press.
    if (action === "paste" && isEditorTarget(event.target)) return;

    if (action === "toggleCheckbox") {
      if (!isEditorTarget(event.target)) return;
      if (toggleCheckboxAtCaret()) event.preventDefault();
      return;
    }

    if (action && isEditorShortcutAction(action)) {
      if (editorBlocked && action !== "copySelection" && action !== "selectAll") return;
      if (!isEditorTarget(event.target)) return;
      if (runEditorShortcut(action, event.target)) event.preventDefault();
      return;
    }

    if (!action && isEditorTarget(event.target)) {
      const implicitAction = editorShortcutAlias(event);
      if (implicitAction && runEditorShortcut(implicitAction, event.target)) {
        event.preventDefault();
        return;
      }
    }

    if (!action) return;
    const shortcut = preferencesController.shortcuts[action];
    if (
      isTypingTarget(event.target) &&
      action !== "closePanel" &&
      !shortcut?.primary &&
      !shortcut?.alt
    )
      return;
    if (self.paletteOpen && action !== "commandPalette" && action !== "closePanel") {
      event.preventDefault();
      return;
    }
    event.preventDefault();

    if (action === "commandPalette") togglePalette();
    else if (action === "findInNote") {
      if (find.isOpen) find.close();
      else openFind();
    } else if (
      action === "saveNote" &&
      transferController.transferState !== "working" &&
      !self.workspaceOperation
    )
      void saveDraft();
    else if (action === "dailyNote") void workspaceCommand(creation.openDailyNote)();
    else if (action === "newNote" && transferController.transferState !== "working")
      void workspaceCommand(fileTreeController.createNote)();
    else if (action === "searchNotes" || action === "focusSearch") focusSearch();
    else if (action === "cycleTheme")
      preferencesController.setTheme(nextThemePreference(preferencesController.theme));
    else if (action === "toggleSidebar") toggleSidebar();
    else if (action === "openTrash" && transferController.transferState !== "working")
      fileTreeController.toggleTrash();
    else if (action === "bold") insertSyntax("**", "**", "bold text");
    else if (action === "italic") insertSyntax("_", "_", "italic text");
    else if (action === "togglePreview") toggleRenderedPane();
    else if (action === "openShortcuts") void openSettings("shortcuts").catch(() => undefined);
    else if (action === "closePanel") {
      if (self.imagePreview) closeImagePreview();
      else if (githubController.restoreModalOpen && githubController.restoreState !== "restoring")
        githubController.restoreModalOpen = false;
      else if (self.settingsOpen) closeSettings();
      else if (self.paletteOpen) closePalette();
      else if (find.isOpen) find.close();
      else if (self.sidebarOpen) self.sidebarOpen = false;
      else if (self.searchQuery) resetPaletteSearch();
    }
  }

  function isEditorShortcutAction(action: ShortcutAction): boolean {
    return ["cutSelection", "copySelection", "undo", "redo", "selectAll"].includes(action);
  }

  function editorShortcutAlias(event: KeyboardEvent): ShortcutAction | undefined {
    const primaryPressed =
      preferencesController.primaryModifier === "meta" ? event.metaKey : event.ctrlKey;
    if (!primaryPressed || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "x" && !event.shiftKey) return "cutSelection";
    if (key === "c" && !event.shiftKey) return "copySelection";
    if (key === "a" && !event.shiftKey) return "selectAll";
    if (key === "z") return event.shiftKey ? "redo" : "undo";
    if (key === "y" && !event.shiftKey) return "redo";
  }

  function runEditorShortcut(action: ShortcutAction, target: EventTarget | null): boolean {
    if (action === "cutSelection") return cutEditorSelection(target);
    if (action === "copySelection") return copyEditorSelection(target) !== undefined;
    if (action === "undo") return self.editor?.undo() || isEditorTarget(target);
    if (action === "redo") return self.editor?.redo() || isEditorTarget(target);
    if (action === "selectAll") return selectAllEditorContent(target);
    return false;
  }

  function isTypingTarget(target: EventTarget | null): boolean {
    return (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable)
    );
  }

  function focusSearch(): void {
    if (self.paletteOpen) {
      requestAnimationFrame(() => {
        self.searchInput?.focus();
        self.searchInput?.select();
      });
      return;
    }
    openPalette();
  }

  function toggleSidebar(): void {
    if (self.singlePaneMode) self.sidebarOpen = !self.sidebarOpen;
    else self.sidebarCollapsed = !self.sidebarCollapsed;
  }

  function setSidebarSide(side: SidebarSide): void {
    self.sidebarSide = side;
    writeLocalStorage("onyx:sidebar-side", side);
  }

  function setSidebarWidth(value: number): void {
    self.sidebarWidth = clampSidebarWidth(value);
  }

  function saveSidebarWidth(): void {
    writeLocalStorage("onyx:sidebar-width", String(self.sidebarWidth));
  }

  function togglePalette(): void {
    if (self.paletteOpen) closePalette();
    else openPalette();
  }

  function openFind(): void {
    if (self.paletteOpen) closePalette();
    fileTreeController.trashOpen = false;
    find.open();
  }

  function openPalette(): void {
    if (find.isOpen) find.close();
    fileTreeController.trashOpen = false;
    if (self.paletteOpen) {
      focusSearch();
      return;
    }
    if (!self.paletteOpen && document.activeElement instanceof HTMLElement) {
      paletteOpener = document.activeElement;
      paletteOpener.blur();
    }
    paletteSidebarState = { collapsed: self.sidebarCollapsed, open: self.sidebarOpen };
    self.sidebarCollapsed = false;
    if (self.singlePaneMode) self.sidebarOpen = true;
    self.paletteOpen = true;
    void refreshPaletteNotes();
  }

  async function refreshPaletteNotes(): Promise<void> {
    const openedVault = self.vault;
    const notes = openedVault ? await openedVault.listNotes() : [];
    // Replacing the list looks up backlinks again, so an unchanged one is kept.
    const unchanged =
      notes.length === paletteNotes.length &&
      notes.every(({ id, revision, updatedAt }, index) => {
        const current = paletteNotes[index]!;
        return (
          id === current.id && revision === current.revision && updatedAt === current.updatedAt
        );
      });
    if (openedVault === self.vault && !unchanged) paletteNotes = notes;
  }

  function closePalette(): void {
    self.paletteOpen = false;
    const previous = paletteSidebarState;
    paletteSidebarState = undefined;
    if (previous) {
      self.sidebarCollapsed = previous.collapsed;
      self.sidebarOpen = previous.open;
    }
    resetPaletteSearch();
    const opener = paletteOpener;
    paletteOpener = undefined;
    if (opener?.isConnected) {
      restoreModalFocus(opener);
      return;
    }
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('[aria-label="Open the command palette"]')?.focus();
    });
  }

  function resetPaletteSearch(): void {
    resetSearch();
    self.searchQuery = "";
    self.searchState = { status: "idle" };
    self.notePage = 0;
    void runSearch("");
  }

  function moveNoteFocus(event: KeyboardEvent): void {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const files = [...(self.noteList?.querySelectorAll<HTMLButtonElement>(".file") ?? [])];
    const current = files.indexOf(document.activeElement as HTMLButtonElement);
    if (files.length === 0) return;
    event.preventDefault();
    const next = event.key === "ArrowDown" ? current + 1 : current - 1;
    files[(next + files.length) % files.length]?.focus();
  }

  return extend(host, {
    creation,
    history,
    github: githubController,
    preferences: preferencesController,
    fileTree: fileTreeController,
    navigateOutline,
    linkUnlinkedMention: workspaceCommand(linkUnlinkedMention),
    saveConflictCopy: workspaceCommand(saveConflictCopy),
    get editorBlocked() {
      return editorBlocked;
    },
    get visibleResults() {
      return visibleResults;
    },
    get findCanEdit() {
      return findCanEdit;
    },
    get paletteItems() {
      return paletteItems;
    },
    selectVault: workspaceCommand(selectVault, "navigation"),
    createVault: workspaceCommand(createVault),
    renameVault: workspaceCommand(renameVault, "mutation", true),
    createNote: workspaceCommand(fileTreeController.createNote),
    queueSearch,
    openPalette,
    closeSettings,
    moveNoteFocus,
    selectNote: workspaceCommand(selectNote, "navigation"),
    openNoteLink: workspaceCommand(openNoteLink, "navigation"),
    openWikiLink: workspaceCommand(openWikiLink, "navigation"),
    openTag,
    openBacklink: workspaceCommand((id: string) => navigateToNote(id), "navigation"),
    createFile: workspaceCommand(fileTreeController.createNote, "mutation", true),
    createFolder: workspaceCommand(fileTreeController.createFolder, "mutation", true),
    renameFile: workspaceCommand(fileTreeController.renameFile, "mutation", true),
    renameFolder: workspaceCommand(fileTreeController.renameFolder, "mutation", true),
    setFolderIcon: workspaceCommand(fileTreeController.setFolderIcon),
    setFolderPinned: workspaceCommand(fileTreeController.setFolderPinned),
    setNotePinned: workspaceCommand(fileTreeController.setNotePinned),
    moveFile: workspaceCommand(fileTreeController.moveFile),
    moveFolder: workspaceCommand(fileTreeController.moveFolder),
    deleteFile: workspaceCommand(fileTreeController.deleteFile),
    deleteFolder: workspaceCommand(fileTreeController.deleteFolder),
    deleteAttachment: workspaceCommand(fileTreeController.deleteAttachment),
    restoreFile: workspaceCommand(fileTreeController.restoreFile),
    purgeFile: workspaceCommand(fileTreeController.purgeFile),
    emptyTrash: workspaceCommand(fileTreeController.emptyTrash),
    changeNotePage,
    openVault: workspaceCommand(openVault),
    dismissStorageNotice,
    toggleSidebar,
    setSidebarSide,
    setSidebarWidth,
    saveSidebarWidth,
    startSidebarDrag: (event: PointerEvent) => {
      sidebarDragCleanup?.();
      sidebarDragCleanup = startSidebarDrag(event, {
        side: () => self.sidebarSide,
        setDropSide: (side) => (self.sidebarDropSide = side),
        dock: setSidebarSide,
      });
    },
    setSplitRatio,
    saveSplitRatio,
    setContentWidth,
    toggleSourcePane,
    toggleRenderedPane,
    placePane,
    exportNoteAs: workspaceCommand(transferController.exportNoteAs),
    toggleScrollSync,
    updateMarkdown,
    handleEditorPaste,
    handleEditorDragOver,
    handleEditorDrop,
    attachSelectedFiles: workspaceCommand(attachSelectedFiles),
    setAttachmentsHidden,
    renameAttachmentFolder: async (name: string) => {
      let result = false;
      await workspaceCommand(async () => {
        result = await renameAttachmentFolder(name);
      })();
      return result;
    },
    previewAttachment,
    openAttachmentInNewTab,
    selectBackupRepository: workspaceCommand(githubController.selectBackupRepository),
    forgetBackupRepository: workspaceCommand(githubController.forgetBackupRepository),
    beginBackup: workspaceCommand(githubController.beginBackup),
    openRestore: workspaceCommand(githubController.openRestore),
    importFolder: workspaceCommand(transferController.importFolder),
    importZip: workspaceCommand(transferController.importZip),
    exportFolder: workspaceCommand(transferController.exportFolder),
    exportZip: workspaceCommand(transferController.exportZip),
    clearVault: workspaceCommand(clearVault, "mutation", true),
    restoreSelectedCommit: workspaceCommand(githubController.restoreSelectedCommit),
    formatCommitDate,
  });
}

export type PageController = ReturnType<typeof createPageController>;

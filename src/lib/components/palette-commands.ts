import {
  ArrowDownUp,
  ArrowLeftRight,
  Bold,
  Braces,
  CalendarDays,
  CloudDownload,
  CloudUpload,
  Code2,
  Columns2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileArchive,
  FilePlus2,
  FileText,
  FolderInput,
  FolderOutput,
  FolderPen,
  HardDrive,
  Heading2,
  Highlighter,
  History,
  ImagePlus,
  Italic,
  Keyboard,
  LayoutTemplate,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Lock,
  MessageSquareWarning,
  Minus,
  Monitor,
  Moon,
  PanelLeft,
  PanelLeftClose,
  PanelRight,
  PanelRightClose,
  Pilcrow,
  Printer,
  Quote,
  Rows2,
  Save,
  Search,
  Settings,
  Sigma,
  Strikethrough,
  Sun,
  Trash2,
  Type,
  type LucideIcon,
} from "@lucide/svelte";
import { noteFormats, type NoteFormat } from "./note-formats.ts";
import type { SettingsSection } from "./settings-types.ts";
import type { NoteMetadata } from "#lib/storage/types.ts";
import type { PageController } from "../../routes/page-controller.svelte.ts";

interface Details {
  hint?: string;
  aliases?: string[];
  shortcut?: string;
  disabled?: boolean;
}

export interface PaletteItem extends Details {
  id: string;
  group: string;
  label: string;
  icon: LucideIcon;
  keywords: string;
  run: () => void;
}

/** What each format is called, its search words, and its export command. */
const formatCommands: Record<NoteFormat, [string, string, string, string, LucideIcon]> = {
  markdown: [
    "Markdown",
    "markdown md source",
    "download-markdown",
    "Download this note as Markdown",
    FileText,
  ],
  html: ["HTML", "html web page source", "download-html", "Download this note as HTML", Code2],
  "html-images": [
    "HTML with local images",
    "html web page include local images offline",
    "download-html-images",
    "Download this note as HTML · Include local images",
    Code2,
  ],
  text: ["plain text", "plain text txt", "download-text", "Download this note as plain text", Type],
  "rich-text": [
    "rich text",
    "rtf rich text formatted word document email paste",
    "download-rtf",
    "Download this note as rich text",
    Pilcrow,
  ],
  pdf: ["PDF", "pdf paper print", "save-pdf", "Save this note as a PDF", Printer],
};

const noteDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function noteItems(page: PageController): PaletteItem[] {
  const item = (
    group: string,
    id: string,
    note: NoteMetadata,
    keywords: string,
    hint = note.id === page.activeNoteId
      ? "Open note"
      : note.updatedAt && `Edited ${noteDate.format(new Date(note.updatedAt))}`,
  ): PaletteItem => ({
    id: `${id}-${note.id}`,
    group,
    label: note.title || "Untitled",
    hint,
    icon: FileText,
    keywords,
    run: () => void page.selectNote(note.id),
  });
  if (page.searchQuery.trim()) {
    if (page.searchPending) return [];
    return page.results.map(({ note, excerpt }) =>
      item(
        "Notes",
        "search-note",
        note,
        `${page.searchQuery} note open jump ${note.sourcePath ?? ""} ${excerpt}`,
        excerpt || "Title match",
      ),
    );
  }
  const recent = page.recentNoteIds.flatMap(
    (id) => page.allNotes.find((note) => note.id === id) ?? [],
  );
  return [
    ...recent.map((note) => item("Recent", "recent-note", note, "recent note open jump")),
    ...page.allNotes.map((note) => item("Notes", "note", note, "note open jump")),
  ];
}

/** Every command and note the palette offers, in the order it lists them. */
export function paletteItems(page: PageController): PaletteItem[] {
  const { fileTree, github, preferences, transfer } = page;
  const shortcut = preferences.shortcutLabel;
  const working = transfer.transferState === "working";
  const offline = !page.isOnline || github.githubState !== "connected";
  const single = page.singlePaneMode;
  const trashed = page.trashedNotes.length;
  const trashHint = trashed ? `${trashed}` : undefined;

  const commands =
    (group: string) =>
    (
      id: string,
      label: string,
      icon: LucideIcon,
      keywords: string,
      run: () => unknown,
      details: Details = {},
    ): PaletteItem => ({ id, group, label, icon, keywords, run, ...details });
  const action = commands("Actions");
  const format = commands("Formatting");
  const view = commands("View");
  const theme = commands("Themes");
  const backup = commands("Backup & sync");
  const transferring = commands("Transfer");
  const setting = commands("Settings");
  const insert = (before: string, after: string, text: string) => () =>
    page.insertSyntax(before, after, text);
  const prefix = (text: string) => () => page.prefixLine(text);
  const open = (section: SettingsSection) => () => page.openSettings(section);
  const none = { disabled: !page.hasContent };

  return [
    ...noteItems(page),
    action("new-note", "New note", FilePlus2, "create add page", () => page.createNote(), {
      shortcut: shortcut("newNote"),
      aliases: ["create note", "quick note"],
      disabled: working,
    }),
    action(
      "note-from-template",
      "New note from template",
      LayoutTemplate,
      "template create variables",
      () => page.showTemplates(),
    ),
    action(
      "daily-note",
      "Open today's daily note",
      CalendarDays,
      "today journal diary",
      () => page.openDailyNote(),
      { shortcut: shortcut("dailyNote") },
    ),
    action(
      "note-history",
      "Show note history",
      History,
      "versions snapshots restore",
      () => page.history.show(),
      { disabled: !page.activeNoteId },
    ),
    action("save", "Save note", Save, "write store", () => page.saveDraft(), {
      shortcut: shortcut("saveNote"),
      disabled: page.draft.status === "saving" || working,
    }),
    view(
      "open-trash",
      fileTree.trashOpen ? "Close trash" : "Open trash",
      Trash2,
      "trash deleted restore bin",
      fileTree.toggleTrash,
      { shortcut: shortcut("openTrash"), hint: trashHint, disabled: working },
    ),
    action(
      "empty-trash",
      "Empty trash",
      Trash2,
      "trash deleted restore purge permanent delete",
      () => page.emptyTrash(),
      { hint: trashHint, disabled: working || !trashed },
    ),
    action(
      "attach-file",
      "Add image or file",
      ImagePlus,
      "attach attachment photo picture image upload insert file",
      () => page.attachmentInput?.click(),
      { aliases: ["insert image", "add photo"], disabled: working || !page.activeNoteId },
    ),
    view(
      "toggle-attachments-folder",
      page.attachmentsHidden ? "Show attachments folder" : "Hide attachments folder",
      page.attachmentsHidden ? Eye : EyeOff,
      "attachments images files folder sidebar hide show toggle",
      () => page.setAttachmentsHidden(!page.attachmentsHidden),
      { hint: page.attachmentFolder },
    ),
    action(
      "rename-attachments-folder",
      "Rename attachments folder",
      FolderPen,
      "attachments images files folder rename move settings",
      open("editor"),
      { hint: page.attachmentFolder },
    ),
    action(
      "find-in-note",
      "Find in note",
      Search,
      "find replace current note text",
      page.openFind,
      { shortcut: shortcut("findInNote") },
    ),
    format("bold", "Bold", Bold, "strong emphasis format", insert("**", "**", "bold text"), {
      shortcut: shortcut("bold"),
    }),
    format("italic", "Italic", Italic, "emphasis slant format", insert("_", "_", "italic text"), {
      shortcut: shortcut("italic"),
    }),
    format(
      "strikethrough",
      "Strikethrough",
      Strikethrough,
      "strike delete format",
      insert("~~", "~~", "struck text"),
    ),
    format(
      "highlight",
      "Highlight",
      Highlighter,
      "mark emphasize format",
      insert("==", "==", "highlighted text"),
    ),
    format("heading", "Heading", Heading2, "title header format", prefix("## ")),
    format("bulleted-list", "Bulleted list", List, "unordered list format", prefix("- ")),
    format("numbered-list", "Numbered list", ListOrdered, "ordered list format", prefix("1. ")),
    format(
      "task-list",
      "Task list",
      ListChecks,
      "checklist todo checkbox format",
      prefix("- [ ] "),
    ),
    format(
      "toggle-checkbox",
      "Toggle checkbox",
      ListChecks,
      "checklist todo checkbox check uncheck toggle",
      page.toggleCheckboxAtCaret,
      { shortcut: shortcut("toggleCheckbox") },
    ),
    format("quote", "Quote", Quote, "blockquote format", prefix("> ")),
    format(
      "callout",
      "Callout",
      MessageSquareWarning,
      "note admonition alert format",
      prefix("> [!NOTE]\n> "),
    ),
    format("inline-code", "Inline code", Code2, "code format", insert("`", "`", "code")),
    format(
      "code-block",
      "Code block",
      Braces,
      "fenced code format",
      insert("```\n", "\n```", "code block"),
    ),
    format("link", "Link", Link, "url hyperlink format", insert("[", "](https://)", "link text")),
    format("divider", "Divider", Minus, "horizontal rule separator format", prefix("---\n")),
    format(
      "math",
      "Math",
      Sigma,
      "equation latex formula format",
      insert("$$\n", "\n$$", "equation"),
    ),
    view(
      "toggle-source-pane",
      page.sourcePaneVisible ? "Hide source pane" : "Show source pane",
      PanelLeftClose,
      "write markdown source left pane",
      page.toggleSourcePane,
      { disabled: !single && page.sourcePaneVisible && !page.renderedPaneVisible },
    ),
    view(
      "toggle-rendered-pane",
      page.renderedPaneVisible ? "Hide rendered pane" : "Show rendered pane",
      PanelRightClose,
      "rendered preview right pane",
      page.toggleRenderedPane,
      {
        shortcut: shortcut("togglePreview"),
        disabled: !single && page.renderedPaneVisible && !page.sourcePaneVisible,
      },
    ),
    view(
      "swap-panes",
      "Swap the pane positions",
      ArrowLeftRight,
      "move switch sides order panes",
      page.swapPanes,
      { disabled: single },
    ),
    view(
      "toggle-pane-layout",
      page.paneLayout === "rows" ? "Place the panes side by side" : "Stack the panes",
      page.paneLayout === "rows" ? Columns2 : Rows2,
      "split horizontal vertical stack columns rows layout",
      page.togglePaneLayout,
      { disabled: single },
    ),
    view(
      "toggle-scroll-sync",
      page.scrollSync ? "Turn off synced scrolling" : "Turn on synced scrolling",
      ArrowDownUp,
      "auto scroll sync link panes follow source rendered",
      page.toggleScrollSync,
      { disabled: single },
    ),
    view(
      "toggle-sidebar",
      page.sidebarCollapsed ? "Show the notes sidebar" : "Hide the notes sidebar",
      PanelLeft,
      "panel files list",
      page.toggleSidebar,
      { shortcut: shortcut("toggleSidebar") },
    ),
    view(
      "sidebar-left",
      "Sidebar position: Left",
      PanelLeft,
      "panel side position dock move",
      () => page.setSidebarSide("left"),
      { disabled: page.sidebarSide === "left" },
    ),
    view(
      "sidebar-right",
      "Sidebar position: Right",
      PanelRight,
      "panel side position dock move",
      () => page.setSidebarSide("right"),
      { disabled: page.sidebarSide === "right" },
    ),
    ...(
      [
        ["light", Sun, "bright day colour color theme"],
        ["dark", Moon, "night colour color theme"],
        ["system", Monitor, "automatic os operating system colour color theme"],
      ] as const
    ).map(([mode, icon, keywords]) =>
      theme(`theme-${mode}`, `Use ${mode} mode`, icon, keywords, () => preferences.setTheme(mode), {
        disabled: preferences.theme === mode,
      }),
    ),
    backup(
      "backup",
      "Back up for cross-device sync",
      CloudUpload,
      "commit push sync",
      () => page.beginBackup(),
      { disabled: offline },
    ),
    backup(
      "restore",
      "Restore from a GitHub commit",
      CloudDownload,
      "download history rollback",
      () => page.openRestore(),
      { disabled: offline },
    ),
    transferring("import-folder", "Import a Markdown folder", FolderInput, "open files load", () =>
      transfer.folderInput?.click(),
    ),
    transferring("import-zip", "Import a ZIP archive", FileArchive, "open files load", () =>
      transfer.zipInput?.click(),
    ),
    transferring("export-folder", "Export to a folder", FolderOutput, "save files write", () =>
      page.exportFolder(),
    ),
    ...noteFormats.flatMap(({ id, copyable }) => {
      const [name, keywords, exportId, label, icon] = formatCommands[id];
      const exporting = transferring(
        exportId,
        label,
        icon,
        `export ${keywords} save`,
        () => page.exportNoteAs(page.activeNoteId, id),
        none,
      );
      if (!copyable) return [exporting];
      return [
        transferring(
          `copy-${id}`,
          `Copy this note as ${name}`,
          Copy,
          `clipboard ${keywords}`,
          () => transfer.copyNoteAs(page.activeNoteId, id),
          none,
        ),
        exporting,
      ];
    }),
    transferring("export-zip", "Export a ZIP archive", Download, "save download backup", () =>
      page.exportZip(),
    ),
    setting(
      "settings",
      "Editor settings",
      Settings,
      "preferences options writing fonts typeface editor",
      open("editor"),
      { aliases: ["preferences", "configuration"] },
    ),
    setting(
      "reset-fonts",
      "Restore default fonts",
      Type,
      "editor typography reset appearance",
      preferences.resetFonts,
      { disabled: preferences.fontsAreDefault },
    ),
    setting(
      "settings-themes",
      "Theme settings",
      Sun,
      "appearance color mode light dark system",
      open("themes"),
      { aliases: ["appearance", "color scheme"] },
    ),
    setting("shortcuts", "Keyboard shortcuts", Keyboard, "help keys reference", open("shortcuts"), {
      shortcut: shortcut("openShortcuts"),
    }),
    setting(
      "reset-shortcuts",
      "Restore default keyboard shortcuts",
      Keyboard,
      "keys reset defaults customize",
      preferences.resetShortcuts,
      { disabled: preferences.shortcutsAreDefault },
    ),
    setting(
      "settings-github",
      "GitHub backup & sync settings",
      CloudUpload,
      "account sign in backup cross device repository branch directory remote status history commit pending changes",
      open("github"),
    ),
    setting(
      "storage",
      "Storage choices",
      HardDrive,
      "space quota usage persistent folder opfs",
      open("storage"),
    ),
    setting(
      "request-persistent-storage",
      "Request persistent storage",
      HardDrive,
      "storage browser keep notes safe durable",
      () => page.ensurePersistentStorage(),
    ),
    setting(
      "settings-transfer",
      "Import & export settings",
      ArrowLeftRight,
      "markdown zip folder transfer files",
      open("transfer"),
    ),
    setting(
      "settings-vault",
      "Vault settings",
      Lock,
      "delete clear notes vault data",
      open("vault"),
    ),
  ];
}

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
import type {
  GithubState,
  PaneLayout,
  SaveState,
  TransferState,
} from "#lib/components/app-types.ts";
import {
  noteFormats,
  type NoteFormat,
  type CopyableNoteFormat,
} from "#lib/components/note-formats.ts";
import type { SettingsSection } from "#lib/components/settings-types.ts";
import type { ShortcutAction } from "#lib/keyboard-shortcuts.ts";
import type { ThemePreference } from "#lib/theme.ts";

export interface PaletteCommand {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  aliases?: string[];
  shortcut?: string;
  icon: LucideIcon;
  disabled?: boolean;
  run: () => void;
}

export interface PaletteState {
  activeNoteId: string;
  attachmentFolder: string;
  attachmentsHidden: boolean;
  effectivePaneLayout: PaneLayout;
  fontsAreDefault: boolean;
  githubState: GithubState;
  hasContent: boolean;
  isOnline: boolean;
  renderedPaneVisible: boolean;
  saveState: SaveState;
  scrollSync: boolean;
  shortcutsAreDefault: boolean;
  sidebarCollapsed: boolean;
  sidebarSide: "left" | "right";
  singlePaneMode: boolean;
  sourcePaneVisible: boolean;
  theme: ThemePreference;
  transferState: TransferState;
  trashOpen: boolean;
  trashedCount: number;
}

export interface PaletteActions {
  shortcutLabel: (action: ShortcutAction) => string | undefined;
  createNote: () => Promise<void>;
  createNoteFromTemplate: () => void;
  openDailyNote: () => void;
  showNoteHistory: () => void;
  saveDraft: () => Promise<boolean>;
  toggleTrash: () => void;
  emptyTrash: () => Promise<void>;
  attachFile: () => void;
  setAttachmentsHidden: (hidden: boolean) => void;
  openSettings: (section: SettingsSection) => Promise<void>;
  openFind: () => void;
  insertSyntax: (before: string, after?: string, placeholder?: string) => void;
  prefixLine: (prefix: string) => void;
  toggleCheckboxAtCaret: () => boolean;
  toggleSourcePane: () => void;
  toggleRenderedPane: () => void;
  swapPanes: () => void;
  togglePaneLayout: () => void;
  toggleScrollSync: () => void;
  toggleSidebar: () => void;
  setSidebarSide: (side: "left" | "right") => void;
  setTheme: (preference: ThemePreference) => void;
  beginBackup: () => Promise<void>;
  openRestore: () => Promise<void>;
  importFolder: () => void;
  importZip: () => void;
  exportFolder: () => Promise<void>;
  exportZip: () => Promise<void>;
  resetFonts: () => void;
  resetShortcuts: () => void;
  ensurePersistentStorage: () => Promise<void>;
  copyNoteAs: (id: string, format: CopyableNoteFormat) => Promise<void>;
  exportNoteAs: (id: string, format: NoteFormat) => Promise<void>;
}

const noteFormatMeta: Record<
  NoteFormat,
  { name: string; keywords: string; exportLabel: string; exportId: string; icon: LucideIcon }
> = {
  markdown: {
    name: "Markdown",
    keywords: "markdown md source",
    exportLabel: "Download this note as Markdown",
    exportId: "download-markdown",
    icon: FileText,
  },
  html: {
    name: "HTML",
    keywords: "html web page source",
    exportLabel: "Download this note as HTML",
    exportId: "download-html",
    icon: Code2,
  },
  "html-images": {
    name: "HTML with local images",
    keywords: "html web page include local images offline",
    exportLabel: "Download this note as HTML · Include local images",
    exportId: "download-html-images",
    icon: Code2,
  },
  text: {
    name: "plain text",
    keywords: "plain text txt",
    exportLabel: "Download this note as plain text",
    exportId: "download-text",
    icon: Type,
  },
  "rich-text": {
    name: "rich text",
    keywords: "rtf rich text formatted word document email paste",
    exportLabel: "Download this note as rich text",
    exportId: "download-rtf",
    icon: Pilcrow,
  },
  pdf: {
    name: "PDF",
    keywords: "pdf paper print",
    exportLabel: "Save this note as a PDF",
    exportId: "save-pdf",
    icon: Printer,
  },
};

const themeCommands: Array<{
  id: string;
  preference: ThemePreference;
  label: string;
  icon: LucideIcon;
  keywords: string;
}> = [
  {
    id: "theme-light",
    preference: "light",
    label: "Use light mode",
    icon: Sun,
    keywords: "bright day colour color theme",
  },
  {
    id: "theme-dark",
    preference: "dark",
    label: "Use dark mode",
    icon: Moon,
    keywords: "night colour color theme",
  },
  {
    id: "theme-system",
    preference: "system",
    label: "Use system mode",
    icon: Monitor,
    keywords: "automatic os operating system colour color theme",
  },
];

function noteTransferCommands(state: PaletteState, actions: PaletteActions): PaletteCommand[] {
  return noteFormats.flatMap((format) => {
    const meta = noteFormatMeta[format.id];
    const items: PaletteCommand[] = [];
    if (format.copyable) {
      const copyFormat = format.id;
      items.push({
        id: `copy-${copyFormat}`,
        group: "Transfer",
        label: `Copy this note as ${meta.name}`,
        icon: Copy,
        keywords: `clipboard ${meta.keywords}`,
        disabled: !state.hasContent,
        run: () => void actions.copyNoteAs(state.activeNoteId, copyFormat),
      });
    }
    items.push({
      id: meta.exportId,
      group: "Transfer",
      label: meta.exportLabel,
      icon: meta.icon,
      keywords: `export ${meta.keywords} save`,
      disabled: !state.hasContent,
      run: () => void actions.exportNoteAs(state.activeNoteId, format.id),
    });
    return items;
  });
}

function formattingCommands(actions: PaletteActions): PaletteCommand[] {
  const inline = (
    id: string,
    label: string,
    icon: LucideIcon,
    keywords: string,
    before: string,
    after: string,
    placeholder: string,
    shortcut?: ShortcutAction,
  ): PaletteCommand => ({
    id,
    group: "Formatting",
    label,
    ...(shortcut ? { shortcut: actions.shortcutLabel(shortcut) } : {}),
    icon,
    keywords,
    run: () => actions.insertSyntax(before, after, placeholder),
  });
  const prefix = (
    id: string,
    label: string,
    icon: LucideIcon,
    keywords: string,
    value: string,
  ): PaletteCommand => ({
    id,
    group: "Formatting",
    label,
    icon,
    keywords,
    run: () => actions.prefixLine(value),
  });
  return [
    inline("bold", "Bold", Bold, "strong emphasis format", "**", "**", "bold text", "bold"),
    inline("italic", "Italic", Italic, "emphasis slant format", "_", "_", "italic text", "italic"),
    inline(
      "strikethrough",
      "Strikethrough",
      Strikethrough,
      "strike delete format",
      "~~",
      "~~",
      "struck text",
    ),
    inline(
      "highlight",
      "Highlight",
      Highlighter,
      "mark emphasize format",
      "==",
      "==",
      "highlighted text",
    ),
    prefix("heading", "Heading", Heading2, "title header format", "## "),
    prefix("bulleted-list", "Bulleted list", List, "unordered list format", "- "),
    prefix("numbered-list", "Numbered list", ListOrdered, "ordered list format", "1. "),
    prefix("task-list", "Task list", ListChecks, "checklist todo checkbox format", "- [ ] "),
    {
      id: "toggle-checkbox",
      group: "Formatting",
      label: "Toggle checkbox",
      shortcut: actions.shortcutLabel("toggleCheckbox"),
      icon: ListChecks,
      keywords: "checklist todo checkbox check uncheck toggle",
      run: () => actions.toggleCheckboxAtCaret(),
    },
    prefix("quote", "Quote", Quote, "blockquote format", "> "),
    prefix(
      "callout",
      "Callout",
      MessageSquareWarning,
      "note admonition alert format",
      "> [!NOTE]\n> ",
    ),
    inline("inline-code", "Inline code", Code2, "code format", "`", "`", "code"),
    inline(
      "code-block",
      "Code block",
      Braces,
      "fenced code format",
      "```\n",
      "\n```",
      "code block",
    ),
    inline("link", "Link", Link, "url hyperlink format", "[", "](https://)", "link text"),
    prefix("divider", "Divider", Minus, "horizontal rule separator format", "---\n"),
    inline("math", "Math", Sigma, "equation latex formula format", "$$\n", "\n$$", "equation"),
  ];
}

export function paletteCommands(state: PaletteState, actions: PaletteActions): PaletteCommand[] {
  const settingsCommand = (
    id: string,
    section: SettingsSection,
    label: string,
    icon: LucideIcon,
    keywords: string,
    extra?: { aliases?: string[]; shortcut?: ShortcutAction },
  ): PaletteCommand => ({
    id,
    group: "Settings",
    label,
    ...(extra?.shortcut ? { shortcut: actions.shortcutLabel(extra.shortcut) } : {}),
    icon,
    keywords,
    ...(extra?.aliases ? { aliases: extra.aliases } : {}),
    run: () => actions.openSettings(section),
  });

  return [
    {
      id: "new-note",
      group: "Actions",
      label: "New note",
      shortcut: actions.shortcutLabel("newNote"),
      icon: FilePlus2,
      keywords: "create add page",
      aliases: ["create note", "quick note"],
      disabled: state.transferState === "working",
      run: () => void actions.createNote(),
    },
    {
      id: "note-from-template",
      group: "Actions",
      label: "New note from template",
      icon: LayoutTemplate,
      keywords: "template create variables",
      run: () => actions.createNoteFromTemplate(),
    },
    {
      id: "daily-note",
      group: "Actions",
      label: "Open today's daily note",
      icon: CalendarDays,
      shortcut: actions.shortcutLabel("dailyNote"),
      keywords: "today journal diary",
      run: () => actions.openDailyNote(),
    },
    {
      id: "note-history",
      group: "Actions",
      label: "Show note history",
      keywords: "versions snapshots restore",
      icon: History,
      disabled: !state.activeNoteId,
      run: () => actions.showNoteHistory(),
    },
    {
      id: "save",
      group: "Actions",
      label: "Save note",
      shortcut: actions.shortcutLabel("saveNote"),
      icon: Save,
      keywords: "write store",
      disabled: state.saveState === "saving" || state.transferState === "working",
      run: () => void actions.saveDraft(),
    },
    {
      id: "open-trash",
      group: "View",
      label: state.trashOpen ? "Close trash" : "Open trash",
      shortcut: actions.shortcutLabel("openTrash"),
      hint: state.trashedCount ? `${state.trashedCount}` : undefined,
      icon: Trash2,
      keywords: "trash deleted restore bin",
      disabled: state.transferState === "working",
      run: () => actions.toggleTrash(),
    },
    {
      id: "empty-trash",
      group: "Actions",
      label: "Empty trash",
      hint: state.trashedCount ? `${state.trashedCount}` : undefined,
      icon: Trash2,
      keywords: "trash deleted restore purge permanent delete",
      disabled: state.transferState === "working" || state.trashedCount === 0,
      run: () => void actions.emptyTrash(),
    },
    {
      id: "attach-file",
      group: "Actions",
      label: "Add image or file",
      icon: ImagePlus,
      keywords: "attach attachment photo picture image upload insert file",
      aliases: ["insert image", "add photo"],
      disabled: state.transferState === "working" || !state.activeNoteId,
      run: () => actions.attachFile(),
    },
    {
      id: "toggle-attachments-folder",
      group: "View",
      label: state.attachmentsHidden ? "Show attachments folder" : "Hide attachments folder",
      hint: state.attachmentFolder,
      icon: state.attachmentsHidden ? Eye : EyeOff,
      keywords: "attachments images files folder sidebar hide show toggle",
      run: () => actions.setAttachmentsHidden(!state.attachmentsHidden),
    },
    {
      id: "rename-attachments-folder",
      group: "Actions",
      label: "Rename attachments folder",
      hint: state.attachmentFolder,
      icon: FolderPen,
      keywords: "attachments images files folder rename move settings",
      run: () => void actions.openSettings("editor"),
    },
    {
      id: "find-in-note",
      group: "Actions",
      label: "Find in note",
      shortcut: actions.shortcutLabel("findInNote"),
      icon: Search,
      keywords: "find replace current note text",
      run: () => actions.openFind(),
    },
    ...formattingCommands(actions),
    {
      id: "toggle-source-pane",
      group: "View",
      label: state.sourcePaneVisible ? "Hide source pane" : "Show source pane",
      icon: PanelLeftClose,
      keywords: "write markdown source left pane",
      disabled: !state.singlePaneMode && state.sourcePaneVisible && !state.renderedPaneVisible,
      run: () => actions.toggleSourcePane(),
    },
    {
      id: "toggle-rendered-pane",
      group: "View",
      label: state.renderedPaneVisible ? "Hide rendered pane" : "Show rendered pane",
      shortcut: actions.shortcutLabel("togglePreview"),
      icon: PanelRightClose,
      keywords: "rendered preview right pane",
      disabled: !state.singlePaneMode && state.renderedPaneVisible && !state.sourcePaneVisible,
      run: () => actions.toggleRenderedPane(),
    },
    {
      id: "swap-panes",
      group: "View",
      label: "Swap the pane positions",
      icon: ArrowLeftRight,
      keywords: "move switch sides order panes",
      disabled: state.singlePaneMode,
      run: () => actions.swapPanes(),
    },
    {
      id: "toggle-pane-layout",
      group: "View",
      label:
        state.effectivePaneLayout === "rows" ? "Place the panes side by side" : "Stack the panes",
      icon: state.effectivePaneLayout === "rows" ? Columns2 : Rows2,
      keywords: "split horizontal vertical stack columns rows layout",
      disabled: state.singlePaneMode,
      run: () => actions.togglePaneLayout(),
    },
    {
      id: "toggle-scroll-sync",
      group: "View",
      label: state.scrollSync ? "Turn off synced scrolling" : "Turn on synced scrolling",
      icon: ArrowDownUp,
      keywords: "auto scroll sync link panes follow source rendered",
      disabled: state.singlePaneMode,
      run: () => actions.toggleScrollSync(),
    },
    {
      id: "toggle-sidebar",
      group: "View",
      label: state.sidebarCollapsed ? "Show the notes sidebar" : "Hide the notes sidebar",
      shortcut: actions.shortcutLabel("toggleSidebar"),
      icon: PanelLeft,
      keywords: "panel files list",
      run: () => actions.toggleSidebar(),
    },
    {
      id: "sidebar-left",
      group: "View",
      label: "Sidebar position: Left",
      icon: PanelLeft,
      keywords: "panel side position dock move",
      disabled: state.sidebarSide === "left",
      run: () => actions.setSidebarSide("left"),
    },
    {
      id: "sidebar-right",
      group: "View",
      label: "Sidebar position: Right",
      icon: PanelRight,
      keywords: "panel side position dock move",
      disabled: state.sidebarSide === "right",
      run: () => actions.setSidebarSide("right"),
    },
    ...themeCommands.map(({ id, preference, label, icon, keywords }) => ({
      id,
      group: "Themes",
      label,
      icon,
      keywords,
      disabled: state.theme === preference,
      run: () => actions.setTheme(preference),
    })),
    {
      id: "backup",
      group: "Backup & sync",
      label: "Back up for cross-device sync",
      icon: CloudUpload,
      keywords: "commit push sync",
      disabled: !state.isOnline || state.githubState !== "connected",
      run: () => void actions.beginBackup(),
    },
    {
      id: "restore",
      group: "Backup & sync",
      label: "Restore from a GitHub commit",
      icon: CloudDownload,
      keywords: "download history rollback",
      disabled: !state.isOnline || state.githubState !== "connected",
      run: () => void actions.openRestore(),
    },
    {
      id: "import-folder",
      group: "Transfer",
      label: "Import a Markdown folder",
      icon: FolderInput,
      keywords: "open files load",
      run: () => actions.importFolder(),
    },
    {
      id: "import-zip",
      group: "Transfer",
      label: "Import a ZIP archive",
      icon: FileArchive,
      keywords: "open files load",
      run: () => actions.importZip(),
    },
    {
      id: "export-folder",
      group: "Transfer",
      label: "Export to a folder",
      icon: FolderOutput,
      keywords: "save files write",
      run: () => void actions.exportFolder(),
    },
    ...noteTransferCommands(state, actions),
    {
      id: "export-zip",
      group: "Transfer",
      label: "Export a ZIP archive",
      icon: Download,
      keywords: "save download backup",
      run: () => void actions.exportZip(),
    },
    settingsCommand(
      "settings",
      "editor",
      "Editor settings",
      Settings,
      "preferences options writing fonts typeface editor",
      {
        aliases: ["preferences", "configuration"],
      },
    ),
    {
      id: "reset-fonts",
      group: "Settings",
      label: "Restore default fonts",
      icon: Type,
      keywords: "editor typography reset appearance",
      disabled: state.fontsAreDefault,
      run: actions.resetFonts,
    },
    settingsCommand(
      "settings-themes",
      "themes",
      "Theme settings",
      Sun,
      "appearance color mode light dark system",
      {
        aliases: ["appearance", "color scheme"],
      },
    ),
    settingsCommand(
      "shortcuts",
      "shortcuts",
      "Keyboard shortcuts",
      Keyboard,
      "help keys reference",
      {
        shortcut: "openShortcuts",
      },
    ),
    {
      id: "reset-shortcuts",
      group: "Settings",
      label: "Restore default keyboard shortcuts",
      icon: Keyboard,
      keywords: "keys reset defaults customize",
      disabled: state.shortcutsAreDefault,
      run: actions.resetShortcuts,
    },
    settingsCommand(
      "settings-github",
      "github",
      "GitHub backup & sync settings",
      CloudUpload,
      "account sign in backup cross device repository branch directory remote status history commit pending changes",
    ),
    settingsCommand(
      "storage",
      "storage",
      "Storage choices",
      HardDrive,
      "space quota usage persistent folder opfs",
    ),
    {
      id: "request-persistent-storage",
      group: "Settings",
      label: "Request persistent storage",
      icon: HardDrive,
      keywords: "storage browser keep notes safe durable",
      run: () => void actions.ensurePersistentStorage(),
    },
    settingsCommand(
      "settings-transfer",
      "transfer",
      "Import & export settings",
      ArrowLeftRight,
      "markdown zip folder transfer files",
    ),
    settingsCommand(
      "settings-vault",
      "vault",
      "Vault settings",
      Lock,
      "delete clear notes vault data",
    ),
  ];
}

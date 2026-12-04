import { readLocalStorage, writeLocalStorage } from "./browser-storage.js";

export type FontRole = "heading" | "content" | "code";

export type FontCategory = "serif" | "sans-serif" | "slab-serif" | "monospace" | "rounded-sans";

export interface FontOption {
  id: string;
  name: string;
  stack: string;
  category: FontCategory;
}

export type FontChoices = Record<FontRole, string>;

export type FontCategories = Record<FontRole, FontCategory>;

const SANS_FALLBACK = '"Inter Variable", Inter, sans-serif';
const SERIF_FALLBACK = 'Georgia, "Times New Roman", serif';
const MONO_FALLBACK = 'ui-monospace, "SFMono-Regular", Consolas, monospace';
const SYSTEM_SERIF = `ui-serif, ${SERIF_FALLBACK}`;
const SYSTEM_SANS = "ui-sans-serif, system-ui, sans-serif";

export const fontRoles: Array<{ id: FontRole; label: string }> = [
  { id: "heading", label: "Headings" },
  { id: "content", label: "Body text" },
  { id: "code", label: "Code" },
];

export const fontCategories: Array<{ id: FontCategory; label: string }> = [
  { id: "serif", label: "Serif" },
  { id: "sans-serif", label: "Sans serif" },
  { id: "slab-serif", label: "Slab serif" },
  { id: "monospace", label: "Monospace" },
  { id: "rounded-sans", label: "Rounded sans" },
];

const fontCatalog: FontOption[] = [
  {
    id: "newsreader",
    name: "Newsreader",
    stack: `"Newsreader Variable", ${SERIF_FALLBACK}`,
    category: "serif",
  },
  {
    id: "fraunces",
    name: "Fraunces",
    stack: `"Fraunces Variable", ${SERIF_FALLBACK}`,
    category: "serif",
  },
  {
    id: "literata",
    name: "Literata",
    stack: `"Literata Variable", ${SERIF_FALLBACK}`,
    category: "serif",
  },
  {
    id: "source-serif",
    name: "Source Serif",
    stack: `"Source Serif 4 Variable", ${SERIF_FALLBACK}`,
    category: "serif",
  },
  {
    id: "eb-garamond",
    name: "EB Garamond",
    stack: `"EB Garamond Variable", ${SERIF_FALLBACK}`,
    category: "serif",
  },
  { id: "system-serif", name: "System serif", stack: SYSTEM_SERIF, category: "serif" },
  {
    id: "geist",
    name: "Geist",
    stack: `"Geist Variable", ${SANS_FALLBACK}`,
    category: "sans-serif",
  },
  { id: "inter", name: "Inter", stack: SANS_FALLBACK, category: "sans-serif" },
  {
    id: "space-grotesk",
    name: "Space Grotesk",
    stack: `"Space Grotesk Variable", ${SANS_FALLBACK}`,
    category: "sans-serif",
  },
  {
    id: "ibm-plex-sans",
    name: "IBM Plex Sans",
    stack: `"IBM Plex Sans Variable", ${SANS_FALLBACK}`,
    category: "sans-serif",
  },
  {
    id: "manrope",
    name: "Manrope",
    stack: `"Manrope Variable", ${SANS_FALLBACK}`,
    category: "sans-serif",
  },
  { id: "system-sans", name: "System sans", stack: SYSTEM_SANS, category: "sans-serif" },
  {
    id: "roboto-slab",
    name: "Roboto Slab",
    stack: `"Roboto Slab Variable", ${SERIF_FALLBACK}`,
    category: "slab-serif",
  },
  {
    id: "zilla-slab",
    name: "Zilla Slab",
    stack: `"Zilla Slab", ${SERIF_FALLBACK}`,
    category: "slab-serif",
  },
  {
    id: "rokkitt",
    name: "Rokkitt",
    stack: `"Rokkitt Variable", ${SERIF_FALLBACK}`,
    category: "slab-serif",
  },
  { id: "arvo", name: "Arvo", stack: `"Arvo", ${SERIF_FALLBACK}`, category: "slab-serif" },
  {
    id: "bitter",
    name: "Bitter",
    stack: `"Bitter Variable", ${SERIF_FALLBACK}`,
    category: "slab-serif",
  },
  { id: "system-slab", name: "System slab", stack: SYSTEM_SERIF, category: "slab-serif" },
  {
    id: "geist-mono",
    name: "Geist Mono",
    stack: `"Geist Mono Variable", ${MONO_FALLBACK}`,
    category: "monospace",
  },
  {
    id: "jetbrains-mono",
    name: "JetBrains Mono",
    stack: `"JetBrains Mono Variable", ${MONO_FALLBACK}`,
    category: "monospace",
  },
  {
    id: "fira-code",
    name: "Fira Code",
    stack: `"Fira Code Variable", ${MONO_FALLBACK}`,
    category: "monospace",
  },
  {
    id: "source-code-pro",
    name: "Source Code Pro",
    stack: `"Source Code Pro Variable", ${MONO_FALLBACK}`,
    category: "monospace",
  },
  {
    id: "cascadia-code",
    name: "Cascadia Code",
    stack: `"Cascadia Code Variable", ${MONO_FALLBACK}`,
    category: "monospace",
  },
  { id: "system-mono", name: "System mono", stack: MONO_FALLBACK, category: "monospace" },
  {
    id: "nunito",
    name: "Nunito",
    stack: `"Nunito Variable", ${SANS_FALLBACK}`,
    category: "rounded-sans",
  },
  {
    id: "quicksand",
    name: "Quicksand",
    stack: `"Quicksand Variable", ${SANS_FALLBACK}`,
    category: "rounded-sans",
  },
  {
    id: "rubik",
    name: "Rubik",
    stack: `"Rubik Variable", ${SANS_FALLBACK}`,
    category: "rounded-sans",
  },
  {
    id: "fredoka",
    name: "Fredoka",
    stack: `"Fredoka Variable", ${SANS_FALLBACK}`,
    category: "rounded-sans",
  },
  {
    id: "lexend",
    name: "Lexend",
    stack: `"Lexend Variable", ${SANS_FALLBACK}`,
    category: "rounded-sans",
  },
  { id: "system-rounded", name: "System rounded", stack: SYSTEM_SANS, category: "rounded-sans" },
];

export const defaultFontChoices: FontChoices = {
  heading: "newsreader",
  content: "geist",
  code: "fira-code",
};

const LEGACY_SYSTEM_ID: Record<FontRole, string> = {
  heading: "system-serif",
  content: "system-sans",
  code: "system-mono",
};

function storageKey(role: FontRole): string {
  return `onyx:font-${role}`;
}

function typeStorageKey(role: FontRole): string {
  return `onyx:font-${role}-type`;
}

function resolveFontId(role: FontRole, id: string): string {
  return id === "system" ? LEGACY_SYSTEM_ID[role] : id;
}

export function fontOption(role: FontRole, id: string): FontOption {
  const resolved = resolveFontId(role, id);
  return fontCatalog.find((option) => option.id === resolved) ?? fontCatalog[0]!;
}

export function fontStack(role: FontRole, id: string): string {
  return fontOption(role, id).stack;
}

export function fontCategory(role: FontRole, id: string): FontCategory {
  return fontOption(role, id).category;
}

export function fontOptionsFor(_role: FontRole, category: FontCategory): FontOption[] {
  return fontCatalog
    .filter((option) => option.category === category)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export const defaultFontCategories: FontCategories = {
  heading: fontCategory("heading", defaultFontChoices.heading),
  content: fontCategory("content", defaultFontChoices.content),
  code: fontCategory("code", defaultFontChoices.code),
};

function isFontCategory(value: string | null | undefined): value is FontCategory {
  return fontCategories.some((category) => category.id === value);
}

export function readFontCategories(choices: FontChoices): FontCategories {
  const categories = { ...defaultFontCategories };
  for (const role of Object.keys(categories) as FontRole[]) {
    const stored = readLocalStorage(typeStorageKey(role));
    if (
      isFontCategory(stored) &&
      fontCatalog.some((option) => option.category === stored && option.id === choices[role])
    ) {
      categories[role] = stored;
    } else {
      categories[role] = fontCategory(role, choices[role]);
    }
  }
  return categories;
}

export function writeFontCategory(role: FontRole, category: FontCategory): void {
  writeLocalStorage(typeStorageKey(role), category);
}

export function readFontChoices(): FontChoices {
  const choices = { ...defaultFontChoices };
  for (const role of Object.keys(choices) as FontRole[]) {
    const stored = readLocalStorage(storageKey(role));
    const resolved = stored ? resolveFontId(role, stored) : undefined;
    if (resolved && fontCatalog.some((option) => option.id === resolved)) choices[role] = resolved;
  }
  return choices;
}

export function applyFontChoices(choices: FontChoices): void {
  const root = document.documentElement;
  for (const role of Object.keys(choices) as FontRole[]) {
    root.style.setProperty(`--font-${role}`, fontStack(role, choices[role]));
    writeLocalStorage(storageKey(role), choices[role]);
  }
}

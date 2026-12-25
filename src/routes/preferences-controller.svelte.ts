import { readSidebarSort, writeSidebarSort, type SidebarSort } from "#lib/browser-storage.ts";
import {
  applyFontChoices,
  defaultFontCategories,
  defaultFontChoices,
  fontCategory,
  fontOptionsFor,
  readFontCategories,
  readFontChoices,
  writeFontCategory,
  type FontCategories,
  type FontCategory,
  type FontChoices,
  type FontRole,
} from "#lib/fonts.ts";
import themeCatalog from "#lib/theme-catalog.json";
import { loadFont } from "#lib/font-loader.ts";
import {
  defaultKeyboardShortcuts,
  formatShortcut,
  detectPrimaryModifier,
  readKeyboardShortcuts,
  writeKeyboardShortcuts,
  type KeyboardShortcut,
  type KeyboardShortcuts,
  type PrimaryModifier,
  type ShortcutAction,
} from "#lib/keyboard-shortcuts.ts";
import {
  applyColorTheme,
  applyTheme,
  readColorTheme,
  readThemePreference,
  watchSystemTheme,
  type ColorTheme,
  type ResolvedTheme,
  type ThemePreference,
} from "#lib/theme.ts";

export function createPreferencesController() {
  let sidebarSort = $state<SidebarSort>({ by: "name", direction: "asc" });
  let theme = $state<ThemePreference>("system");

  let resolvedTheme = $state<ResolvedTheme>("light");

  let colorTheme = $state<ColorTheme>("ember");

  let fonts = $state<FontChoices>({ ...defaultFontChoices });

  let fontCategories = $state<FontCategories>({ ...defaultFontCategories });

  let shortcuts = $state<KeyboardShortcuts>(structuredClone(defaultKeyboardShortcuts));

  let primaryModifier = $state<PrimaryModifier>("meta");

  let fontRevision = 0;

  /** Applies the choices now, and again once the fonts that `roles` need have loaded. */
  function applyFonts(choices: FontChoices, roles: FontRole[]): void {
    const revision = ++fontRevision;
    fonts = choices;
    applyFontChoices(choices);
    const custom = roles.filter((role) => choices[role] !== defaultFontChoices[role]);
    if (custom.length === 0) return;
    const reapply = () => {
      if (fontRevision === revision) applyFontChoices(choices);
    };
    void Promise.all(custom.map((role) => loadFont(choices[role]))).then(reapply, reapply);
  }

  function applyStoredFontChoices(): void {
    const stored = readFontChoices();
    fontCategories = readFontCategories(stored);
    applyFonts(stored, Object.keys(stored) as FontRole[]);
  }

  function setFont(role: FontRole, id: string): void {
    const category = fontCategory(role, id);
    fontCategories = { ...fontCategories, [role]: category };
    writeFontCategory(role, category);
    applyFonts({ ...fonts, [role]: id }, [role]);
  }

  function resetFonts(): void {
    fontCategories = { ...defaultFontCategories };
    for (const role of Object.keys(fontCategories) as FontRole[]) {
      writeFontCategory(role, fontCategories[role]);
    }
    applyFonts({ ...defaultFontChoices }, []);
  }

  function setFontCategory(role: FontRole, category: FontCategory): void {
    if (fontCategories[role] === category) return;
    fontRevision += 1;
    fontCategories = { ...fontCategories, [role]: category };
    writeFontCategory(role, category);
    const candidates = fontOptionsFor(category);
    const current = fonts[role];
    const nextId = candidates.some((option) => option.id === current)
      ? current
      : (candidates[0]?.id ?? current);
    if (nextId !== current) setFont(role, nextId);
  }

  function shortcutLabel(action: ShortcutAction): string | undefined {
    const shortcut = shortcuts[action];
    return shortcut ? formatShortcut(shortcut, primaryModifier) : undefined;
  }

  function setShortcut(action: ShortcutAction, shortcut: KeyboardShortcut | null): void {
    shortcuts = { ...shortcuts, [action]: shortcut };
    writeKeyboardShortcuts(shortcuts);
  }

  function resetShortcuts(): void {
    shortcuts = structuredClone(defaultKeyboardShortcuts);
    writeKeyboardShortcuts(shortcuts);
  }

  function setTheme(preference: ThemePreference): void {
    theme = preference;
    resolvedTheme = applyTheme(preference);
  }

  function setColorTheme(nextTheme: ColorTheme): void {
    colorTheme = nextTheme;
    applyColorTheme(nextTheme);
  }

  /** Reads the stored preferences. The startup script has usually painted the theme already. */
  function load(): void {
    const { dataset } = document.documentElement;
    primaryModifier = detectPrimaryModifier();
    sidebarSort = readSidebarSort();
    shortcuts = readKeyboardShortcuts();
    theme = readThemePreference();
    resolvedTheme = dataset.theme === "dark" ? "dark" : "light";
    if (dataset.themePreference !== theme) resolvedTheme = applyTheme(theme);
    colorTheme = readColorTheme();
    if (dataset.colorTheme !== colorTheme) applyColorTheme(colorTheme);
    applyStoredFontChoices();
  }

  /** Follows the system theme and changes made in other tabs. */
  function watch(): () => void {
    const onStorage = ({ key }: StorageEvent) => {
      if (key === null || key === themeCatalog.storageKeys.mode) setTheme(readThemePreference());
      if (key === null || key === themeCatalog.storageKeys.color) setColorTheme(readColorTheme());
      if (key === null || key.startsWith("onyx:font-")) applyStoredFontChoices();
      if (key === null || key === "onyx:keyboard-shortcuts") shortcuts = readKeyboardShortcuts();
    };
    window.addEventListener("storage", onStorage);
    const stopThemeWatch = watchSystemTheme(() => {
      if (theme === "system") setTheme(theme);
    });
    return () => {
      window.removeEventListener("storage", onStorage);
      stopThemeWatch();
    };
  }

  return {
    load,
    watch,
    get sidebarSort() {
      return sidebarSort;
    },
    setSidebarSort(this: void, value: SidebarSort) {
      sidebarSort = value;
      writeSidebarSort(value);
    },
    setFont,
    resetFonts,
    setFontCategory,
    shortcutLabel,
    setShortcut,
    resetShortcuts,
    setTheme,
    setColorTheme,
    get theme() {
      return theme;
    },
    get resolvedTheme() {
      return resolvedTheme;
    },
    get colorTheme() {
      return colorTheme;
    },
    get fonts() {
      return fonts;
    },
    get fontCategories() {
      return fontCategories;
    },
    get shortcuts() {
      return shortcuts;
    },
    get primaryModifier() {
      return primaryModifier;
    },
  };
}

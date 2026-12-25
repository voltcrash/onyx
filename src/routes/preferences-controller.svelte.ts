import { extend } from "#lib/extend.ts";
import { readSidebarSort, writeSidebarSort, type SidebarSort } from "#lib/browser-storage.ts";
import {
  applyFontChoices,
  defaultFontCategories,
  defaultFontChoices,
  fontCategory,
  fontOptionsFor,
  fontRoles,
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
  shortcutActions,
  shortcutsEqual,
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

class Preferences {
  sidebarSort = $state<SidebarSort>({ by: "name", direction: "asc" });
  theme = $state<ThemePreference>("system");
  resolvedTheme = $state<ResolvedTheme>("light");
  colorTheme = $state<ColorTheme>("ember");
  fonts = $state<FontChoices>({ ...defaultFontChoices });
  fontCategories = $state<FontCategories>({ ...defaultFontCategories });
  shortcuts = $state<KeyboardShortcuts>(structuredClone(defaultKeyboardShortcuts));
  primaryModifier = $state<PrimaryModifier>("meta");

  fontsAreDefault = $derived(
    fontRoles.every(({ id }) => this.fonts[id] === defaultFontChoices[id]),
  );
  shortcutsAreDefault = $derived(
    shortcutActions.every(({ id }) =>
      shortcutsEqual(this.shortcuts[id], defaultKeyboardShortcuts[id]),
    ),
  );
}

export function createPreferencesController() {
  const self = new Preferences();

  let fontRevision = 0;

  /** Applies the choices now, and again once the fonts that `roles` need have loaded. */
  function applyFonts(choices: FontChoices, roles: FontRole[]): void {
    const revision = ++fontRevision;
    self.fonts = choices;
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
    self.fontCategories = readFontCategories(stored);
    applyFonts(stored, Object.keys(stored) as FontRole[]);
  }

  function setFont(role: FontRole, id: string): void {
    const category = fontCategory(role, id);
    self.fontCategories = { ...self.fontCategories, [role]: category };
    writeFontCategory(role, category);
    applyFonts({ ...self.fonts, [role]: id }, [role]);
  }

  function resetFonts(): void {
    self.fontCategories = { ...defaultFontCategories };
    for (const role of Object.keys(self.fontCategories) as FontRole[]) {
      writeFontCategory(role, self.fontCategories[role]);
    }
    applyFonts({ ...defaultFontChoices }, []);
  }

  function setFontCategory(role: FontRole, category: FontCategory): void {
    if (self.fontCategories[role] === category) return;
    fontRevision += 1;
    self.fontCategories = { ...self.fontCategories, [role]: category };
    writeFontCategory(role, category);
    const candidates = fontOptionsFor(category);
    const current = self.fonts[role];
    const nextId = candidates.some((option) => option.id === current)
      ? current
      : (candidates[0]?.id ?? current);
    if (nextId !== current) setFont(role, nextId);
  }

  function shortcutLabel(action: ShortcutAction): string | undefined {
    const shortcut = self.shortcuts[action];
    return shortcut ? formatShortcut(shortcut, self.primaryModifier) : undefined;
  }

  function setShortcut(action: ShortcutAction, shortcut: KeyboardShortcut | null): void {
    self.shortcuts = { ...self.shortcuts, [action]: shortcut };
    writeKeyboardShortcuts(self.shortcuts);
  }

  function resetShortcuts(): void {
    self.shortcuts = structuredClone(defaultKeyboardShortcuts);
    writeKeyboardShortcuts(self.shortcuts);
  }

  function setTheme(preference: ThemePreference): void {
    self.theme = preference;
    self.resolvedTheme = applyTheme(preference);
  }

  function setColorTheme(nextTheme: ColorTheme): void {
    self.colorTheme = nextTheme;
    applyColorTheme(nextTheme);
  }

  /** Reads the stored preferences. The startup script has usually painted the theme already. */
  function load(): void {
    const { dataset } = document.documentElement;
    self.primaryModifier = detectPrimaryModifier();
    self.sidebarSort = readSidebarSort();
    self.shortcuts = readKeyboardShortcuts();
    self.theme = readThemePreference();
    self.resolvedTheme = dataset.theme === "dark" ? "dark" : "light";
    if (dataset.themePreference !== self.theme) self.resolvedTheme = applyTheme(self.theme);
    self.colorTheme = readColorTheme();
    if (dataset.colorTheme !== self.colorTheme) applyColorTheme(self.colorTheme);
    applyStoredFontChoices();
  }

  /** Follows the system theme and changes made in other tabs. */
  function watch(): () => void {
    const onStorage = ({ key }: StorageEvent) => {
      if (key === null || key === themeCatalog.storageKeys.mode) setTheme(readThemePreference());
      if (key === null || key === themeCatalog.storageKeys.color) setColorTheme(readColorTheme());
      if (key === null || key.startsWith("onyx:font-")) applyStoredFontChoices();
      if (key === null || key === "onyx:keyboard-shortcuts")
        self.shortcuts = readKeyboardShortcuts();
    };
    window.addEventListener("storage", onStorage);
    const stopThemeWatch = watchSystemTheme(() => {
      if (self.theme === "system") setTheme(self.theme);
    });
    return () => {
      window.removeEventListener("storage", onStorage);
      stopThemeWatch();
    };
  }

  return extend(self, {
    load,
    watch,
    setSidebarSort(this: void, value: SidebarSort) {
      self.sidebarSort = value;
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
  });
}

import { expect, test } from "@playwright/test";
import themeCatalog from "../../src/lib/theme-catalog.json" with { type: "json" };

function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

test("offers additional color themes and persists the selection", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  await expect(page.locator("html")).toHaveAttribute("data-color-theme", "ember");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Themes", exact: true }).click();

  const colorThemes = page.getByRole("radiogroup", { name: "Color theme" });
  await expect(colorThemes.getByRole("radio")).toHaveCount(Object.keys(themeCatalog.themes).length);

  for (const [id, theme] of Object.entries(themeCatalog.themes)) {
    const option = colorThemes.getByRole("radio").filter({
      has: page.getByText(theme.label, { exact: true }),
    });
    await expect(option).toHaveCount(1);
    const swatch = option.locator(".theme-preview");
    await expect(swatch).toHaveCSS("background-color", rgb(theme.preview.paper));
    await expect(swatch).toHaveCSS("border-top-color", rgb(theme.preview.border));
    const [light, dark, accent] = await swatch
      .locator("i")
      .evaluateAll((parts) => parts.map((part) => getComputedStyle(part).backgroundColor));
    expect([light, dark, accent]).toEqual(
      [theme.preview.light, theme.preview.dark, theme.preview.accent].map(rgb),
    );
    await option.click();
    await expect(page.locator("html")).toHaveAttribute("data-color-theme", id);
    await expect(option).toHaveAttribute("aria-checked", "true");
  }

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-color-theme", "solarized");
});

test("preserves a saved Monochrome theme instead of applying the new default", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("onyx-color-theme", "monochrome"));
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  await expect(page.locator("html")).toHaveAttribute("data-color-theme", "monochrome");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  await expect(page.locator("html")).toHaveAttribute("data-color-theme", "monochrome");
});

test("customizes and persists keyboard shortcuts", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  await page.getByRole("button", { name: "Change Focus search shortcut" }).click();
  await page.keyboard.press("ControlOrMeta+Shift+Y");
  const shortcut = page.getByRole("button", { name: "Change Focus search shortcut" });
  const isMac = await page.evaluate(() => /Mac|iPhone|iPad|iPod/i.test(navigator.platform));
  if (isMac) {
    await expect(shortcut.locator("kbd")).toHaveText(["⌘", "⇧", "Y"]);
    await expect(shortcut.locator(".shortcut-separator")).toHaveCount(0);
  } else {
    await expect(shortcut.locator("kbd")).toHaveText(["Ctrl", "Shift", "Y"]);
    await expect(shortcut.locator(".shortcut-separator")).toHaveText(["+", "+"]);
  }
  await page.getByRole("button", { name: "Close settings" }).click();

  await page.keyboard.press("ControlOrMeta+Shift+Y");
  await expect(page.getByPlaceholder("Search notes or commands…")).toBeFocused();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+Shift+Y");
  await expect(page.getByPlaceholder("Search notes or commands…")).toBeFocused();
});

test("reconciles appearance changes across open tabs", async ({ page, context }, testInfo) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  const second = await context.newPage();
  await second.goto("/");
  await expect(second.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Themes", exact: true }).click();
  await page
    .getByRole("radiogroup", { name: "Color theme" })
    .getByRole("radio")
    .filter({ has: page.getByText("Ocean", { exact: true }) })
    .click();
  await expect(second.locator("html")).toHaveAttribute("data-color-theme", "ocean");
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.screenshot({ path: testInfo.outputPath("workspace.png"), fullPage: true });
  await second.close();
});

test("reports a preference write failure after startup", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  await page.evaluate(() => {
    const setItem = Reflect.get(Storage.prototype, "setItem") as Storage["setItem"];
    Storage.prototype.setItem = function (key, value) {
      if (key === "onyx-color-theme") throw new DOMException("Full", "QuotaExceededError");
      setItem.call(this, key, value);
    };
  });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Themes", exact: true }).click();
  await page
    .getByRole("radiogroup", { name: "Color theme" })
    .getByRole("radio")
    .filter({ has: page.getByText("Ocean", { exact: true }) })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-color-theme", "ocean");
  await expect(page.locator(".storage-notice")).toContainText(
    "Browser preferences could not be saved",
  );
});

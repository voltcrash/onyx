import { expect, test } from "@playwright/test";
import { expectMarkdown } from "./helpers.ts";

test("opens the command palette in the sidebar and returns focus to the opener", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();

  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  await expect(settings).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await expect(page.getByText("Preferences", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Close settings" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Close settings" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(settings).toBeFocused();
  await expect(settings).toHaveAttribute("aria-expanded", "false");

  const palette = page.getByRole("button", { name: "Open the command palette" });
  await expect(palette).toHaveClass(/search-palette-button/);
  const paletteButtonBounds = await palette.boundingBox();
  expect(paletteButtonBounds?.height).toBeGreaterThanOrEqual(26);
  expect(paletteButtonBounds?.width).toBeGreaterThanOrEqual(32);
  await palette.click();
  const commandPalette = page.locator("#command-palette");
  await expect(commandPalette).toBeVisible();
  await expect(commandPalette).toHaveAttribute("role", "search");
  await expect(page.locator(".palette-backdrop")).toHaveCount(0);
  await expect(page.locator(".app")).not.toHaveAttribute("inert");
  await expect(commandPalette.locator('input[role="combobox"]')).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(palette).toBeFocused();
});

test("toggles the command palette from the keyboard and restores a collapsed sidebar", async ({
  page,
}) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();

  await page.getByRole("button", { name: "Hide notes sidebar" }).click();
  await expect(page.locator(".app")).toHaveClass(/(?:^|\s)sidebar-collapsed(?:\s|$)/);
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+K");

  await expect(page.locator(".sidebar #command-palette")).toBeVisible();
  await expect(page.locator(".app")).not.toHaveClass(/(?:^|\s)sidebar-collapsed(?:\s|$)/);
  await page.keyboard.press("ControlOrMeta+K");

  await expect(page.locator("#command-palette")).toHaveCount(0);
  await expect(page.locator(".app")).toHaveClass(/(?:^|\s)sidebar-collapsed(?:\s|$)/);
});

test("searches note titles and Markdown content from the command palette", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  await expect(
    page.locator(".notes-heading").getByRole("button", { name: "New note" }),
  ).toHaveCount(0);
  await expect(
    page.locator(".notes-heading").getByRole("button", { name: "Open the command palette" }),
  ).toHaveCount(1);
  const filesPanel = page.locator(".files-panel");
  const childOrder = await filesPanel.evaluate((panel) =>
    ["file-toolbar", "sidebar-sort", "note-list"].map((className) =>
      [...panel.children].findIndex((child) => child.classList.contains(className)),
    ),
  );
  expect(childOrder).toEqual([0, 1, 2]);

  await page.getByRole("button", { name: "New file" }).click();
  await page.getByRole("textbox", { name: "File name" }).press("Enter");
  await expect(page.getByRole("button", { name: "Untitled", exact: true })).toHaveAttribute(
    "aria-current",
    "true",
  );
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await editor.fill("# Project Aurora\n\nThe neutrino research summary is ready.");
  await expectMarkdown(editor, /Project Aurora/);
  await expect(page.getByText("Unsaved", { exact: true })).toBeHidden();
  await expect(page.getByText("Saving…", { exact: true })).toBeHidden();
  await page.keyboard.press("ControlOrMeta+S");

  await expect(page.getByPlaceholder("Search all notes")).toHaveCount(0);
  await page.getByRole("button", { name: "Open the command palette" }).click();
  const paletteSearch = page.getByPlaceholder("Search notes or commands…");
  await paletteSearch.fill("neut");
  const result = page.getByRole("option", { name: /Project Aurora/ });
  await expect(result).toBeVisible();
  await expect(result).toContainText("the neutrino research summary is ready.");

  await paletteSearch.fill("Project Aurora");
  const project = page.getByRole("option", { name: /Project Aurora/ });
  await expect(project).toBeVisible();
  await project.click();
  await expect(page.locator("#command-palette")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Project Aurora", exact: true })).toHaveAttribute(
    "aria-current",
    "true",
  );
});

test("recovers from a search failure without leaving the palette busy", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  await page.evaluate(() => {
    const original = Reflect.get(
      IDBDatabase.prototype,
      "transaction",
    ) as IDBDatabase["transaction"];
    IDBDatabase.prototype.transaction = function (...args: Parameters<typeof original>) {
      if (args[0] === "searchPostings") {
        IDBDatabase.prototype.transaction = original;
        throw new DOMException("Temporary search failure", "UnknownError");
      }
      return original.apply(this, args);
    };
  });
  await page.keyboard.press("ControlOrMeta+K");
  const search = page.getByRole("combobox");
  await search.fill("temporary");
  await expect(page.getByRole("alert")).toContainText("Search failed");
  await search.fill("Welcome");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("option", { name: /Welcome to Onyx/ }).first()).toBeVisible();
});

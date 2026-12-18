import { expect, test, type Page } from "@playwright/test";
import { expectMarkdown } from "./helpers.ts";

async function createNote(page: Page, name: string, contents: string): Promise<void> {
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await page.getByRole("button", { name: "New file" }).click();
  const fileName = page.getByRole("textbox", { name: "File name" });
  await fileName.fill(name);
  await fileName.press("Enter");
  await editor.fill(contents);
  await page.keyboard.press("ControlOrMeta+S");
  await expect(page.getByText("Unsaved", { exact: true })).toBeHidden();
  await expect(page.getByText("Saving…", { exact: true })).toBeHidden();
}

test("follows wiki links by note name and offers to create missing notes", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();
  const article = page.locator(".rendered-pane article");

  await createNote(page, "Garden.md", "# Garden\n\n## Tomatoes\n\nWater daily.");
  await createNote(
    page,
    "Journal.md",
    "# Journal\n\nSee [[garden#Tomatoes|the tomatoes]] and [[Seed list]].",
  );

  await article.getByRole("link", { name: "the tomatoes" }).click();
  await expectMarkdown(editor, /# Garden/);
  await page.goBack();
  await expectMarkdown(editor, /# Journal/);

  await article.getByRole("link", { name: "Seed list" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Create “Seed list”?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Create note" }).click();
  await expect(
    page.locator(".note-list").getByRole("button", { name: "Seed list", exact: true }),
  ).toHaveAttribute("aria-current", "true");
});

test("filters notes by a tag from the rendered note or the palette", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();

  await createNote(page, "Roadmap.md", "---\ntags: [planning]\n---\n# Roadmap\n\nQ3 goals #work");
  await createNote(page, "Groceries.md", "# Groceries\n\nMilk and eggs #home");

  await createNote(page, "Standup.md", "# Standup\n\nNotes for #work today.");
  await page.locator(".rendered-pane article").getByRole("link", { name: "#work" }).click();
  const paletteSearch = page.getByPlaceholder("Search notes or commands…");
  await expect(paletteSearch).toHaveValue("#work");
  await expect(page.getByRole("option", { name: /Roadmap/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /Standup/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /Groceries/ })).toHaveCount(0);

  await paletteSearch.fill("#planning");
  await expect(page.getByRole("option", { name: /Roadmap/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /Standup/ })).toHaveCount(0);
});

test("lists the notes that link to the open note", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();

  await createNote(page, "Garden.md", "# Garden\n\nTomatoes and beans.");
  await createNote(page, "Journal.md", "# Journal\n\nWorked in the [[Garden]].");
  await createNote(page, "Plan.md", "# Plan\n\n[Garden notes](Garden.md) and `[[Garden]]`.");
  await createNote(page, "Recipes.md", "# Recipes\n\nNothing about plants.");

  await page.locator(".note-list").getByRole("button", { name: "Garden", exact: true }).click();
  await expectMarkdown(editor, /# Garden/);
  const backlinks = page.getByRole("navigation", { name: "Linked from" });
  await expect(backlinks.getByRole("button")).toHaveText(["Journal", "Plan"]);

  await backlinks.getByRole("button", { name: "Journal" }).click();
  await expectMarkdown(editor, /# Journal/);
  await expect(page.getByRole("navigation", { name: "Linked from" })).toHaveCount(0);
  await page.goBack();
  await expectMarkdown(editor, /# Garden/);
});

test("keeps inbound links working after a rename and move", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();
  await createNote(page, "Garden.md", "# Garden\n\n## Tomatoes\n\nWater daily.");
  await createNote(page, "Journal.md", "[[Garden#Tomatoes|plants]] [garden](Garden.md)");
  const garden = page.locator(".note-list").getByRole("button", { name: "Garden", exact: true });
  await garden.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  const name = page.getByRole("textbox", { name: "File name" });
  await name.fill("Plants.md");
  await name.press("Enter");
  await expectMarkdown(editor, "[[Plants#Tomatoes|plants]] [garden](Plants.md)");
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  const folder = page.getByRole("textbox", { name: "Folder name" });
  await folder.fill("Archive");
  await folder.press("Enter");
  await expect(page.getByRole("button", { name: "Archive", exact: true })).toBeVisible();
  // Workspace commands issued while another is still running are ignored.
  await expect(editor).toBeEnabled();
  const plants = page.locator('[data-file-path="Plants.md"]');
  await plants.dragTo(page.getByRole("button", { name: "Archive", exact: true }));
  await expectMarkdown(editor, "[[Plants#Tomatoes|plants]] [garden](Archive/Plants.md)");
  await page
    .locator(".rendered-pane article")
    .getByRole("link", { name: "plants", exact: true })
    .click();
  await expectMarkdown(editor, /# Garden/);
});

test("navigates the outline and turns an unlinked mention into a backlink", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();
  await createNote(page, "Garden.md", "# Garden\n\n## Tomatoes\n\nWater daily.");
  await createNote(page, "Journal.md", "# Journal\n\nVisited Garden today. `Garden`");
  await page.locator('[data-file-path="Garden.md"]').click();
  await page.getByText("Outline", { exact: true }).click();
  await page
    .getByRole("navigation", { name: "Outline", exact: true })
    .getByRole("button", { name: "Tomatoes", exact: true })
    .click();
  await expect
    .poll(() =>
      editor.evaluate(
        (element) =>
          (element as HTMLElement & { markdownEditor?: { selectionStart: number } }).markdownEditor
            ?.selectionStart,
      ),
    )
    .toBe(10);
  const mentions = page.getByRole("navigation", { name: "Unlinked mentions" });
  await expect(mentions).toContainText("Visited Garden today.");
  await mentions.getByRole("button", { name: "Link mention in Journal" }).click();
  await expect(mentions).toBeHidden();
  await page
    .getByRole("navigation", { name: "Linked from" })
    .getByRole("button", { name: "Journal" })
    .click();
  await expectMarkdown(editor, "# Journal\n\nVisited [[Garden|Garden]] today. `Garden`");
});

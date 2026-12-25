import { expect, test, type Page } from "@playwright/test";
import { expectMarkdown } from "./helpers.ts";

test("creates, moves, and manages folders and files", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();

  await page.getByRole("button", { name: "New folder", exact: true }).click();
  const folderName = page.getByRole("textbox", { name: "Folder name" });
  await folderName.fill("Plans");
  await folderName.press("Enter");
  const folder = page.getByRole("button", { name: "Plans", exact: true });
  await expect(folder).toBeVisible();
  await expect(editor).toBeEnabled();

  await folder.click({ button: "right" });
  const folderMenu = page.getByRole("menu", { name: "File actions" });
  await expect(folderMenu.getByRole("menuitem", { name: "New file", exact: true })).toBeVisible();
  await folderMenu.getByRole("menuitem", { name: "New file", exact: true }).click();
  const fileName = page.getByRole("textbox", { name: "File name" });
  await fileName.fill("Today.md");
  await fileName.press("Enter");
  const file = page.locator(".note-list").getByRole("button", { name: "Today", exact: true });
  await expect(file).toBeVisible();
  await expect(editor).toBeEnabled();

  await page.getByRole("button", { name: "New folder", exact: true }).click();
  const archiveName = page.getByRole("textbox", { name: "Folder name" });
  await archiveName.fill("Archive");
  await archiveName.press("Enter");
  const archive = page.getByRole("button", { name: "Archive", exact: true });
  await expect(archive).toBeVisible();
  await expect(editor).toBeEnabled();
  expect(
    await page.locator("[data-folder-path]").evaluateAll((rows) =>
      rows
        .map((row) => row.getAttribute("data-folder-path"))
        .filter((path): path is string => path !== null)
        .filter((path) => !path.includes("/")),
    ),
  ).toEqual(["Archive", "Plans"]);

  await file.dragTo(archive);
  await expect(file).toHaveAttribute("data-file-path", "Archive/Today.md");
  await expect(editor).toBeEnabled();
  await file.dragTo(folder);
  await expect(file).toHaveAttribute("data-file-path", "Plans/Today.md");
  await expect(editor).toBeEnabled();
  await folder.dragTo(archive);
  await expect(file).toHaveAttribute("data-file-path", "Archive/Plans/Today.md");
  await expect(editor).toBeEnabled();

  await file.click({ button: "right" });
  const fileMenu = page.getByRole("menu", { name: "File actions" });
  await expect(fileMenu.getByRole("menuitem", { name: "Open", exact: true })).toBeVisible();
  await expect(fileMenu.getByRole("menuitem", { name: "Rename", exact: true })).toBeVisible();
  await expect(
    fileMenu.getByRole("menuitem", { name: "Copy relative path", exact: true }),
  ).toBeVisible();
  await expect(fileMenu.getByRole("menuitem", { name: "Delete", exact: true })).toBeVisible();
  await fileMenu.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect(file).toBeHidden();
  await openTrash(page);
  await expect(page.getByRole("button", { name: "Restore Today", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close trash" }).click();
});

test("sets and remembers a custom folder icon", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();

  await page.getByRole("button", { name: "New folder", exact: true }).click();
  const folderName = page.getByRole("textbox", { name: "Folder name" });
  await folderName.fill("Ideas");
  await folderName.press("Enter");

  const folder = page.getByRole("button", { name: "Ideas", exact: true });
  await folder.click({ button: "right" });
  const folderMenu = page.getByRole("menu", { name: "File actions" });
  await folderMenu.getByRole("menuitem", { name: "Set icon", exact: true }).click();
  const iconMenu = page.getByRole("menu", { name: "Set folder icon" });
  await iconMenu.getByRole("menuitemradio", { name: "Idea", exact: true }).click();

  await expect(folder).toHaveAttribute("data-folder-icon", "lightbulb");
  await page.reload();
  await expect(page.getByRole("button", { name: "Ideas", exact: true })).toHaveAttribute(
    "data-folder-icon",
    "lightbulb",
  );
});

test("pins folders and individual files and remembers their pins", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();

  await page.getByRole("button", { name: "New folder", exact: true }).click();
  const folderName = page.getByRole("textbox", { name: "Folder name" });
  await folderName.fill("Aardvark");
  await folderName.press("Enter");
  await expect(page.locator('[data-folder-path="Aardvark"]')).toBeVisible();
  await expect(editor).toBeEnabled();

  await page.getByRole("button", { name: "New folder", exact: true }).click();
  const pinnedFolderName = page.getByRole("textbox", { name: "Folder name" });
  await pinnedFolderName.fill("Pinned");
  await pinnedFolderName.press("Enter");
  const folder = page.locator('[data-folder-path="Pinned"]');
  await expect(folder).toBeVisible();
  await folder.click({ button: "right" });
  const folderMenu = page.getByRole("menu", { name: "File actions" });
  await folderMenu.getByRole("menuitemcheckbox", { name: "Pin folder", exact: true }).click();
  await expect(folder.locator(".folder-pin-indicator")).toBeVisible();
  await expect
    .poll(() =>
      page.locator("[data-folder-path]").evaluateAll((rows) =>
        rows
          .map((row) => row.getAttribute("data-folder-path"))
          .filter((path): path is string => path !== null)
          .filter((path) => !path.includes("/")),
      ),
    )
    .toEqual(["Pinned", "Aardvark"]);

  await folder.click({ button: "right" });
  await page
    .getByRole("menu", { name: "File actions" })
    .getByRole("menuitem", { name: "New file", exact: true })
    .click();
  const otherFileName = page.getByRole("textbox", { name: "File name" });
  await otherFileName.fill("Aardvark.md");
  await otherFileName.press("Enter");
  const otherFile = page.locator('[data-file-path="Pinned/Aardvark.md"]');
  await expect(otherFile).toBeVisible();

  await folder.click({ button: "right" });
  await page
    .getByRole("menu", { name: "File actions" })
    .getByRole("menuitem", { name: "New file", exact: true })
    .click();
  const fileName = page.getByRole("textbox", { name: "File name" });
  await fileName.fill("Reference.md");
  await fileName.press("Enter");
  const file = page.locator('[data-file-path="Pinned/Reference.md"]');
  await expect(file).toBeVisible();
  await file.click({ button: "right" });
  const fileMenu = page.getByRole("menu", { name: "File actions" });
  await fileMenu.getByRole("menuitemcheckbox", { name: "Pin file", exact: true }).click();
  await expect(file).toHaveAttribute("data-file-pinned", "true");
  await expect(file.locator(".file-pin-indicator")).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator('[data-file-path^="Pinned/"]')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-file-path"))),
    )
    .toEqual(["Pinned/Reference.md", "Pinned/Aardvark.md"]);

  await editor.fill("# Keep this file pinned");
  await page.keyboard.press("ControlOrMeta+S");
  await expect(file).toHaveAttribute("data-file-pinned", "true");

  await page.reload();
  const reloadedFolder = page.locator('[data-folder-path="Pinned"]');
  const reloadedFile = page.locator('[data-file-path="Pinned/Reference.md"]');
  await expect(reloadedFolder.locator(".folder-pin-indicator")).toBeVisible();
  await expect(reloadedFile).toHaveAttribute("data-file-pinned", "true");
  await expect(reloadedFile.locator(".file-pin-indicator")).toBeVisible();

  await reloadedFile.click({ button: "right" });
  await page
    .getByRole("menu", { name: "File actions" })
    .getByRole("menuitemcheckbox", { name: "Unpin file", exact: true })
    .click();
  await expect(reloadedFile).not.toHaveAttribute("data-file-pinned", "true");
  await expect(reloadedFile.locator(".file-pin-indicator")).toHaveCount(0);
});

// Trash lives outside the file tree and opens from the command palette.
async function openTrash(page: Page) {
  await page.getByRole("button", { name: "Open the command palette" }).click();
  await page.getByRole("option", { name: /^Open trash/ }).click();
}

test("moves deleted notes to trash, restores them, and deletes them forever", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();

  await page.getByRole("button", { name: "New file" }).click();
  const fileName = page.getByRole("textbox", { name: "File name" });
  await fileName.fill("Trashme.md");
  await fileName.press("Enter");
  const file = page.locator(".note-list").getByRole("button", { name: "Trashme", exact: true });
  await expect(file).toBeVisible();

  await editor.fill("# Trashme\n\nThis note will visit the trash.");
  await page.keyboard.press("ControlOrMeta+S");
  await expect(page.getByText("Unsaved", { exact: true })).toBeHidden();

  // Deleting moves the note to trash instead of destroying it.
  await file.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect(file).toBeHidden();
  // Workspace commands issued while another is still running are ignored.
  await expect(editor).toBeEnabled();
  await expect(page.getByRole("button", { name: "Close trash" })).toBeHidden();

  // Trash opens as its own sidebar panel with its keyboard shortcut.
  await page.keyboard.press("ControlOrMeta+g");
  await expect(page.getByRole("button", { name: "Close trash" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Restore Trashme", exact: true })).toBeVisible();

  // Restoring brings the note back to the file tree and closes the panel.
  await page.getByRole("button", { name: "Restore Trashme", exact: true }).click();
  await expect(page.getByRole("button", { name: "Close trash" })).toBeHidden();
  const restored = page.locator(".note-list").getByRole("button", { name: "Trashme", exact: true });
  await expect(restored).toHaveAttribute("aria-current", "true");
  await expectMarkdown(editor, /# Trashme/);

  // Deleting forever removes the note from the trash.
  await restored.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect(restored).toBeHidden();
  await expect(editor).toBeEnabled();
  await openTrash(page);
  await page.getByRole("button", { name: "Delete Trashme forever", exact: true }).click();
  const confirmDialog = page.getByRole("alertdialog", { name: "Delete forever?" });
  await expect(confirmDialog).toContainText("“Trashme”");
  await expect(confirmDialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirmDialog).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Delete Trashme forever", exact: true }),
  ).toBeFocused();
  await expect(editor).toBeEnabled();
  await expect(page.getByRole("button", { name: "Restore Trashme", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Delete Trashme forever", exact: true }).click();
  await page.locator(".modal-backdrop").click({ position: { x: 4, y: 4 } });
  await expect(confirmDialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Restore Trashme", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Delete Trashme forever", exact: true }).click();
  await confirmDialog.getByRole("button", { name: "Delete forever" }).click();
  await expect(page.getByRole("button", { name: "Restore Trashme", exact: true })).toBeHidden();
  await expect(page.getByText("Trash is empty")).toBeVisible();
  await expect(editor).toBeEnabled();
  await page.getByRole("button", { name: "Close trash" }).click();

  // Empty trash permanently deletes every trashed note at once.
  await page.getByRole("button", { name: "New file" }).click();
  const secondName = page.getByRole("textbox", { name: "File name" });
  await secondName.fill("Trashmetoo.md");
  await secondName.press("Enter");
  const second = page
    .locator(".note-list")
    .getByRole("button", { name: "Trashmetoo", exact: true });
  await expect(second).toBeVisible();
  await second.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect(second).toBeHidden();
  await expect(editor).toBeEnabled();
  await openTrash(page);
  await page.getByRole("button", { name: "Empty trash", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "Empty trash?" })
    .getByRole("button", { name: "Empty trash" })
    .click();
  await expect(page.getByText("Trash is empty")).toBeVisible();
});

test("deletes one image from the attachments folder without deleting its sibling", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();

  await page.evaluate(() => {
    const bytes = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
      ),
      (character) => character.charCodeAt(0),
    );
    const transfer = new DataTransfer();
    for (const name of ["keep.png", "trash.png"]) {
      transfer.items.add(new File([bytes], name, { type: "image/png" }));
    }
    const input = document.querySelectorAll<HTMLInputElement>(
      'input.transfer-input[type="file"]',
    )[1];
    if (!input) throw new Error("attachment input was not found");
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });

  const kept = page.locator('.attachment-row[data-attachment-path="attachments/keep.png"]');
  const trashed = page.locator('.attachment-row[data-attachment-path="attachments/trash.png"]');
  await expect(kept).toBeVisible();
  await expect(trashed).toBeVisible();

  await kept.click();
  const preview = page.getByRole("dialog", { name: "keep.png" });
  await expect(preview).toBeVisible();
  await expect(preview.locator("img")).toHaveAttribute("src", /^blob:/);
  await page.getByRole("button", { name: "Close image preview" }).click();
  await expect(preview).toBeHidden();

  await trashed.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "File actions" });
  await expect(menu.getByRole("menuitem", { name: "Open in new tab", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Delete", exact: true })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Delete", exact: true }).click();

  await expect(trashed).toBeHidden();
  await expect(kept).toBeVisible();

  await kept.click();
  const keptPreview = page.getByRole("dialog", { name: "keep.png" });
  await expect(keptPreview).toBeVisible();
  await keptPreview.getByRole("button", { name: "Delete keep.png", exact: true }).click();
  await expect(keptPreview).toBeHidden();
  await expect(kept).toBeHidden();
});

test("stores pasted images in the attachments folder with GitHub-style links", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();
  await editor.fill("# Photos\n\n");
  await editor.focus();
  await page.evaluate(() => {
    const bytes = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
      ),
      (character) => character.charCodeAt(0),
    );
    const file = new File([bytes], "image.png", { type: "image/png" });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const target = document.querySelector<HTMLElement>('[aria-label="Markdown editor"]')!;
    target.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
    );
  });

  await expectMarkdown(
    editor,
    /!\[image-\d{8}-\d{6}\.png\]\(attachments\/image-\d{8}-\d{6}\.png\)$/,
  );
  await expect(page.locator(".rendered-pane img[src^='blob:']")).toHaveCount(1);
  await expect(page.locator(".attachment-folder-row")).toHaveText("attachments");
  await expect(page.locator(".attachment-folder-row")).toHaveAttribute(
    "data-folder-icon",
    "paperclip",
  );
  await editor.press("ControlOrMeta+S");
  await expect(page.getByText("Unsaved", { exact: true })).toBeHidden();
  await expect(page.getByText("Saving…", { exact: true })).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          new Promise<string[]>((resolve, reject) => {
            const request = indexedDB.open("onyx-vault");
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const database = request.result;
              const read = database
                .transaction("noteContents", "readonly")
                .objectStore("noteContents")
                .getAll();
              read.onerror = () => reject(read.error);
              read.onsuccess = () => {
                database.close();
                resolve(read.result.map((record: { markdown: string }) => record.markdown));
              };
            };
          }),
      ),
    )
    .toEqual(expect.arrayContaining([expect.stringContaining("# Photos")]));

  await page.reload();
  await expect(editor).toBeEnabled();
  await expectMarkdown(
    editor,
    /!\[image-\d{8}-\d{6}\.png\]\(attachments\/image-\d{8}-\d{6}\.png\)$/,
  );
  await expect(page.locator(".attachment-folder-row")).toHaveText("attachments");
  await expect(page.locator(".attachment-folder-row")).toHaveAttribute(
    "data-folder-icon",
    "paperclip",
  );

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Folder", { exact: true }).fill("media");
  await page.getByRole("button", { name: "Rename" }).click();
  await expectMarkdown(editor, /\]\(media\/image-\d{8}-\d{6}\.png\)$/);
  await page.getByLabel("Hide the attachments folder in the sidebar").check();
  await page.keyboard.press("Escape");
  await expect(page.locator(".attachment-folder-row")).toHaveCount(0);
});

test("keeps a rejected name available for correction", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  const newFolder = page.getByRole("button", { name: "New folder", exact: true });
  await newFolder.click();
  const name = page.getByRole("textbox", { name: "Folder name" });
  await name.fill("Plans");
  await name.press("Enter");
  await expect(page.locator('[data-folder-path="Plans"]')).toBeVisible();
  await expect(name).toHaveCount(0);
  await newFolder.click();
  await name.fill("Plans");
  await name.press("Enter");
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(name).toHaveValue("Plans");
  await name.fill("Ideas");
  await name.press("Enter");
  await expect(page.locator('[data-folder-path="Ideas"]')).toBeVisible();
  await expect(name).toHaveCount(0);
});

test("does not purge a newer trash incarnation after confirmation in another tab", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();
  await page.getByRole("button", { name: "New file", exact: true }).click();
  const name = page.getByRole("textbox", { name: "File name" });
  await name.fill("Victim.md");
  await name.press("Enter");
  await expectMarkdown(editor, "");
  await page.locator('[data-file-path="Victim.md"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect(page.locator('[data-file-path="Victim.md"]')).toHaveCount(0);
  // Workspace commands issued while another is still running are ignored.
  await expect(editor).toBeEnabled();
  await openTrash(page);
  await page.getByRole("button", { name: "Delete Victim forever", exact: true }).click();
  const confirmation = page.getByRole("alertdialog", { name: "Delete forever?" });
  await expect(confirmation).toBeVisible();
  const other = await context.newPage();
  await other.goto("/");
  await expect(other.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  await openTrash(other);
  await other.getByRole("button", { name: "Restore Victim", exact: true }).click();
  await other.getByRole("textbox", { name: "Markdown editor" }).fill("# New incarnation");
  await other.keyboard.press("ControlOrMeta+S");
  await expect(other.locator('[data-file-path="Victim.md"]')).toBeVisible();
  await other.locator('[data-file-path="Victim.md"]').click({ button: "right" });
  await other.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect(other.locator('[data-file-path="Victim.md"]')).toHaveCount(0);
  await page.bringToFront();
  await confirmation.getByRole("button", { name: "Delete forever", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Restore New incarnation", exact: true }),
  ).toBeVisible();
  await expect(editor).toBeEnabled();
  await page.getByRole("button", { name: "Restore New incarnation", exact: true }).click();
  await expectMarkdown(editor, "# New incarnation");
  await other.close();
});

test("creates from a template and opens a configurable daily note without replacing edits", async ({
  page,
}) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();
  await page.clock.setFixedTime(new Date(2026, 10, 14, 9, 5));
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  const folder = page.getByRole("textbox", { name: "Folder name" });
  await folder.fill("Templates");
  await folder.press("Enter");
  await page.getByRole("button", { name: "Templates", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "New file", exact: true }).click();
  const name = page.getByRole("textbox", { name: "File name" });
  await name.fill("Meeting.md");
  await name.press("Enter");
  await editor.fill("# {{title}}\n\n{{date}} at {{time}}\n\n## Agenda");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByPlaceholder("Search notes or commands…").fill("New note from template");
  await page.getByRole("option", { name: /New note from template/ }).click();
  const dialog = page.getByRole("dialog", { name: "New note from template" });
  await dialog
    .getByLabel("Template", { exact: true })
    .selectOption({ label: "Templates/Meeting.md" });
  await dialog.getByLabel("New note path").fill("Projects/Review.md");
  await page.locator(".modal-backdrop").click({ position: { x: 4, y: 4 } });
  await expect(dialog.getByLabel("New note path")).toHaveValue("Projects/Review.md");
  await dialog.getByRole("button", { name: "Create from template" }).click();
  await expect(dialog).toBeHidden();
  await expectMarkdown(editor, "# Review\n\n2026-11-14 at 09:05\n\n## Agenda");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Daily notes folder", { exact: true }).fill("Journal");
  await page.getByLabel("Daily note template", { exact: true }).fill("Templates/Meeting.md");
  await page.getByRole("button", { name: "Save note creation preferences" }).click();
  await expect(page.getByText("Note creation preferences saved.")).toBeVisible();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.keyboard.press("ControlOrMeta+Shift+d");
  await expectMarkdown(editor, "# 2026-11-14\n\n2026-11-14 at 09:05\n\n## Agenda");
  await expect(page.locator('[data-file-path="Journal/2026-11-14.md"]')).toHaveAttribute(
    "aria-current",
    "true",
  );
  await editor.fill("# Kept daily entry");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByPlaceholder("Search notes or commands…").fill("Open today's daily note");
  await page.getByRole("option", { name: /Open today's daily note/ }).click();
  await expectMarkdown(editor, "# Kept daily entry");
  await expect(page.getByRole("button", { name: /Saved locally/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+Shift+d");
  await expectMarkdown(
    page.getByRole("textbox", { name: "Markdown editor" }),
    "# Kept daily entry",
  );
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Daily notes folder", { exact: true })).toHaveValue("Journal");
});

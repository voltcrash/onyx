import {
  blockNextVaultWrite,
  expect,
  expectMarkdown,
  releaseVaultWrite,
  test,
  waitForBlockedVaultWrite,
} from "./helpers.ts";

test("highlights Markdown source without violating CSP and maintains contrast", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const violations: string[] = [];
    Object.defineProperty(window, "onyxCspViolations", { value: violations });
    document.addEventListener("securitypolicyviolation", (event) => {
      violations.push(event.effectiveDirective);
    });
  });
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();
  await editor.fill(
    "# Heading\n\n**Bold** and _italic_ with [a link](https://example.com), `inline code`, ~~deleted~~.\n\n- List item\n\n```js\nconst x = 1\n```",
  );
  await expect(editor.locator(".md-heading")).toContainText(["# ", "Heading"]);
  await expect(editor.locator(".md-strong").filter({ hasText: "Bold" })).toBeVisible();
  await expect(editor.locator(".md-strikethrough").filter({ hasText: "deleted" })).toBeVisible();
  await expect(editor).toHaveCSS("white-space", /pre-wrap|break-spaces/);
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "onyxCspViolations")))
    .toEqual([]);

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const ratios = await editor.evaluate((element) => {
      const background = getComputedStyle(
        document.querySelector(".rendered-pane")!,
      ).backgroundColor;
      const luminance = (color: string) => {
        const [r, g, b] = color
          .match(/\d+/g)!
          .slice(0, 3)
          .map(Number)
          .map((n) => n / 255)
          .map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const bg = luminance(background);
      return [...element.querySelectorAll(".md-code, .md-list, .md-mark")].map((token) => {
        const fg = luminance(getComputedStyle(token).color);
        return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
      });
    });
    expect(ratios.length).toBeGreaterThan(3);
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
  }
});

for (const { device, width, top, side, bottom } of [
  { device: "desktop", width: 1440, top: 52, side: 72, bottom: 60 },
  { device: "mobile", width: 390, top: 28, side: 52, bottom: 70 },
]) {
  test(`preserves source pane typography, margins, and single-line caret on ${device}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    const editor = page.getByRole("textbox", { name: "Markdown editor" });
    await expect(editor).toBeEnabled();

    const scroller = page.locator(".source-editor .cm-scroller");
    await expect(scroller).toHaveCSS("font-family", /^"Fira Code Variable"/);
    const { fontSize, lineHeight } = await scroller.evaluate((element) => {
      const style = getComputedStyle(element);
      return { fontSize: parseFloat(style.fontSize), lineHeight: parseFloat(style.lineHeight) };
    });
    expect(lineHeight / fontSize).toBeCloseTo(1.78, 2);

    await editor.fill("# Spacing\n\nRoom to write.");
    await expect(editor).toHaveCSS("padding", `${top}px ${side}px ${bottom}px`);
    const offsets = await editor
      .locator(".cm-line")
      .first()
      .evaluate((line) => {
        const scrollerBounds = line.closest(".cm-scroller")!.getBoundingClientRect();
        const bounds = line.getBoundingClientRect();
        return { top: bounds.top - scrollerBounds.top, left: bounds.left - scrollerBounds.left };
      });
    expect(offsets.top).toBeCloseTo(top, 0);
    expect(offsets.left).toBeCloseTo(side, 0);
    await expect(editor.locator(".cm-line").first()).toHaveCSS("padding", "0px");

    await editor.fill("");
    await expect(editor).toBeFocused();
    const placeholder = editor.locator(".cm-placeholder");
    await expect(placeholder).toBeVisible();

    const expectLineSizedFragments = async () => {
      // An inline block makes Chromium's native caret span the entire multiline placeholder.
      await expect
        .poll(() =>
          placeholder.evaluate((element) => {
            const lh = parseFloat(getComputedStyle(element).lineHeight);
            return Math.max(...Array.from(element.getClientRects(), (rect) => rect.height)) / lh;
          }),
        )
        .toBeLessThanOrEqual(1);
    };
    await expectLineSizedFragments();

    await editor.press("a");
    await expectMarkdown(editor, "a");
    await expect(placeholder).toHaveCount(0);
    await editor.press("Backspace");
    await expectMarkdown(editor, "");
    await expect(placeholder).toBeVisible();
    await expectLineSizedFragments();
  });
}

test("undoes formatting and browser edits and clears history when switching notes", async ({
  page,
  editor,
}) => {
  await editor.fill("Original");
  await editor.press("ControlOrMeta+a");
  await editor.press("ControlOrMeta+b");
  await expectMarkdown(editor, "**Original**");
  await editor.press("ControlOrMeta+z");
  await expectMarkdown(editor, "Original");
  await editor.press("ControlOrMeta+Shift+z");
  await expectMarkdown(editor, "**Original**");
  await editor.evaluate((element) =>
    element.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "historyUndo",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await expectMarkdown(editor, "Original");
  await editor.evaluate((element) =>
    element.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "historyRedo",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await expectMarkdown(editor, "**Original**");

  await page.getByRole("button", { name: "New file" }).click();
  const name = page.getByRole("textbox", { name: "File name" });
  await name.fill("fresh.md");
  await name.press("Enter");
  await expectMarkdown(editor, "");
  await editor.fill("Fresh");
  await editor.press("ControlOrMeta+z");
  await expectMarkdown(editor, "");
  await editor.press("ControlOrMeta+z");
  await expectMarkdown(editor, "");
});

test("preserves the whole note while rendering only nearby source lines", async ({
  page,
  editor,
}) => {
  const contents = Array.from({ length: 1000 }, (_, index) => "Paragraph " + index + ".").join(
    "\n\n",
  );
  // Pasting is instant, while `fill` spends seconds typing this many lines.
  await editor.press("ControlOrMeta+a");
  await editor.evaluate((element, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    element.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  }, contents);
  await expectMarkdown(editor, contents);
  await expect.poll(() => editor.locator(".cm-line").count()).toBeLessThan(200);
  await editor.press("ControlOrMeta+End");
  await page.keyboard.type("\nEnd of note.");
  await expectMarkdown(editor, contents + "\nEnd of note.");
  await page.keyboard.press("ControlOrMeta+s");
  await expect
    .poll(() =>
      page.evaluate(async (expected) => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open("onyx-vault");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          return await new Promise<boolean>((resolve, reject) => {
            const request = database
              .transaction("noteContents")
              .objectStore("noteContents")
              .getAll();
            request.onsuccess = () =>
              resolve(
                request.result.some((note: { markdown: string }) => note.markdown === expected),
              );
            request.onerror = () => reject(request.error);
          });
        } finally {
          database.close();
        }
      }, contents + "\nEnd of note."),
    )
    .toBe(true);
  await page.reload();
  await expectMarkdown(editor, contents + "\nEnd of note.");
});

test("blocks keyboard and paste edits while an import is running", async ({ page, editor }) => {
  await editor.fill("# Before import");
  await editor.press("ControlOrMeta+s");
  await expect(
    page.locator(".note-list").getByRole("button", { name: "Before import", exact: true }),
  ).toBeVisible();
  await blockNextVaultWrite(page);
  await page.locator('input[type="file"][webkitdirectory]').evaluate((element) => {
    const transfer = new DataTransfer();
    const file = new File(["# Imported"], "imported.md", { type: "text/markdown" });
    Object.defineProperty(file, "webkitRelativePath", { value: "import/imported.md" });
    transfer.items.add(file);
    (element as HTMLInputElement).files = transfer.files;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await waitForBlockedVaultWrite(page);
  await expect(editor).toBeDisabled();
  await editor.dispatchEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  await editor.dispatchEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  await editor.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", "Unexpected paste");
    element.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
    );
  });
  await expectMarkdown(editor, "# Before import");
  await releaseVaultWrite(page);
  await expect(editor).toBeEnabled();
  await expectMarkdown(editor, "# Imported");
});

test("navigates relative notes with browser history and rendered fragments", async ({
  page,
  editor,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  const createNote = async (name: string, contents: string): Promise<void> => {
    await page.getByRole("button", { name: "New file" }).click();
    const fileName = page.getByRole("textbox", { name: "File name" });
    await fileName.fill(name);
    await fileName.press("Enter");
    await editor.fill(contents);
    await page.keyboard.press("ControlOrMeta+S");
    await expect(page.getByText("Unsaved", { exact: true })).toBeHidden();
    await expect(page.getByText("Saving…", { exact: true })).toBeHidden();
  };

  const destination = [
    "# Note C",
    "",
    ...Array.from({ length: 30 }, (_, index) => `Filler paragraph ${index + 1}.`),
    "",
    "## target heading",
    "",
    "C target content.",
    "",
    "## target heading",
    "",
    "C duplicate content.",
  ].join("\n");
  await createNote(
    "note-a.md",
    "# Note A\n\n[A to B](note-b.md)\n\n[A to C](note-c.md#target%20heading)\n\n[Missing](missing.md)\n\n[Malformed](bad%ZZ.md)",
  );
  await createNote("note-b.md", "# Note B\n\n[B to C](note-c.md)");
  await createNote("note-c.md", destination);

  await page.locator(".note-list").getByRole("button", { name: "Note A", exact: true }).click();
  await expectMarkdown(editor, /# Note A/);
  const relativeLink = page.getByRole("link", { name: "A to B", exact: true });
  for (const modifiers of [["Control"], ["Shift"], ["Alt"]] as const) {
    await relativeLink.click({ modifiers: [...modifiers] });
    await expectMarkdown(editor, /# Note A/);
  }
  await relativeLink.click({ button: "middle" });
  await expectMarkdown(editor, /# Note A/);
  const startingHistoryLength = await page.evaluate(() => history.length);
  const startingUrl = page.url();

  await page.getByRole("link", { name: "A to B", exact: true }).click();
  await expectMarkdown(editor, /# Note B/);
  await expect(page.locator(".rendered-pane article")).toContainText("B to C");
  expect(await page.evaluate(() => history.length)).toBe(startingHistoryLength + 1);

  await page.getByRole("link", { name: "B to C", exact: true }).click();
  await expectMarkdown(editor, /# Note C/);
  await expect(page.locator(".rendered-pane article")).toContainText("C target content.");
  expect(await page.evaluate(() => history.length)).toBe(startingHistoryLength + 2);

  await page.evaluate(() => history.back());
  await expectMarkdown(editor, /# Note B/);
  await expect(page.locator(".rendered-pane article")).toContainText("B to C");
  await page.evaluate(() => history.back());
  await expectMarkdown(editor, /# Note A/);
  await expect(page.locator(".rendered-pane article")).toContainText("A to C");
  expect(await page.evaluate(() => history.length)).toBe(startingHistoryLength + 2);

  await page.evaluate(() => history.forward());
  await expectMarkdown(editor, /# Note B/);
  await page.evaluate(() => history.forward());
  await expectMarkdown(editor, /# Note C/);
  expect(page.url()).toBe(startingUrl);
  expect(await page.evaluate(() => history.length)).toBe(startingHistoryLength + 2);

  await page.evaluate(() => history.back());
  await expectMarkdown(editor, /# Note B/);
  await page.evaluate(() => history.back());
  await expectMarkdown(editor, /# Note A/);
  const missingLinkHistoryLength = await page.evaluate(() => history.length);
  await page.getByRole("link", { name: "Missing", exact: true }).click();
  await expectMarkdown(editor, /# Note A/);
  expect(page.url()).toBe(startingUrl);
  expect(await page.evaluate(() => history.length)).toBe(missingLinkHistoryLength);
  const malformedLink = page.getByRole("link", { name: "Malformed", exact: true });
  await malformedLink.hover();
  await malformedLink.click();
  await expectMarkdown(editor, /# Note A/);
  expect(await page.evaluate(() => history.length)).toBe(missingLinkHistoryLength);
  expect(pageErrors.filter((message) => message.includes("URI malformed"))).toEqual([]);

  await page.getByRole("link", { name: "A to C", exact: true }).click();
  await expectMarkdown(editor, /# Note C/);
  const firstTarget = page.locator(".rendered-pane #user-content-target-heading").first();
  await expect(firstTarget).toBeVisible();
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const pane = document.querySelector<HTMLElement>(".rendered-pane");
          const target = document.querySelector<HTMLElement>(
            ".rendered-pane #user-content-target-heading",
          );
          if (!pane || !target) return false;
          const paneBounds = pane.getBoundingClientRect();
          const targetBounds = target.getBoundingClientRect();
          return targetBounds.top >= paneBounds.top && targetBounds.bottom <= paneBounds.bottom;
        }),
      { message: "the destination fragment is visible after the full renderer commits" },
    )
    .toBe(true);
});

test("handles list continuation, indentation, checkboxes, wrapping, and front matter titles", async ({
  page,
  editor,
}) => {
  await editor.fill("---\ntitle: Metadata title\n---\n\n# Rendered title");
  await expect(page.getByRole("button", { name: "Rendered title", exact: true })).toBeVisible();
  await expect(page.locator(".rendered-pane h1")).toHaveText("Rendered title");

  await editor.fill("- first");
  await editor.press("End");
  await editor.press("Enter");
  await expectMarkdown(editor, "- first\n- ");
  await editor.press("Enter");
  await expectMarkdown(editor, "- first\n");

  await editor.fill("- [x] Done");
  await editor.press("End");
  await editor.press("Enter");
  await expectMarkdown(editor, "- [x] Done\n- [ ] ");

  await editor.fill("1. First");
  await editor.press("End");
  await editor.press("Enter");
  await expectMarkdown(editor, "1. First\n2. ");

  await editor.fill("1. one\n2. two");
  await editor.press("ArrowUp");
  await editor.press("Enter");
  await expectMarkdown(editor, "1. one\n2. \n3. two");

  // Splitting mid-line leaves the caret after the new marker.
  await editor.fill("- abc");
  await editor.press("Home");
  await editor.press("ArrowRight");
  await editor.press("ArrowRight");
  await editor.press("Enter");
  await expectMarkdown(editor, "- \n- abc");
  await page.keyboard.type("X");
  await expectMarkdown(editor, "- \n- Xabc");

  await editor.fill("- ");
  await editor.press("End");
  await editor.press("Enter");
  await expectMarkdown(editor, "");

  await editor.fill("- a");
  await editor.press("End");
  await editor.press("Tab");
  await expectMarkdown(editor, "  - a");
  await editor.press("Shift+Tab");
  await expectMarkdown(editor, "- a");

  await editor.fill("- a\n- b");
  await editor.press("ControlOrMeta+a");
  await editor.press("Tab");
  await expectMarkdown(editor, "  - a\n  - b");
  await editor.press("Shift+Tab");
  await expectMarkdown(editor, "- a\n- b");

  await editor.fill("- [ ] Buy milk");
  await editor.press("End");
  await editor.press("Alt+Enter");
  await expectMarkdown(editor, "- [x] Buy milk");
  await editor.press("Alt+Enter");
  await expectMarkdown(editor, "- [ ] Buy milk");

  await editor.fill("- Buy milk");
  await editor.press("End");
  await editor.press("Alt+Enter");
  await expectMarkdown(editor, "- [ ] Buy milk");

  await editor.fill("Buy milk");
  await editor.press("ControlOrMeta+a");
  await editor.press("(");
  await expectMarkdown(editor, "(Buy milk)");

  await editor.fill("Buy milk");
  await editor.press("ControlOrMeta+a");
  await editor.press("*");
  await expectMarkdown(editor, "*Buy milk*");
});

test("moves focus out of the editor with Escape then Tab", async ({ page, editor }) => {
  await expect(editor).toHaveAccessibleDescription(/Press Escape, then Tab/);

  await editor.fill("- a");
  await editor.press("End");
  await editor.press("Escape");
  await editor.press("x");
  await editor.press("Tab");
  await expectMarkdown(editor, "  - ax");
  await expect(editor).toBeFocused();

  await editor.press("Escape");
  await page.keyboard.press("Tab");
  await expect(editor).not.toBeFocused();
  await expect(page.locator(".cm-editor :focus")).toHaveCount(0);
  await expectMarkdown(editor, "  - ax");

  await editor.click();
  await editor.press("Escape");
  await page.keyboard.press("Shift+Tab");
  await expect(editor).not.toBeFocused();
  await expectMarkdown(editor, "  - ax");
});

test("pastes a link over selected text", async ({ page, context, editor }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await editor.fill("the guide");
  await editor.press("ControlOrMeta+a");
  await page.evaluate((url) => navigator.clipboard.writeText(url), "https://example.com/guide");
  await editor.press("ControlOrMeta+v");
  await expectMarkdown(editor, "[the guide](https://example.com/guide)");
});

test("groups typing, restores selection on undo, and does not undo external replacements", async ({
  page,
  editor,
}) => {
  await editor.fill("word");
  await editor.evaluate((element) => Reflect.get(element, "markdownEditor").resetHistory());
  await editor.press("End");
  await page.keyboard.type(" typed");
  await editor.press("ControlOrMeta+z");
  await expectMarkdown(editor, "word");
  await editor.press("ControlOrMeta+Shift+z");
  await expectMarkdown(editor, "word typed");
  await editor.press("ControlOrMeta+a");
  await editor.press("ControlOrMeta+b");
  await editor.press("ControlOrMeta+z");
  await expectMarkdown(editor, "word typed");
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toBe("word typed");
  await editor.press("(");
  await expectMarkdown(editor, "(word typed)");
  await editor.press("ControlOrMeta+z");
  await expectMarkdown(editor, "word typed");
  await editor.press("ControlOrMeta+Shift+z");
  await expectMarkdown(editor, "(word typed)");

  await editor.fill("Local edit");
  await editor.evaluate((element) => {
    const instance = Reflect.get(element, "markdownEditor");
    instance.value = "External update";
    instance.undo();
    if (instance.value !== "External update") throw new Error("External update was undone");
    instance.edit("External update plus edit");
    instance.undo();
    if (instance.value !== "External update") throw new Error("Local undo crossed external update");
    instance.undo();
    if (instance.value !== "External update") throw new Error("Old history survived");
  });
});

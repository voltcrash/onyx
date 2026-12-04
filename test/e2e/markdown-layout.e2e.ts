import { expect, test } from "@playwright/test";

test("lays out links, nested tasks, math and code without stray scrollbars", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();
  await editor.fill(
    '# Layout\n\n[External](https://example.com)\n\n- [x] Parent\n  - [ ] Child\n\n$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$\n\n```ts\nconst long = "' +
      "word".repeat(80) +
      '";\n```',
  );
  const article = page.locator(".rendered-pane article");
  await expect(article.locator("math")).toHaveCount(1);
  await expect(article.locator('a[href="https://example.com"]')).toHaveCSS(
    "text-decoration-line",
    "underline",
  );
  const math = article.locator(".katex");
  await expect(math).toHaveCSS("overflow-y", "hidden");
  await expect
    .poll(() => math.evaluate((element) => element.scrollHeight <= element.clientHeight))
    .toBe(true);
  await expect
    .poll(async () => {
      const tasks = await article
        .locator("input")
        .evaluateAll((inputs) => inputs.map((input) => input.getBoundingClientRect().x));
      return tasks.length >= 2 ? tasks[1]! - tasks[0]! : 0;
    })
    .toBeGreaterThanOrEqual(16);
  await expect(article.locator("pre")).toHaveCSS("color-scheme", "dark");
  await expect(article.locator("pre code")).toHaveCSS("overflow-x", "visible");
  await expect
    .poll(() =>
      article.locator("pre").evaluate((element) => element.scrollWidth > element.clientWidth),
    )
    .toBe(true);
});

test("aligns the wrapped lines of a task item with its text", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();
  const long = "Wrap this task item onto more lines ".repeat(4);
  await editor.fill(`- [ ] ${long}\n  - [ ] ${long}\n\n- [ ] Loose\n\n- [ ] ${long}`);

  const items = page.locator(".rendered-pane li.task-list-item");
  // Wait for the full renderer's nested task item, not the welcome note's four flat task items.
  await expect(page.locator(".rendered-pane ul ul li.task-list-item")).toHaveCount(1);
  await expect(items).toHaveCount(4);
  await expect(items.first()).toContainText("Wrap this task item");
  await expect
    .poll(async () => {
      const layouts = await items.evaluateAll((elements) =>
        elements.map((item) => {
          const checkbox = item.querySelector("input");
          const text = checkbox?.parentElement
            ? [...checkbox.parentElement.childNodes].find(
                (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
              )
            : undefined;
          if (!checkbox || !text?.textContent) return null;
          const range = document.createRange();
          range.setStart(text, text.textContent.search(/\S/));
          range.setEnd(text, text.textContent.trimEnd().length);
          const lefts = [...range.getClientRects()].map((rect) => rect.left);
          if (lefts.length === 0) return null;
          return {
            lines: lefts.length,
            spread: Math.max(...lefts) - Math.min(...lefts),
            gap: lefts[0]! - checkbox.getBoundingClientRect().right,
          };
        }),
      );
      return [layouts[0], layouts[1], layouts[3]].every(
        (layout) => layout !== null && layout.lines > 1 && layout.spread <= 1 && layout.gap >= 6,
      );
    })
    .toBe(true);
});

test("left-aligns wrapped outline entries", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(editor).toBeEnabled();
  await editor.fill(`# ${"A long heading that wraps in the outline ".repeat(3)}\n\n## Short`);
  await page.locator(".note-outline summary").click();

  const entry = page.getByRole("navigation", { name: "Outline" }).getByRole("button").first();
  await expect(entry).toContainText("A long heading that wraps in the outline");
  await expect
    .poll(async () => {
      const lefts = await entry.evaluate((button) => {
        const range = document.createRange();
        range.selectNodeContents(button);
        return [...range.getClientRects()].map((rect) => rect.left);
      });
      return lefts.length > 1 && Math.max(...lefts) - Math.min(...lefts) <= 1;
    })
    .toBe(true);
});

import { expect, test } from "./helpers.ts";

const smokeFixture =
  "# Stable preview\n\n| A | B |\n| - | - |\n| one | two |\n\n$E=mc^2$\n\n> [!NOTE]\n> Keep this callout.\n\n```ts\nconst x = 1;\n```\n\nFootnote[^1].\n\n[^1]: Detail\n\n![local](attachments/picture.png)\n\nThe end. ";

test("retains full blocks and DOM while typing, then shows the latest edit", async ({
  page,
  editor,
}) => {
  await editor.fill(smokeFixture);
  await expect(page.locator(".rendered-pane .footnotes")).toHaveCount(1);
  await editor.press("ControlOrMeta+End");
  await page.evaluate(() => {
    const article = document.querySelector(".rendered-pane article")!;
    const selectors = ["table", ".katex", ".callout", ".footnotes", "pre code.hljs", "img"];
    const originals = selectors.map((selector) => article.querySelector(selector));
    const failures: string[] = [];
    const observer = new MutationObserver(() => {
      selectors.forEach((selector, index) => {
        if (article.querySelector(selector) !== originals[index]) failures.push(selector);
      });
    });
    observer.observe(article, { childList: true, subtree: true });
    Reflect.set(window, "previewProbe", { failures, observer });
  });
  await page.keyboard.type("Latest text stays visible.", { delay: 25 });
  await expect(page.locator(".rendered-pane article")).toContainText("Latest text stays visible.");
  expect(
    await page.evaluate(() => {
      const probe = Reflect.get(window, "previewProbe");
      probe.observer.disconnect();
      return probe.failures;
    }),
  ).toEqual([]);
});

test("toggles formatting shortcuts and pastes literal link labels", async ({ page, editor }) => {
  await editor.fill("three");
  await editor.press("ControlOrMeta+A");
  for (const key of ["b", "i", "b", "i"]) {
    await editor.press(`ControlOrMeta+${key}`);
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
  }
  await expect
    .poll(() => editor.evaluate((element) => Reflect.get(element, "markdownEditor").value))
    .toBe("three");
  await editor.fill("a]b");
  await editor.press("ControlOrMeta+A");
  await editor.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "https://example.com/a)b");
    element.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
    );
  });
  const link = page.locator('.rendered-pane a[href="https://example.com/a%29b"]');
  await expect(link).toHaveText("a]b");
});

test("lays out links, nested tasks, math and code without stray scrollbars", async ({
  page,
  editor,
}) => {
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

test("aligns wrapped task lines and wrapped outline entries", async ({ page, editor }) => {
  const long = "Wrap this task item onto more lines ".repeat(4);
  await editor.fill(
    `# ${"A long heading that wraps in the outline ".repeat(3)}\n\n## Short\n\n- [ ] ${long}\n  - [ ] ${long}\n\n- [ ] Loose\n\n- [ ] ${long}`,
  );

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

test("lays out long words, wide tables, and wrapped inline code on mobile", async ({
  page,
  editor,
}) => {
  await editor.fill(
    "## " +
      "VeryLongHeading".repeat(10) +
      "\n\n1. " +
      "LongListWord".repeat(20) +
      "\n\n" +
      "| Column one | Column two | Column three | Column four | Column five |\n" +
      "| --- | --- | --- | --- | --- |\n" +
      "| Some cell content | More cell content here | Even more content | And yet more | Last one here |\n\n" +
      "Run the command `pnpm dlx some-very-long-package-name --with-a-flag` before you continue.",
  );
  await expect(page.locator(".rendered-pane h2")).toHaveCount(1);
  await expect(page.locator(".rendered-pane table th")).toHaveCount(5);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await editor.evaluate((element) => parseFloat(getComputedStyle(element).paddingRight)),
  ).toBeGreaterThanOrEqual(50);

  await page.getByRole("button", { name: "Show the rendered pane" }).click();
  expect(
    await page
      .locator(".rendered-pane")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  expect(
    await page
      .locator(".rendered-pane article")
      .evaluate((element) => parseFloat(getComputedStyle(element).paddingLeft)),
  ).toBeGreaterThanOrEqual(50);

  const table = page.locator(".rendered-pane table");
  const layout = await table.evaluate((element) => {
    const splitWords: string[] = [];
    for (const header of element.querySelectorAll("th")) {
      const text = header.firstChild!;
      for (const match of text.textContent!.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(text, match.index);
        range.setEnd(text, match.index + match[0].length);
        if (range.getClientRects().length > 1) splitWords.push(match[0]);
      }
    }
    return { scrolls: element.scrollWidth > element.clientWidth, splitWords };
  });
  expect(layout).toEqual({ scrolls: true, splitWords: [] });

  const code = page.locator(".rendered-pane p code");
  expect(await code.evaluate((element) => element.getClientRects().length)).toBeGreaterThan(1);
  await expect(code).toHaveCSS("box-decoration-break", "clone");
});

test.describe("lagging preview worker", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const addListener = Reflect.get(
        Worker.prototype,
        "addEventListener",
      ) as typeof Worker.prototype.addEventListener;
      Object.defineProperty(Worker.prototype, "addEventListener", {
        value(type: string, listener: EventListener, options?: AddEventListenerOptions) {
          return addListener.call(
            this,
            type,
            type === "message"
              ? (event: Event) => {
                  const deliver = () => listener.call(this, event);
                  if (
                    event instanceof MessageEvent &&
                    event.data.blocks?.some((block: { html: string }) =>
                      block.html.includes("Transient edit"),
                    )
                  ) {
                    Reflect.set(window, "deliverTransientPreview", deliver);
                  } else {
                    setTimeout(deliver, 150);
                  }
                }
              : listener,
            options,
          );
        },
      });
    });
  });

  test("keeps the displayed preview when an edit is undone before the worker answers", async ({
    page,
    editor,
  }) => {
    await editor.fill("# Original\n\n| A | B |\n| - | - |\n| one | two |");
    const preview = page.locator(".rendered-pane article");
    await expect(preview.locator("table")).toHaveCount(1);

    await editor.fill("# Transient edit");
    await expect
      .poll(() => page.evaluate(() => typeof Reflect.get(window, "deliverTransientPreview")))
      .toBe("function");
    await editor.press("ControlOrMeta+z");
    await expect(editor).toContainText("Original");
    await page.evaluate(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      Reflect.get(window, "deliverTransientPreview")();
    });
    await expect(preview.locator("h1")).toHaveText("Original");
    await expect(preview.locator("table")).toHaveCount(1);
  });

  test("shows progress before sustained typing ends when worker results lag behind input", async ({
    page,
    editor,
  }) => {
    await editor.fill("# Progress\n\nStart ");
    const article = page.locator(".rendered-pane article");
    await expect(article).toContainText("Start");
    await editor.press("ControlOrMeta+End");
    let finished = false;
    await Promise.all([
      page.keyboard.type("abcdefghijklmnopqrstuvwxyz".repeat(2), { delay: 30 }).then(() => {
        finished = true;
      }),
      (async () => {
        await expect(article).toContainText("Start abc");
        expect(finished).toBe(false);
      })(),
    ]);
    await expect(article).toContainText("abcdefghijklmnopqrstuvwxyz".repeat(2));
  });

  test("opens a note with its prepared full preview without a lite-render flash", async ({
    page,
    editor,
  }) => {
    await editor.fill("# First\n\n| A | B |\n| - | - |\n| one | two |");
    await editor.press("ControlOrMeta+s");
    await expect(page.locator(".rendered-pane table")).toHaveCount(1);
    await page.getByRole("button", { name: "New file", exact: true }).click();
    const name = page.getByRole("textbox", { name: "File name" });
    await name.fill("second.md");
    await name.press("Enter");
    await editor.fill("# Second\n\nOther content.");
    await expect(page.locator(".rendered-pane h1")).toHaveText("Second");
    await page.evaluate(() => {
      const article = document.querySelector(".rendered-pane article")!;
      const failures: string[] = [];
      const observer = new MutationObserver(() => {
        if (article.querySelector("h1")?.textContent === "First" && !article.querySelector("table"))
          failures.push("missing table");
      });
      observer.observe(article, { childList: true, subtree: true });
      Reflect.set(window, "switchProbe", { failures, observer });
    });
    await page.locator(".note-list").getByRole("button", { name: "First", exact: true }).click();
    await expect(page.locator(".rendered-pane table")).toHaveCount(1);
    expect(
      await page.evaluate(() => {
        const probe = Reflect.get(window, "switchProbe");
        probe.observer.disconnect();
        return probe.failures;
      }),
    ).toEqual([]);
  });
});

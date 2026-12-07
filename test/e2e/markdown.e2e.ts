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

import { expect, test } from "@playwright/test";
import { expectMarkdown } from "./helpers.ts";

test("keeps source and rendered panes synchronized and lets each pane be tucked away", async ({
  page,
}) => {
  await page.goto("/");
  const markdown = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(markdown).toBeEnabled();

  await markdown.fill("# Written on the right");
  await expect(page.locator(".rendered-pane h1")).toHaveText("Written on the right");

  const handle = page.getByRole("group", { name: "Pane visibility" });
  await expect(handle.getByRole("button")).toHaveCount(2);

  await page.getByRole("button", { name: "Hide the source pane" }).click();
  await expect(markdown).toBeHidden();
  await expect(handle).toHaveCount(0);
  await page.getByRole("button", { name: "Show the source pane" }).click();
  await expect(markdown).toBeVisible();
  await expect(handle).toBeVisible();

  await markdown.fill("# Written on the left");
  await expectMarkdown(markdown, "# Written on the left");
  await expect(page.locator(".rendered-pane h1")).toHaveText("Written on the left");

  await page.getByRole("button", { name: "Hide the rendered pane" }).click();
  await expect(page.locator(".rendered-pane")).toBeHidden();
  await page.getByRole("button", { name: "Show the rendered pane" }).click();
  await expect(page.locator(".rendered-pane")).toBeVisible();
});

test("moves a pane by dragging its grip beside the divider or with the arrow keys", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();
  const shell = page.locator(".editor-shell");
  const panesBox = await shell.boundingBox();
  if (!panesBox) throw new Error("The panes are not laid out");
  const settleAnimations = () =>
    page.evaluate(() =>
      Promise.all(
        document.getAnimations().map((animation) => animation.finished.catch(() => undefined)),
      ),
    );

  const grip = await page.getByRole("button", { name: "Move the source pane" }).boundingBox();
  if (!grip) throw new Error("The source pane grip is not laid out");
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(panesBox.x + panesBox.width / 2, panesBox.y + panesBox.height - 20, {
    steps: 10,
  });
  await expect(page.locator(".pane-drop-slot")).toBeVisible();
  await page.mouse.up();
  await expect(shell).toHaveClass(/panes-stacked/);
  await expect(shell).toHaveClass(/panes-swapped/);
  await expect(page.locator(".pane-drop-slot")).toHaveCount(0);
  await settleAnimations();

  const renderedGrip = await page
    .getByRole("button", { name: "Move the rendered pane" })
    .boundingBox();
  if (!renderedGrip) throw new Error("The rendered pane grip is not laid out");
  await page.mouse.move(
    renderedGrip.x + renderedGrip.width / 2,
    renderedGrip.y + renderedGrip.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(panesBox.x + panesBox.width - 20, panesBox.y + panesBox.height / 2, {
    steps: 10,
  });
  await page.mouse.up();
  await expect(shell).not.toHaveClass(/panes-stacked/);
  await expect(shell).not.toHaveClass(/panes-swapped/);

  await page.getByRole("button", { name: "Move the source pane" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(shell).toHaveClass(/panes-swapped/);
  await page.reload();
  await expect(shell).toHaveClass(/panes-swapped/);
});

test("resizes the split by dragging the divider and snaps to an exact 50/50 split", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Markdown editor" })).toBeEnabled();

  const shell = page.locator(".editor-shell");
  const bounds = await shell.boundingBox();
  const resizeBounds = await page.locator(".pane-resize").boundingBox();
  if (!bounds || !resizeBounds) throw new Error("The pane divider is not laid out");
  const y = bounds.y + bounds.height / 4;
  const moveTo = (offset: number) => page.mouse.move(bounds.x + offset, y);
  const split = () =>
    shell.evaluate((element) => Number.parseFloat(element.style.getPropertyValue("--split")));

  await page.mouse.move(resizeBounds.x + resizeBounds.width / 2, y);
  await page.mouse.down();
  await moveTo(bounds.width * 0.3);
  await expect.poll(split).toBeLessThan(50);
  await moveTo(bounds.width / 2 + 8);
  await expect.poll(split).toBe(50);
  await moveTo(bounds.width / 2 + 20);
  await expect.poll(split).toBeGreaterThan(50);
  await moveTo(bounds.width / 2 - 8);
  await expect.poll(split).toBe(50);
  await moveTo(bounds.width * 0.35);
  await expect.poll(split).toBeLessThan(50);
  await page.mouse.up();
  const saved = await split();
  await page.reload();
  await expect.poll(split).toBeCloseTo(saved, 1);
});

test("scrolls each pane along with the other", async ({ page }) => {
  await page.goto("/");
  const markdown = page.getByRole("textbox", { name: "Markdown editor" });
  await expect(markdown).toBeEnabled();
  // Uneven sections, so a proportional scroll would drift away from the matching heading.
  await markdown.fill(
    Array.from({ length: 60 }, (_, index) =>
      [
        `## Part ${index}`,
        "",
        `Line of part ${index}.`,
        ...(index % 3 === 0
          ? ["", "```", ...Array.from({ length: 14 }, (_, line) => `code ${line}`), "```"]
          : []),
      ].join("\n"),
    ).join("\n\n"),
  );
  // Lite first-paint headings have no ids, so wait for the worker's full render.
  await expect(page.locator(".rendered-pane #user-content-part-59")).toBeAttached();

  const scrollPane = (selector: string, to: "top" | "bottom") =>
    page.evaluate(
      ({ selector, to }) => {
        const scroller = document.querySelector<HTMLElement>(selector)!;
        scroller.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
        scroller.scrollTop = to === "top" ? 0 : scroller.scrollHeight;
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      },
      { selector, to },
    );
  const scrollTop = (selector: string) =>
    page.evaluate((selector) => document.querySelector<HTMLElement>(selector)!.scrollTop, selector);

  // Each check starts with the following pane scrolled to the opposite end.
  await scrollPane(".rendered-pane", "bottom");
  await expect.poll(() => scrollTop(".rendered-pane")).toBeGreaterThan(0);
  await scrollPane(".source-editor .cm-scroller", "top");
  await expect.poll(() => scrollTop(".rendered-pane")).toBeLessThan(1);
  await expect.poll(() => scrollTop(".source-editor .cm-scroller")).toBeLessThan(1);
  await scrollPane(".rendered-pane", "bottom");
  await expect.poll(() => scrollTop(".source-editor .cm-scroller")).toBeGreaterThan(0);

  await page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>(".rendered-pane")!;
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    pane.querySelector("#user-content-part-31")!.scrollIntoView({ block: "start" });
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await expect(page.locator(".source-editor .cm-line", { hasText: "## Part 31" })).toBeInViewport();
});

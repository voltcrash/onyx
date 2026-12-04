import { describe, expect, it } from "vite-plus/test";

import { renderMarkdownBlocks } from "./markdown-lite.js";

describe("renderMarkdownBlocks", () => {
  it("keeps Mermaid fences mountable while typing without changing their source", () => {
    const source = 'mindmap\n  root((Notes))\n    "<script> #tag [[label]]"';
    const [block] = renderMarkdownBlocks(`\`\`\`MERMAID\n${source}\n\`\`\``);
    expect(block?.html).toContain('class="diagram diagram-mermaid"');
    expect(block?.html).toContain(`data-mermaid-source="${encodeURIComponent(source)}"`);
    expect(block?.html).not.toContain("<script>");
    expect(block?.lines).toEqual({ start: 0, end: 5 });
  });

  it("renders wiki links with hrefs and inline tags", () => {
    const html = renderMarkdownBlocks("See [[My Plan#Next|plan]] for #work, ![[pic.png]].")
      .map((block) => block.html)
      .join("");

    expect(html).toContain(
      '<a class="wikilink" data-wikilink="My Plan#Next" href="My%20Plan.md#Next">plan</a>',
    );
    expect(html).toContain('<a class="tag" data-tag="work" href="?tag=work">#work</a>');
    expect(html).toContain(
      '<a class="wikilink wikilink-embed" data-wikilink="pic.png">pic.png</a>',
    );
  });

  it("consumes a list marker with no content", () => {
    expect(renderMarkdownBlocks("- ")).toEqual([
      { html: "<p>- </p>", element: true, lines: { start: 0, end: 1 } },
    ]);
  });

  it("handles Unicode line and paragraph separators inside list items without looping", () => {
    expect(renderMarkdownBlocks("- one\u2028two\n1. three\u2029four")).toEqual([
      {
        html: "<ul><li>one\u2028two</li></ul>",
        element: true,
        lines: { start: 0, end: 1 },
      },
      {
        html: "<ol><li>three\u2029four</li></ol>",
        element: true,
        lines: { start: 1, end: 2 },
      },
    ]);
  });

  it("keeps a list with blank lines between items in a single list", () => {
    expect(renderMarkdownBlocks("- [x] Open\n\n- [ ] Next\n- [ ] Later")).toEqual([
      {
        html: '<ul><li class="task-list-item"><p><input type="checkbox" checked disabled>Open</p></li><li class="task-list-item"><p><input type="checkbox" disabled>Next</p></li><li class="task-list-item"><p><input type="checkbox" disabled>Later</p></li></ul>',
        element: true,
        lines: { start: 0, end: 4 },
      },
    ]);
  });

  it("keeps tight lists free of item paragraphs", () => {
    expect(renderMarkdownBlocks("- one\n- two")).toEqual([
      {
        html: "<ul><li>one</li><li>two</li></ul>",
        element: true,
        lines: { start: 0, end: 2 },
      },
    ]);
  });

  it("preserves relative Markdown note links for preview navigation", () => {
    const html = renderMarkdownBlocks("[Other](other.md)")
      .map((block) => block.html)
      .join("");
    expect(html).toContain('href="other.md"');
    const fragment = renderMarkdownBlocks("[Section](other.md#heading)")
      .map((block) => block.html)
      .join("");
    expect(fragment).toContain('href="other.md#heading"');
  });

  it("leaves external and fragment-only links untouched", () => {
    const external = renderMarkdownBlocks("[Site](https://example.com)")
      .map((block) => block.html)
      .join("");
    expect(external).toContain('href="https://example.com"');
    const fragment = renderMarkdownBlocks("[Section](#heading)")
      .map((block) => block.html)
      .join("");
    expect(fragment).toContain('href="#heading"');
  });
});

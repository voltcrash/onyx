import { describe, expect, it } from "vite-plus/test";
import { renderMarkdown } from "./markdown.js";
import {
  attachmentMarkdown,
  continueListOnEnter,
  countLines,
  countWords,
  findNoteIdForPath,
  indentEditorLines,
  normalizeAttachmentFolder,
  parseRelativeNoteLink,
  pasteUrlOverSelection,
  resolveLocalAttachmentUrl,
  rewriteLocalLinks,
  titleFromMarkdown,
  toggleCheckboxes,
  toggleInlineSyntax,
  wrapSelectionWith,
} from "./markdown-utils.js";

describe("attachment markdown", () => {
  it("embeds images and links other files relative to the note", () => {
    expect(
      attachmentMarkdown("my photo.png", "attachments/my photo.png", undefined, "image/png"),
    ).toBe("![my photo.png](attachments/my%20photo.png)");
    expect(
      attachmentMarkdown("report.pdf", "attachments/report.pdf", "trips/day.md", "application/pdf"),
    ).toBe("[report.pdf](../attachments/report.pdf)");
  });

  it("links resolve back to the stored attachment", () => {
    const link = attachmentMarkdown("a b.png", "media/a b.png", "notes/deep/day.md", "image/png");
    const destination = link.match(/\]\((.+)\)$/)![1]!;
    expect(
      resolveLocalAttachmentUrl(destination, "notes/deep/day.md", [
        { name: "a b.png", sourcePath: "media/a b.png", url: "blob:x" },
      ]),
    ).toBe("blob:x");
  });
});

describe("normalizeAttachmentFolder", () => {
  it("accepts nested folders and rejects unsafe names", () => {
    expect(normalizeAttachmentFolder(" assets/images/ ")).toBe("assets/images");
    expect(normalizeAttachmentFolder("")).toBeUndefined();
    expect(normalizeAttachmentFolder("../outside")).toBeUndefined();
    expect(normalizeAttachmentFolder("bad:name")).toBeUndefined();
  });
});

describe("continueListOnEnter", () => {
  it("continues bullets, tasks, and ordered items", () => {
    expect(continueListOnEnter("- Buy milk", 10)).toEqual({
      value: "- Buy milk\n- ",
      caret: 13,
    });
    expect(continueListOnEnter("- [x] Done", 10)).toEqual({
      value: "- [x] Done\n- [ ] ",
      caret: 17,
    });
    expect(continueListOnEnter("1. First", 8)).toEqual({
      value: "1. First\n2. ",
      caret: 12,
    });
  });

  it("exits the list from an empty item", () => {
    expect(continueListOnEnter("- ", 2)).toEqual({ value: "", caret: 0 });
    expect(continueListOnEnter("- [ ]", 5)).toEqual({ value: "", caret: 0 });
    expect(continueListOnEnter("3. ", 3)).toEqual({ value: "", caret: 0 });
  });

  it("leaves other lines alone", () => {
    expect(continueListOnEnter("Plain text", 5)).toBeUndefined();
    expect(continueListOnEnter("- item", 1)).toBeUndefined();
  });

  it("renumbers the items following a new ordered item", () => {
    expect(continueListOnEnter("1. a\n2. b\n3. c", 4)).toEqual({
      value: "1. a\n2. \n3. b\n4. c",
      caret: 8,
    });
    expect(continueListOnEnter("1. [x] Done\n2. [ ] Next", 11)).toEqual({
      value: "1. [x] Done\n2. [ ] \n3. [ ] Next",
      caret: 19,
    });
  });

  it("leaves nested items and other lists alone when renumbering", () => {
    expect(continueListOnEnter("1. a\n   1. x\n2. b", 4)).toEqual({
      value: "1. a\n2. \n   1. x\n3. b",
      caret: 8,
    });
    expect(continueListOnEnter("1. a\n1) b", 4)).toEqual({
      value: "1. a\n2. \n1) b",
      caret: 8,
    });
    expect(continueListOnEnter("1. a\ntext\n2. b", 4)).toEqual({
      value: "1. a\n2. \ntext\n2. b",
      caret: 8,
    });
    expect(continueListOnEnter("- a\n1. b", 3)).toEqual({
      value: "- a\n- \n1. b",
      caret: 6,
    });
  });

  it("exits the list when Enter is pressed on the fresh marker", () => {
    const first = continueListOnEnter("- Buy milk", 10)!;
    expect(first).toEqual({ value: "- Buy milk\n- ", caret: 13 });
    expect(continueListOnEnter(first.value, first.caret)).toEqual({
      value: "- Buy milk\n",
      caret: 11,
    });
  });
});

describe("indentEditorLines", () => {
  it("indents and outdents a single line with the caret", () => {
    expect(indentEditorLines("- a", 3, 3, 1)).toEqual({ value: "  - a", start: 5, end: 5 });
    expect(indentEditorLines("  - a", 5, 5, -1)).toEqual({ value: "- a", start: 3, end: 3 });
  });

  it("clamps the caret when outdenting past it", () => {
    expect(indentEditorLines("  - a", 1, 1, -1)).toEqual({ value: "- a", start: 0, end: 0 });
  });

  it("indents every selected line and keeps the selection on its text", () => {
    expect(indentEditorLines("- a\n- b", 0, 7, 1)).toEqual({
      value: "  - a\n  - b",
      start: 2,
      end: 11,
    });
  });

  it("ignores a trailing line start so fully selected lines stay covered", () => {
    expect(indentEditorLines("- a\n- b\n- c", 0, 8, 1)).toEqual({
      value: "  - a\n  - b\n- c",
      start: 2,
      end: 12,
    });
  });

  it("leaves blank lines alone inside a range", () => {
    expect(indentEditorLines("- a\n\n- b", 0, 8, 1)).toEqual({
      value: "  - a\n\n  - b",
      start: 2,
      end: 12,
    });
  });

  it("outdents one space and tabs", () => {
    expect(indentEditorLines(" - a", 4, 4, -1)).toEqual({ value: "- a", start: 3, end: 3 });
    expect(indentEditorLines("\t- a", 4, 4, -1)).toEqual({ value: "- a", start: 3, end: 3 });
  });
});

describe("toggleCheckboxes", () => {
  it("flips a checkbox without moving the caret", () => {
    expect(toggleCheckboxes("- [ ] Buy milk", 13, 13)).toEqual({
      value: "- [x] Buy milk",
      start: 13,
      end: 13,
    });
    expect(toggleCheckboxes("- [X] Done", 9, 9)).toEqual({
      value: "- [ ] Done",
      start: 9,
      end: 9,
    });
  });

  it("turns plain bullets and ordered items into tasks", () => {
    expect(toggleCheckboxes("- Buy milk", 9, 9)).toEqual({
      value: "- [ ] Buy milk",
      start: 13,
      end: 13,
    });
    expect(toggleCheckboxes("2. Second", 9, 9)).toEqual({
      value: "2. [ ] Second",
      start: 13,
      end: 13,
    });
  });

  it("toggles every touched line and leaves other lines alone", () => {
    expect(toggleCheckboxes("- [ ] a\n- [x] b", 0, 13)).toEqual({
      value: "- [x] a\n- [ ] b",
      start: 0,
      end: 13,
    });
    expect(toggleCheckboxes("Plain text", 5, 5)).toBeUndefined();
  });
});

describe("wrapSelectionWith", () => {
  it("surrounds the selection and keeps the inner text selected", () => {
    expect(wrapSelectionWith("Buy milk", 4, 8, "(")).toEqual({
      value: "Buy (milk)",
      start: 5,
      end: 9,
    });
    expect(wrapSelectionWith("Buy milk", 4, 8, "*")).toEqual({
      value: "Buy *milk*",
      start: 5,
      end: 9,
    });
    expect(wrapSelectionWith("code", 0, 4, "`")).toEqual({
      value: "`code`",
      start: 1,
      end: 5,
    });
  });

  it("leaves collapsed carets and other keys alone", () => {
    expect(wrapSelectionWith("Buy milk", 4, 4, "(")).toBeUndefined();
    expect(wrapSelectionWith("Buy milk", 4, 8, "x")).toBeUndefined();
    expect(wrapSelectionWith("Buy milk", 8, 4, "[")).toEqual({
      value: "Buy [milk]",
      start: 5,
      end: 9,
    });
  });
});

describe("pasteUrlOverSelection", () => {
  it("wraps the selection in a link for bare URLs", () => {
    expect(pasteUrlOverSelection("the guide", "https://example.com/guide")).toBe(
      "[the guide](https://example.com/guide)",
    );
    expect(pasteUrlOverSelection("the guide", "  https://example.com/guide\n")).toBe(
      "[the guide](https://example.com/guide)",
    );
  });

  it("leaves anything else alone", () => {
    expect(pasteUrlOverSelection("", "https://example.com")).toBeUndefined();
    expect(pasteUrlOverSelection("the guide", "not a url")).toBeUndefined();
    expect(pasteUrlOverSelection("the guide", "https://example.com/has space")).toBeUndefined();
  });
});

describe("rewriteLocalLinks", () => {
  const pinned = (path: string) => (path.startsWith("attachments/") ? path : undefined);

  it("keeps shared attachment links working when a note moves", () => {
    expect(
      rewriteLocalLinks(
        "![a](attachments/a.png) [site](https://x.dev)",
        "day.md",
        "trips/day.md",
        pinned,
      ),
    ).toBe("![a](../attachments/a.png) [site](https://x.dev)");
    expect(rewriteLocalLinks("![a](../attachments/a.png)", "trips/day.md", "day.md", pinned)).toBe(
      "![a](attachments/a.png)",
    );
  });

  it("renames the folder in links and leaves code blocks alone", () => {
    const moved = new Map([["attachments/a.png", "media/a.png"]]);
    expect(
      rewriteLocalLinks(
        "![a](attachments/a.png)\n```\n![a](attachments/a.png)\n```",
        "day.md",
        "day.md",
        (path) => moved.get(path),
      ),
    ).toBe("![a](media/a.png)\n```\n![a](attachments/a.png)\n```");
  });
});

describe("parseRelativeNoteLink", () => {
  it("resolves sibling links relative to the current note", () => {
    expect(parseRelativeNoteLink("other.md", "day.md")).toEqual({ path: "other.md", fragment: "" });
    expect(parseRelativeNoteLink("./other.md", "day.md")).toEqual({
      path: "other.md",
      fragment: "",
    });
  });

  it("resolves nested and parent links against the note folder", () => {
    expect(parseRelativeNoteLink("folder/other.md", "day.md")).toEqual({
      path: "folder/other.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("../other.md", "folder/day.md")).toEqual({
      path: "other.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("./folder/other.md", "day.md")).toEqual({
      path: "folder/other.md",
      fragment: "",
    });
  });

  it("preserves fragments for heading navigation", () => {
    expect(parseRelativeNoteLink("other.md#some-heading", "day.md")).toEqual({
      path: "other.md",
      fragment: "some-heading",
    });
    expect(parseRelativeNoteLink("./other.md#some-heading", "folder/day.md")).toEqual({
      path: "folder/other.md",
      fragment: "some-heading",
    });
  });

  it("leaves fragment-only links for in-note scrolling", () => {
    expect(parseRelativeNoteLink("#heading", "day.md")).toBeUndefined();
    expect(parseRelativeNoteLink("#user-content-heading", "day.md")).toBeUndefined();
  });

  it("leaves external links unchanged", () => {
    expect(parseRelativeNoteLink("https://example.com/other.md", "day.md")).toBeUndefined();
    expect(parseRelativeNoteLink("http://example.com/other.md", "day.md")).toBeUndefined();
    expect(parseRelativeNoteLink("mailto:someone@example.com", "day.md")).toBeUndefined();
  });

  it("leaves absolute paths and non-Markdown files alone", () => {
    expect(parseRelativeNoteLink("/other.md", "day.md")).toBeUndefined();
    expect(parseRelativeNoteLink("image.png", "day.md")).toBeUndefined();
    expect(parseRelativeNoteLink("missing.pdf", "day.md")).toBeUndefined();
  });

  it("rejects links that escape the vault root", () => {
    expect(parseRelativeNoteLink("../other.md", "day.md")).toBeUndefined();
    expect(parseRelativeNoteLink("../../other.md", "folder/day.md")).toBeUndefined();
    expect(parseRelativeNoteLink("../../../outside.md", "folder/day.md")).toBeUndefined();
  });

  it("normalizes dot segments without allowing encoded traversal", () => {
    expect(parseRelativeNoteLink("folder/../other.md", "day.md")).toEqual({
      path: "other.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("./folder/../other.md", "day.md")).toEqual({
      path: "other.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("%2e%2e/other.md", "folder/day.md")).toEqual({
      path: "other.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("..%2Fother.md", "folder/day.md")).toEqual({
      path: "other.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("folder/%2e%2e/other.md", "day.md")).toEqual({
      path: "other.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("%2e%2e/other.md", "day.md")).toBeUndefined();
  });

  it("fails gracefully for malformed path escapes", () => {
    expect(() => parseRelativeNoteLink("bad%ZZ.md", "day.md")).not.toThrow();
    expect(() => parseRelativeNoteLink("bad%.md", "day.md")).not.toThrow();
    expect(() => parseRelativeNoteLink("bad%2.md", "day.md")).not.toThrow();
    expect(parseRelativeNoteLink("bad%ZZ.md", "day.md")).toEqual({
      path: "bad%ZZ.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("bad%.md", "day.md")).toEqual({
      path: "bad%.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("bad%2.md", "day.md")).toEqual({
      path: "bad%2.md",
      fragment: "",
    });
  });

  it("resolves paths containing spaces", () => {
    expect(parseRelativeNoteLink("my note.md", "day.md")).toEqual({
      path: "my note.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("folder/my note.md", "day.md")).toEqual({
      path: "folder/my note.md",
      fragment: "",
    });
  });

  it("resolves URL-encoded paths", () => {
    expect(parseRelativeNoteLink("my%20note.md", "day.md")).toEqual({
      path: "my note.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("folder%20name/other.md", "day.md")).toEqual({
      path: "folder name/other.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("other.md#some%20heading", "day.md")).toEqual({
      path: "other.md",
      fragment: "some%20heading",
    });
  });

  it("resolves special characters and strips note query strings", () => {
    expect(parseRelativeNoteLink("My Note.md", "day.md")).toEqual({
      path: "My Note.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("notes/My Note.md", "day.md")).toEqual({
      path: "notes/My Note.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("Caf%C3%A9.md", "day.md")).toEqual({
      path: "Café.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("%E6%97%A5%E6%9C%AC%E8%AA%9E.md", "day.md")).toEqual({
      path: "日本語.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("%F0%9F%9A%80%20launch.md", "day.md")).toEqual({
      path: "🚀 launch.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("notes/[draft] (v1)'s %25.md", "day.md")).toEqual({
      path: "notes/[draft] (v1)'s %.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("other%23note.md", "day.md")).toEqual({
      path: "other#note.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("other.md?foo=bar", "day.md")).toEqual({
      path: "other.md",
      fragment: "",
    });
    expect(parseRelativeNoteLink("other.md?foo=bar#heading", "day.md")).toEqual({
      path: "other.md",
      fragment: "heading",
    });
  });
});

describe("findNoteIdForPath", () => {
  const notes = [
    { id: "one", sourcePath: "other.md", title: "Other" },
    { id: "two", sourcePath: "Folder/Other.md", title: "Other" },
    { id: "three", title: "Untitled fallback" },
  ];

  it("matches vault paths case-insensitively", () => {
    expect(findNoteIdForPath(notes, "other.md")).toBe("one");
    expect(findNoteIdForPath(notes, "OTHER.MD")).toBe("one");
    expect(findNoteIdForPath(notes, "folder/other.md")).toBe("two");
  });

  it("prefers an exact-case path before the case-insensitive fallback", () => {
    const ambiguous = [
      { id: "different-case", sourcePath: "NOTE.md", title: "NOTE" },
      { id: "exact", sourcePath: "note.md", title: "note" },
    ];
    expect(findNoteIdForPath(ambiguous, "note.md")).toBe("exact");
    expect(findNoteIdForPath(ambiguous, "NoTe.md")).toBe("different-case");
  });

  it("returns undefined for nonexistent local notes instead of crashing", () => {
    expect(findNoteIdForPath(notes, "missing.md")).toBeUndefined();
    expect(findNoteIdForPath([], "other.md")).toBeUndefined();
  });
});

describe("countWords and countLines", () => {
  it("match splitting the text on whitespace and newlines", () => {
    const samples = [
      "",
      "   ",
      "one",
      "  two  words ",
      "tabs\tand\nnew\r\nlines\n\n",
      "non\u00a0breaking\u3000ideographic\u2028separators\ufeff",
      "emoji 😀 and accents café",
    ];
    for (const sample of samples) {
      expect(countWords(sample)).toBe(sample.trim() ? sample.trim().split(/\s+/).length : 0);
      expect(countLines(sample)).toBe(sample.split("\n").length);
    }
  });
});

it("leaves list-looking code alone in fenced, indented and nested code blocks", () => {
  for (const value of [
    "```md\n- literal\n```",
    "~~~\n1. literal\n~~~",
    "    - literal",
    "- parent\n\n      - literal",
    "> ```\n> - literal\n> ```",
  ]) {
    expect(continueListOnEnter(value, value.indexOf("literal") + 7)).toBeUndefined();
  }
});

it("renumbers past mixed nested lists and continuation paragraphs", () => {
  const value = "1. one\n   - nested\n     - [x] task\n\n   continuation\n2. two";
  expect(continueListOnEnter(value, 6)?.value).toBe(
    value.replace("one\n", "one\n2. \n").replace("2. two", "3. two"),
  );
});

it("does not rewrite links inside inline code or a fence with a false closer", () => {
  const source =
    "`![example](attachments/a.png)`\n\n```md\n```not-a-closer\n![example](attachments/a.png)\n```\n\n![real](attachments/a.png)";
  expect(
    rewriteLocalLinks(source, "Note.md", "Note.md", (path) =>
      path.replace("attachments/", "media/"),
    ),
  ).toBe(source.replace("![real](attachments/a.png)", "![real](media/a.png)"));
});

it("escapes pasted link labels and unsafe destination delimiters", () => {
  for (const label of ["a]b", "[a]", String.raw`a\b`, "*literal*", "<literal>"]) {
    const output = renderMarkdown(pasteUrlOverSelection(label, "https://example.com/a)b<c")!);
    expect(output.match(/<a /g)).toHaveLength(1);
    expect(output).toContain('href="https://example.com/a%29b%3Cc"');
    expect(output).not.toMatch(/<em>|<strong>/);
  }
});

describe("toggleInlineSyntax", () => {
  it("toggles bold and italic independently while preserving selection", () => {
    let edit = { value: "Line three soft", start: 5, end: 10 };
    for (const marker of ["**", "_", "_", "**"])
      edit = toggleInlineSyntax(edit.value, edit.start, edit.end, marker);
    expect(edit).toEqual({ value: "Line three soft", start: 5, end: 10 });
  });

  it("removes outer formatting while retaining inner formatting", () => {
    let edit = { value: "three", start: 0, end: 5 };
    for (const marker of ["**", "_", "**"])
      edit = toggleInlineSyntax(edit.value, edit.start, edit.end, marker);
    expect(edit).toEqual({ value: "_three_", start: 1, end: 6 });
  });
});

describe("titleFromMarkdown", () => {
  it.each([
    ["[Docs](https://example.com/long) intro", "Docs intro"],
    ["[[Other|Alias]] start", "Alias start"],
    ["![img](a.png)", "img"],
    ["> [!NOTE] hi", "hi"],
    ["<h1>Html</h1>", "Html"],
    [String.raw`\*literal\* &#35;tag`, "*literal* #tag"],
    [String.raw`\[[Other|Alias]]`, "[[Other|Alias]]"],
  ])("extracts visible title text from %s", (source, title) => {
    expect(titleFromMarkdown(source)).toBe(title);
  });

  it("preserves literal callout-looking title text", () => {
    expect(titleFromMarkdown("> \\[!NOTE] literal")).toBe("[!NOTE] literal");
    expect(titleFromMarkdown("[!NOTE] literal")).toBe("[!NOTE] literal");
  });

  it("uses the same closed front matter boundaries as tag extraction", () => {
    expect(titleFromMarkdown("---\ntags: secret\n...\n# Visible")).toBe("Visible");
    expect(titleFromMarkdown("+++\ntitle = 'Hidden'\n+++\n# Visible")).toBe("Visible");
    expect(titleFromMarkdown("---\nunclosed")).toBe("---");
  });
});

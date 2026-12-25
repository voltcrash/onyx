import { errorMessage } from "#lib/errors.ts";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema, type Options } from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import remarkFrontmatter from "remark-frontmatter";
import remarkGemoji from "remark-gemoji";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { render as renderMermaid } from "pele";
import { unified, type Plugin } from "unified";

import {
  remarkCallouts,
  remarkFencedDiagrams,
  remarkGithubInlineMath,
  remarkInlineMarks,
  remarkTags,
  remarkWikiLinks,
  type MarkdownDialect,
} from "./markdown-extensions.js";

import {
  codeLanguageLabel,
  type LocalUrlResolver,
  type RenderedBlock,
  type SourceLines,
} from "./markdown-lite.js";
import { remarkLiteralSyntax, type SourceNode } from "./markdown-source.js";
import { headingsOf, type NoteHeading } from "./note-insights.js";

export { codeLanguageLabel } from "./markdown-lite.js";
export { resolveLocalAttachmentUrl, titleFromMarkdown } from "./markdown-utils.js";

export type MarkdownTreeNode = {
  children?: MarkdownTreeNode[];
  position?: { start: { line: number }; end: { line: number } };
  properties?: Record<string, unknown>;
  tagName?: string;
  type?: string;
  value?: string;
};

type RemoteImagePolicy = "block" | "allow";

interface MarkdownRenderOptions {
  remoteImages?: RemoteImagePolicy;
  /** "github" disables Onyx-only extensions; default "onyx" keeps them. */
  dialect?: MarkdownDialect;
}

// Sanitizing strips generated ids of their prefix-free form, so anchors are re-pointed after.
const ID_PREFIX = "user-content-";

// GitHub-compatible safe HTML stays narrow: sub/sup/ins and details/summary
// plus named anchors via the shared id/name attributes. Style attributes and
// event handlers remain stripped.
const markdownSchema: Options = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "mark"],
  attributes: {
    ...defaultSchema.attributes,
    a: allowClasses("a", [/^wikilink/, "tag"], "dataWikilink", "dataTag"),
    blockquote: allowClasses("blockquote", [/^callout/, "onyx-callout"]),
    code: allowClasses("code", ["math-inline", "math-display"]),
    div: allowClasses("div", ["math", "math-display"]),
    input: [...(defaultSchema.attributes?.input ?? []), ["checked", true]],
    li: allowClasses("li", ["task-list-item"]),
    p: allowClasses("p", ["callout-title"]),
    pre: allowClasses("pre", ["math", "math-display", "diagram", /^diagram-/]),
    span: allowClasses("span", ["math", "math-inline"]),
    ul: allowClasses("ul", ["contains-task-list"]),
  },
};

/**
 * Sanitizing honours only the first `className` rule per tag, so added classes have to be
 * folded into the default rule rather than appended beside it.
 */
function allowClasses(
  tagName: string,
  classes: Array<string | RegExp>,
  ...extras: string[]
): Array<string | [string, ...Array<string | RegExp | boolean>]> {
  const defaults = (defaultSchema.attributes?.[tagName] ?? []) as Array<
    string | [string, ...Array<string | RegExp | boolean>]
  >;
  const inherited = defaults.flatMap((entry) =>
    Array.isArray(entry) && entry[0] === "className" ? entry.slice(1) : [],
  );
  return [
    ...defaults.filter((entry) => !(Array.isArray(entry) && entry[0] === "className")),
    ["className", ...inherited, ...classes] as [string, ...Array<string | RegExp | boolean>],
    ...extras,
  ];
}

export function renderMarkdown(
  source: string,
  resolveLocalUrl?: LocalUrlResolver,
  options: MarkdownRenderOptions = {},
): string {
  return renderMarkdownBlocks(source, resolveLocalUrl, options)
    .map((block) => block.html)
    .join("");
}

/**
 * Renders a note as its top-level nodes, which join into the HTML of `renderMarkdown`. Elements
 * carry the lines they came from, so views of the note can be lined up with its source.
 */
export function renderMarkdownBlocks(
  source: string,
  resolveLocalUrl?: LocalUrlResolver,
  options: MarkdownRenderOptions = {},
): RenderedBlock[] {
  return renderMarkdownPreview(source, resolveLocalUrl, options).blocks;
}

/** Renders a note's blocks together with the outline found in the same parse. */
export function renderMarkdownPreview(
  source: string,
  resolveLocalUrl?: LocalUrlResolver,
  options: MarkdownRenderOptions = {},
): { blocks: RenderedBlock[]; outline: NoteHeading[] } {
  const processor = htmlProcessor(options.dialect ?? "onyx");
  const previousUrls = activeUrls;
  activeUrls = { resolve: resolveLocalUrl, remoteImages: options.remoteImages ?? "block" };
  try {
    const tree = processor.runSync(processor.parse(source), { value: source }) as MarkdownTreeNode;
    const blocks = (tree.children ?? []).map((node) => ({
      html: String(processor.stringify(node as Parameters<typeof processor.stringify>[0])),
      element: node.type === "element",
      lines: sourceLines(node),
    }));
    return { blocks, outline: collectedOutline };
  } finally {
    activeUrls = previousUrls;
  }
}

function sourceLines(node: MarkdownTreeNode): SourceLines | undefined {
  const position = node.position;
  return position ? { start: position.start.line - 1, end: position.end.line } : undefined;
}

/**
 * The sanitized HTML tree of a note, before math is typeset, so math keeps its TeX source. Output
 * formats other than HTML are written from this tree.
 */
export function renderMarkdownTree(
  source: string,
  options: Pick<MarkdownRenderOptions, "dialect"> = {},
): MarkdownTreeNode {
  const processor = treeProcessor(options.dialect ?? "onyx");
  return processor.runSync(processor.parse(source), { value: source }) as MarkdownTreeNode;
}

// Building a pipeline registers every highlight grammar, so each one is built once and reused.
function perDialect<T>(create: (dialect: MarkdownDialect) => T): (dialect: MarkdownDialect) => T {
  const created = new Map<MarkdownDialect, T>();
  return (dialect) => {
    let processor = created.get(dialect);
    if (!processor) {
      processor = create(dialect);
      created.set(dialect, processor);
    }
    return processor;
  };
}

const treeProcessor = perDialect((dialect) => markdownProcessor(dialect).freeze());
const htmlProcessor = perDialect((dialect) =>
  markdownProcessor(dialect)
    // Generated markup runs after sanitizing, so authored HTML stays constrained by the schema.
    .use(rehypeHighlight)
    .use(addCodeLanguage)
    .use(rehypeKatex, { output: "mathml" })
    .use(prefixInternalLinks)
    .use(resolveMarkdownUrls)
    .use(renderMermaidDiagrams)
    .use(rehypeStringify, { allowDangerousHtml: true })
    .freeze(),
);

function markdownProcessor(dialect: MarkdownDialect) {
  return (
    unified()
      .use(remarkParse)
      .use(remarkFrontmatter, ["yaml", "toml"])
      .use(remarkGfm)
      .use(remarkMath)
      .use(remarkLiteralSyntax)
      .use(collectOutline)
      .use(remarkGithubInlineMath)
      .use(remarkFencedDiagrams)
      .use(remarkCallouts, { dialect })
      .use(remarkWikiLinks, { dialect })
      .use(remarkTags, { dialect })
      .use(remarkInlineMarks, { dialect })
      .use(remarkGemoji)
      // Front matter is metadata, not prose, so it is dropped rather than printed.
      .use(remarkRehype, {
        allowDangerousHtml: true,
        clobberPrefix: "",
        handlers: { toml: () => undefined, yaml: () => undefined },
      })
      .use(rehypeRaw)
      .use(rehypeSlug)
      .use(rehypeSanitize, markdownSchema)
  );
}

// Runs before the extensions below rewrite the text that outline entries are read from.
let collectedOutline: NoteHeading[] = [];
const collectOutline: Plugin<[]> = () => (tree) => {
  collectedOutline = headingsOf(tree as SourceNode);
};

const renderMermaidDiagrams: Plugin<[]> = () => (tree) => {
  let index = 0;
  visit(tree as MarkdownTreeNode, (node) => {
    if (
      node.tagName !== "pre" ||
      !Array.isArray(node.properties?.className) ||
      !node.properties.className.includes("diagram-mermaid")
    )
      return;
    const source = node.children?.map((child) => child.value ?? "").join("") ?? "";
    try {
      const { svg } = renderMermaid(source, {
        idPrefix: `onyx-mermaid-${index++}`,
        images: activeUrls.remoteImages === "allow",
        linkRel: "noopener noreferrer",
      });
      node.tagName = "div";
      node.properties = {
        className: ["diagram", "diagram-mermaid"],
        "data-mermaid-source": encodeURIComponent(source),
      };
      // Only Pele's escaped, URL-filtered SVG bypasses the authored-HTML sanitizer.
      node.children = [{ type: "raw", value: svg }];
    } catch (error) {
      const message = `Unable to render Mermaid diagram: ${errorMessage(error, "Unknown error")}`;
      node.tagName = "div";
      node.properties = { className: ["diagram", "diagram-mermaid", "diagram-error"] };
      node.children = [
        {
          type: "element",
          tagName: "p",
          properties: { role: "status" },
          children: message.split("\n").flatMap((line, index): MarkdownTreeNode[] => [
            ...(index ? [{ type: "element", tagName: "br" }] : []),
            {
              type: "element",
              tagName: "span",
              properties: { className: ["diagram-error-line"] },
              children: [{ type: "text", value: line }],
            },
          ]),
        },
        { type: "element", tagName: "pre", children: [{ type: "text", value: source }] },
      ];
    }
  });
};

const addCodeLanguage: Plugin<[]> = () => (tree) => {
  visit(tree as MarkdownTreeNode, (node) => {
    if (node.tagName !== "pre") return;
    const code = node.children?.find((child) => child.tagName === "code");
    const classes = code?.properties?.className;
    const classNames = Array.isArray(classes) ? classes : [classes];
    const languageClass = classNames.find(
      (className): className is string =>
        typeof className === "string" && className.startsWith("language-"),
    );
    if (!languageClass) return;
    const label = codeLanguageLabel(languageClass.slice("language-".length));
    if (label) node.properties = { ...node.properties, "data-code-language": label };
  });
};

// Sanitizing rewrites every id to avoid DOM clobbering; hash links have to follow it.
const prefixInternalLinks: Plugin<[]> = () => (tree) => {
  visit(tree as MarkdownTreeNode, (node) => {
    const href = node.tagName === "a" ? node.properties?.href : undefined;
    if (typeof href === "string" && href.startsWith("#") && !href.startsWith(`#${ID_PREFIX}`)) {
      node.properties!.href = `#${ID_PREFIX}${href.slice(1)}`;
    }
  });
};

// Cached pipelines are shared, so each synchronous render supplies its URL handling here.
let activeUrls: { resolve?: LocalUrlResolver; remoteImages: RemoteImagePolicy } = {
  remoteImages: "block",
};

const resolveMarkdownUrls: Plugin<[]> = () => {
  return (tree) => {
    const { resolve, remoteImages: remoteImagePolicy } = activeUrls;
    if (!resolve && remoteImagePolicy !== "block") return;
    const root = tree as MarkdownTreeNode;
    visit(root, (node) => {
      const property = node.tagName === "img" ? "src" : node.tagName === "a" ? "href" : undefined;
      if (!property || typeof node.properties?.[property] !== "string") return;
      const destination = node.properties[property];
      const resolved = resolve?.(destination);
      if (resolved) node.properties[property] = resolved;
      if (
        property === "src" &&
        remoteImagePolicy === "block" &&
        isRemoteImageUrl(destination) &&
        !resolved
      ) {
        node.tagName = "span";
        node.type = "element";
        node.properties = {
          className: ["remote-image-blocked"],
          role: "img",
          "aria-label": "Remote image blocked by privacy settings",
        };
        node.children = [{ type: "text", value: "Remote image blocked" }];
      }
    });
  };
};

function isRemoteImageUrl(destination: string): boolean {
  return /^(?:https?:)?\/\//i.test(destination);
}

function visit(node: MarkdownTreeNode, callback: (node: MarkdownTreeNode) => void): void {
  callback(node);
  for (const child of node.children ?? []) visit(child, callback);
}

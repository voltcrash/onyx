import { literalAt, sliceText } from "./markdown-source.js";
import type { Plugin } from "unified";
import { INLINE_TAG, normalizeTag } from "./tags.js";
import { wikiLinkHref } from "./wikilinks.js";

/**
 * Markdown extensions in three layers: GitHub writing extensions (alerts,
 * alternate inline math, fenced diagrams), Onyx note-taking extensions (wiki
 * links, `==highlight==` marks, Onyx-only callout kinds), and shared mdast
 * helpers. GitHub-compatible behavior must not depend on Onyx-only syntax.
 */

interface MdastNode {
  children?: MdastNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, unknown>;
    hChildren?: MdastNode[];
  };
  lang?: string;
  literal?: number[];
  position?: { start: { line: number; offset?: number }; end: { line: number; offset?: number } };
  type: string;
  value?: string;
}

// Internal rendering dialect: "github" enables GitHub-compatible syntax only,
// while "onyx" (the product default) adds Onyx note-taking extensions.
export type MarkdownDialect = "github" | "onyx";

interface MarkdownExtensionOptions {
  dialect?: MarkdownDialect;
}

const OPAQUE_PARENTS = new Set([
  "code",
  "diagram",
  "inlineCode",
  "html",
  "math",
  "inlineMath",
  "yaml",
  "toml",
]);

const WIKI_LINK = /(!?)\[\[([^\]|\n]+?)(?:\|([^\]\n]+?))?\]\]/g;

const CALLOUT_MARKER = /^\[!([A-Za-z][\w-]*)\][-+]?[ \t]*(.*)$/;

// GitHub documents five alert types; other callout kinds are Onyx-only and kept
// separate from GitHub-compatible alert semantics.
const GITHUB_ALERT_TYPES = new Set(["caution", "important", "note", "tip", "warning"]);

export const remarkInlineMarks: Plugin<[MarkdownExtensionOptions?]> = (options) => (tree) => {
  // `==highlight==` is Onyx-only; the GitHub dialect leaves it as text.
  if (options?.dialect === "github") return;
  visitParents(tree as MdastNode, (parent) => {
    parent.children = wrapHighlights(parent.children!);
  });
};

// GitHub's alternate inline math `$`…`$` for equations containing Markdown
// syntax. The parser leaves it as text/code/text, so adjacent `$`-wrapped code
// spans are folded into inline math matching remark-math's node shape.
export const remarkGithubInlineMath: Plugin<[]> = () => (tree, file) => {
  const source = String(file);
  visitParents(tree as MdastNode, (parent) => {
    parent.children = (parent.children ?? []).map((child) => {
      if (child.type !== "inlineMath") return child;
      const start = child.position?.start.offset;
      const end = child.position?.end.offset;
      const raw = start === undefined || end === undefined ? "" : source.slice(start, end);
      const alternate = raw.startsWith("$`") && raw.endsWith("`$");
      if (alternate) {
        const value = raw.slice(2, -2);
        return { ...child, value, data: { ...child.data, hChildren: [{ type: "text", value }] } };
      }
      return child;
    });
  });
  visitParents(tree as MdastNode, (parent) => {
    const children = parent.children ?? [];
    if (children.length < 3 || !children.some((child) => child.type === "inlineCode")) return;
    const result: MdastNode[] = [];
    let index = 0;
    while (index < children.length) {
      const first = children[index]!;
      const code = children[index + 1];
      const last = children[index + 2];
      if (
        first.type === "text" &&
        (first.value ?? "").endsWith("$") &&
        !(first.value ?? "").endsWith("$$") &&
        !literalAt(first, (first.value ?? "").length - 1) &&
        code?.type === "inlineCode" &&
        (code.value ?? "") !== "" &&
        last?.type === "text" &&
        (last.value ?? "").startsWith("$") &&
        !(last.value ?? "").startsWith("$$") &&
        !literalAt(last, 0)
      ) {
        const head = first.value!.slice(0, -1);
        if (head) result.push(sliceText(first, 0, first.value!.length - 1));
        const value = code.value ?? "";
        result.push({
          type: "inlineMath",
          value,
          data: {
            hName: "code",
            hProperties: { className: ["language-math", "math-inline"] },
            hChildren: [{ type: "text", value }],
          },
        });
        const tail = last.value!.slice(1);
        if (tail) result.push(sliceText(last, 1));
        index += 3;
      } else {
        result.push(first);
        index += 1;
      }
    }
    parent.children = result;
  });
};

// GitHub renders ```geojson fences as maps, ```topojson fences as maps from Topology objects and
// ```stl fences as 3D models. Onyx has no viewer for them, so valid documents get a deterministic
// structural summary above their source.
function describeGeoJSON(value: unknown): string | undefined {
  const root = value as {
    features?: unknown;
    geometries?: unknown;
    geometry?: { type?: unknown };
    type?: unknown;
  } | null;
  switch (root?.type) {
    case "FeatureCollection": {
      const count = Array.isArray(root.features) ? root.features.length : 0;
      return `GeoJSON FeatureCollection · ${count} feature${count === 1 ? "" : "s"}`;
    }
    case "Feature":
      return `GeoJSON Feature · ${typeof root.geometry?.type === "string" ? root.geometry.type : "unknown geometry"}`;
    case "GeometryCollection": {
      const count = Array.isArray(root.geometries) ? root.geometries.length : 0;
      return `GeoJSON GeometryCollection · ${count} geometr${count === 1 ? "y" : "ies"}`;
    }
    case "Point":
    case "MultiPoint":
    case "LineString":
    case "MultiLineString":
    case "Polygon":
    case "MultiPolygon":
      return `GeoJSON ${root.type}`;
  }
}

function describeTopoJSON(value: unknown): string | undefined {
  const root = value as { objects?: unknown; type?: unknown } | null;
  if (root?.type !== "Topology" || typeof root.objects !== "object" || !root.objects) return;
  const count = Object.keys(root.objects).length;
  return `TopoJSON Topology · ${count} object${count === 1 ? "" : "s"}`;
}

function describeSTL(source: string): string | undefined {
  const lines = source
    .trim()
    .split("\n")
    .map((line) => line.trim());
  // ASCII STL wraps facets in `solid …` / `endsolid …` lines; a bare mention
  // of `endsolid` elsewhere must not validate the document.
  if (!/^solid(\s|$)/i.test(lines[0] ?? "") || !/^endsolid(\s|$)/i.test(lines.at(-1) ?? "")) {
    return;
  }
  const facets = source.match(/facet\s+normal/gi)?.length ?? 0;
  return `STL model · ${facets} facet${facets === 1 ? "" : "s"}`;
}

const FENCED_DATA = new Map([
  [
    "geojson",
    { name: "GeoJSON", describe: (source: string) => describeGeoJSON(JSON.parse(source)) },
  ],
  [
    "topojson",
    { name: "TopoJSON", describe: (source: string) => describeTopoJSON(JSON.parse(source)) },
  ],
  ["stl", { name: "STL", describe: describeSTL }],
]);

// Fenced diagrams become a safe placeholder holding the raw source as text, which the HTML
// pipeline renders with Pele for Mermaid. The source is never executed during rendering, and
// failures keep the readable source instead of breaking the note.
export const remarkFencedDiagrams: Plugin<[]> = () => (tree) => {
  visitParents(tree as MdastNode, (parent) => {
    parent.children = parent.children!.map((child) => {
      const language = child.type === "code" ? (child.lang ?? "").toLowerCase() : "";
      const data = FENCED_DATA.get(language);
      if (!data && language !== "mermaid") return child;
      let value = child.value ?? "";
      let invalid = false;
      if (data) {
        let summary: string | undefined;
        try {
          summary = data.describe(value);
        } catch {
          // Reported as invalid below.
        }
        invalid = summary === undefined;
        value = `${summary ?? `Invalid ${data.name}`}\n${value}`;
      }
      const children = [{ type: "text", value }];
      return {
        type: "diagram",
        data: {
          hName: "pre",
          hProperties: {
            className: ["diagram", `diagram-${language}`, ...(invalid ? ["diagram-error"] : [])],
          },
          hChildren: invalid ? undefined : children,
        },
        children,
        position: child.position,
      };
    });
  });
};

export const remarkWikiLinks: Plugin<[MarkdownExtensionOptions?]> = (options) => (tree) => {
  // Wiki links are Onyx-only; the GitHub dialect leaves them as text.
  if (options?.dialect === "github") return;
  visitParents(
    tree as MdastNode,
    (parent) => {
      const children = parent.children ?? [];
      if (!children.some((child) => child.type === "text" && child.value?.includes("[["))) return;
      parent.children = children.flatMap((child) =>
        child.type === "text" ? splitWikiLinks(child) : [child],
      );
    },
    true,
  );
};

export const remarkTags: Plugin<[MarkdownExtensionOptions?]> = (options) => (tree) => {
  // Tags are Onyx-only; the GitHub dialect leaves them as text.
  if (options?.dialect === "github") return;
  visitParents(
    tree as MdastNode,
    (parent) => {
      if (parent.type === "link" || parent.type === "wikiLink" || parent.type === "tag") return;
      const children = parent.children ?? [];
      if (!children.some((child) => child.type === "text" && child.value?.includes("#"))) return;
      parent.children = children.flatMap((child) =>
        child.type === "text" ? splitTags(child) : [child],
      );
    },
    true,
  );
};

export const remarkCallouts: Plugin<[MarkdownExtensionOptions?]> = (options) => (tree) => {
  // In the GitHub dialect only GitHub alert types transform; Onyx-only kinds
  // stay plain blockquotes, matching GitHub's treatment of unknown markers.
  const githubOnly = options?.dialect === "github";
  visitParents(tree as MdastNode, (parent) => {
    // GitHub alerts cannot nest; a blockquote inside another blockquote stays plain.
    const nested = parent.type === "blockquote";
    for (const node of parent.children ?? []) {
      if (node.type !== "blockquote") continue;
      const paragraph = node.children?.[0];
      const first = paragraph?.type === "paragraph" ? paragraph.children?.[0] : undefined;
      if (first?.type !== "text") continue;
      const [line] = (first.value ?? "").split("\n");
      const marker = line?.match(CALLOUT_MARKER);
      if (!marker || literalAt(first, 0, marker[0].indexOf("]") + 1)) continue;
      const kind = marker[1]!.toLowerCase();
      const githubAlert = GITHUB_ALERT_TYPES.has(kind);
      if (githubAlert && nested) continue;
      if (githubOnly && !githubAlert) continue;
      const trailing = marker[2]?.trim() ?? "";
      // GitHub has no custom alert titles: trailing marker-line text folds into
      // the body. Onyx-only callouts keep their custom-title behavior.
      const title = (!githubAlert && trailing) || capitalize(kind);
      const bodyStart =
        githubAlert && trailing
          ? line!.indexOf(trailing, line!.indexOf("]") + 1)
          : Math.min((line?.length ?? 0) + 1, first.value?.length ?? 0);
      Object.assign(first, sliceText(first, bodyStart));
      if (!first.value && paragraph!.children!.length === 1) paragraph!.children = [];
      node.data = {
        // Onyx-only callouts keep an extra marker class so GitHub-compatible
        // alerts stay identifiable by `callout` + `callout-<type>` alone.
        hProperties: {
          className: githubAlert
            ? ["callout", `callout-${kind}`]
            : ["callout", `callout-${kind}`, "onyx-callout"],
        },
      };
      node.children = [
        {
          type: "paragraph",
          data: { hProperties: { className: ["callout-title"] } },
          children: [{ type: "text", value: title }],
        },
        ...(paragraph!.children!.length === 0 ? node.children!.slice(1) : node.children!),
      ];
    }
  });
};

function visitParents(
  node: MdastNode,
  callback: (node: MdastNode) => void,
  skipLinks = false,
): void {
  if (skipLinks && ["link", "linkReference", "wikiLink", "tag"].includes(node.type)) return;
  if (OPAQUE_PARENTS.has(node.type) || !node.children) return;
  callback(node);
  for (const child of node.children) visitParents(child, callback, skipLinks);
}

function capitalize(value: string): string {
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}

function splitWikiLinks(child: MdastNode): MdastNode[] {
  const value = child.value ?? "";
  const nodes: MdastNode[] = [];
  let cursor = 0;
  for (const match of value.matchAll(WIKI_LINK)) {
    const [raw, embed, target, label] = match;
    const start = match.index;
    if (literalAt(child, start + (embed ? 1 : 0), 2) || literalAt(child, start + raw.length - 2, 2))
      continue;
    if (start > cursor) nodes.push(sliceText(child, cursor, start));
    cursor = start + raw.length;
    nodes.push({
      type: "wikiLink",
      data: {
        hName: "a",
        hProperties: {
          className: embed ? ["wikilink", "wikilink-embed"] : ["wikilink"],
          dataWikilink: target!.trim(),
          ...(embed ? {} : { href: wikiLinkHref(target!) }),
        },
      },
      children: [{ type: "text", value: (label ?? target)!.trim() }],
    });
  }
  if (cursor === 0) return [child];
  if (cursor < value.length) nodes.push(sliceText(child, cursor));
  return nodes;
}

function splitTags(child: MdastNode): MdastNode[] {
  const value = child.value ?? "";
  const nodes: MdastNode[] = [];
  let cursor = 0;
  for (const match of value.matchAll(INLINE_TAG)) {
    if (literalAt(child, match.index)) continue;
    const tag = normalizeTag(match[1]!);
    if (!tag) continue;
    if (match.index > cursor) nodes.push(sliceText(child, cursor, match.index));
    cursor = match.index + match[0].length;
    nodes.push({
      type: "tag",
      data: {
        hName: "a",
        hProperties: { className: ["tag"], dataTag: tag, href: `?tag=${encodeURIComponent(tag)}` },
      },
      children: [{ type: "text", value: match[0] }],
    });
  }
  if (cursor === 0) return [child];
  if (cursor < value.length) nodes.push(sliceText(child, cursor));
  return nodes;
}

type Token = { canClose: boolean; canOpen: boolean } | MdastNode;

const HIGHLIGHT = "==";

/**
 * Pairs a delimiter across siblings so `==**bold**==` wraps the parsed strong node too.
 * An opener needs non-space to its right and a closer non-space to its left, which keeps
 * prose like `a == b` untouched.
 */
function wrapHighlights(children: MdastNode[]): MdastNode[] {
  if (!children.some((child) => child.type === "text" && child.value?.includes(HIGHLIGHT))) {
    return children;
  }
  const result: Token[] = [];
  let openAt = -1;
  for (const token of children.flatMap(splitHighlights)) {
    if ("type" in token) {
      result.push(token);
    } else if (openAt !== -1 && token.canClose && result.length > openAt + 1) {
      const inner = result.splice(openAt).slice(1).map(toNode);
      result.push({ type: "inlineMark", data: { hName: "mark" }, children: inner });
      openAt = -1;
    } else {
      if (token.canOpen) openAt = result.length;
      result.push(token);
    }
  }
  return mergeText(result.map(toNode));
}

function splitHighlights(child: MdastNode): Token[] {
  if (child.type !== "text") return [child];
  const value = child.value ?? "";
  const tokens: Token[] = [];
  let cursor = 0;
  for (const { index } of value.matchAll(/==/g)) {
    const end = index + HIGHLIGHT.length;
    if (index > cursor) tokens.push(sliceText(child, cursor, index));
    tokens.push(
      literalAt(child, index, HIGHLIGHT.length)
        ? sliceText(child, index, end)
        : { canOpen: !/\s/.test(value[end] ?? ""), canClose: !/\s/.test(value[index - 1] ?? "") },
    );
    cursor = end;
  }
  if (cursor < value.length) tokens.push(sliceText(child, cursor));
  return tokens;
}

function toNode(token: Token): MdastNode {
  return "type" in token ? token : { type: "text", value: HIGHLIGHT };
}

function mergeText(nodes: MdastNode[]): MdastNode[] {
  const merged: MdastNode[] = [];
  for (const node of nodes) {
    const previous = merged.at(-1);
    if (node.type === "text" && previous?.type === "text") {
      const length = previous.value?.length ?? 0;
      previous.literal = [
        ...(previous.literal ?? []),
        ...(node.literal ?? []).map((offset) => offset + length),
      ];
      previous.value = `${previous.value ?? ""}${node.value ?? ""}`;
    } else {
      merged.push(node);
    }
  }
  return merged;
}

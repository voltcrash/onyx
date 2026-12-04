import {
  mapMarkdownProse,
  opaqueSourceRanges,
  literalAt,
  parseMarkdownSource,
  visitProse,
  type SourceNode,
} from "./markdown-source.js";
import {
  decodePath,
  encodePath,
  fileStem,
  isMarkdownPath,
  noteFilePath,
  parentPath,
  resolveRelativePath,
} from "./paths.js";

interface LinkableNote {
  id: string;
  title: string;
  sourcePath?: string;
}

const WIKI_LINK = /(!?)\[\[([^\]|\n]+?)(?:\|[^\]\n]+?)?\]\]/g;

/** Splits `Note#Heading` into the note name and the heading it points at. */
export function splitWikiTarget(target: string): { name: string; fragment: string } {
  const hash = target.indexOf("#");
  return hash === -1
    ? { name: target.trim(), fragment: "" }
    : { name: target.slice(0, hash).trim(), fragment: target.slice(hash + 1).trim() };
}

/** A relative href for a wiki link, so it works as a link outside Onyx too. */
export function wikiLinkHref(target: string): string {
  const { name, fragment } = splitWikiTarget(target);
  const relativeName = name.replace(/^\/+/, "");
  const path = relativeName
    ? `${encodePath(relativeName)}${isMarkdownPath(relativeName) ? "" : ".md"}`
    : "";
  return fragment ? `${path}#${encodeURIComponent(fragment)}` : path;
}

function withoutExtension(path: string): string {
  return path.replace(/\.(?:md|markdown)$/i, "");
}

/**
 * The note a wiki link names. A leading slash matches an exact vault-relative path, a bare name
 * matches any note with that file name, and a name with folders matches the end of a note's path.
 * Ties prefer the linking note's folder, then the shortest path.
 */
export function resolveWikiLink<T extends LinkableNote>(
  notes: T[],
  name: string,
  fromPath?: string,
): T | undefined {
  const trimmed = name.trim();
  const exact = trimmed.startsWith("/");
  const wanted = withoutExtension(trimmed.replace(/^\.?\/+/, "")).toLocaleLowerCase();
  if (!wanted) return;
  const fromFolder = parentPath(fromPath ?? "").toLocaleLowerCase();
  const candidates = notes
    .map((note) => ({ note, path: withoutExtension(noteFilePath(note)).toLocaleLowerCase() }))
    .filter(({ note, path }) =>
      exact
        ? path === wanted
        : wanted.includes("/")
          ? path === wanted || path.endsWith(`/${wanted}`)
          : fileStem(noteFilePath(note)).toLocaleLowerCase() === wanted,
    );
  candidates.sort(
    (left, right) =>
      Number(parentPath(right.path) === fromFolder) -
        Number(parentPath(left.path) === fromFolder) ||
      left.path.length - right.path.length ||
      left.path.localeCompare(right.path),
  );
  return candidates[0]?.note;
}

export type WikiLinkResolver<T extends LinkableNote> = (
  name: string,
  fromPath?: string,
) => T | undefined;

export function createWikiLinkResolver<T extends LinkableNote>(notes: T[]): WikiLinkResolver<T> {
  const byExact = new Map<string, T>();
  const bySuffix = new Map<string, Array<{ note: T; path: string; folder: string }>>();
  for (const note of notes) {
    const path = withoutExtension(noteFilePath(note)).toLocaleLowerCase();
    if (!byExact.has(path)) byExact.set(path, note);
    const candidate = { note, path, folder: parentPath(path) };
    const parts = path.split("/");
    for (let index = 0; index < parts.length; index += 1) {
      const suffix = parts.slice(index).join("/");
      const candidates = bySuffix.get(suffix) ?? [];
      candidates.push(candidate);
      bySuffix.set(suffix, candidates);
    }
  }
  return (name: string, fromPath?: string): T | undefined => {
    const trimmed = name.trim();
    const exact = trimmed.startsWith("/");
    const wanted = withoutExtension(trimmed.replace(/^\.?\/+/, "")).toLocaleLowerCase();
    if (!wanted) return;
    if (exact) return byExact.get(wanted);
    const folder = parentPath(fromPath ?? "").toLocaleLowerCase();
    let best: { note: T; path: string; folder: string } | undefined;
    for (const candidate of bySuffix.get(wanted) ?? []) {
      if (
        !best ||
        Number(best.folder === folder) - Number(candidate.folder === folder) < 0 ||
        ((best.folder === folder) === (candidate.folder === folder) &&
          (candidate.path.length < best.path.length ||
            (candidate.path.length === best.path.length &&
              candidate.path.localeCompare(best.path) < 0)))
      ) {
        best = candidate;
      }
    }
    return best?.note;
  };
}

/** The note's text with code blocks and code spans blanked, so links inside code are ignored. */
export function stripCode(markdown: string): string {
  let cursor = 0;
  const parts: string[] = [];
  for (const range of opaqueSourceRanges(markdown)) {
    parts.push(
      markdown.slice(cursor, range.start),
      range.type === "inlineCode"
        ? " "
        : markdown.slice(range.start, range.end).replace(/[^\n]/g, ""),
    );
    cursor = range.end;
  }
  parts.push(markdown.slice(cursor));
  return parts.join("");
}

/** Whether `markdown`, the text of the note at `sourcePath`, links to `target`. */
export function linksToNote<T extends LinkableNote>(
  markdown: string,
  sourcePath: string,
  target: T,
  notes: T[],
  resolve = (name: string, fromPath?: string) => resolveWikiLink(notes, name, fromPath),
): boolean {
  if (!markdown.includes("[[") && !/\]\s*[:(]/.test(markdown)) return false;
  const tree = parseMarkdownSource(markdown);
  const definitions = new Map<string, string>();
  visitProse(tree, (node) => {
    if (
      node.type === "definition" &&
      node.identifier &&
      node.url &&
      !definitions.has(node.identifier)
    ) {
      definitions.set(node.identifier, node.url);
    }
  });
  const targetPath = noteFilePath(target).toLocaleLowerCase();
  let found = false;
  visitProse(tree, (node: SourceNode) => {
    if (found) return false;
    if (node.type === "text") {
      for (const match of (node.value ?? "").matchAll(WIKI_LINK)) {
        if (
          match[1] ||
          literalAt(node, match.index, 2) ||
          literalAt(node, match.index + match[0].length - 2, 2)
        )
          continue;
        const { name } = splitWikiTarget(match[2]!);
        if (name && resolve(name, sourcePath)?.id === target.id) found = true;
      }
    }
    const destination =
      node.type === "link"
        ? node.url
        : node.type === "linkReference"
          ? definitions.get(node.identifier ?? "")
          : undefined;
    if (!destination) return;
    const path = destination.replace(/[?#].*$/, "");
    if (!isMarkdownPath(path) || /^(?:[a-z][a-z\d+.-]*:|[\\/])/i.test(path)) return;
    if (
      resolveRelativePath(parentPath(sourcePath), decodePath(path))?.toLocaleLowerCase() ===
      targetPath
    )
      found = true;
  });
  return found;
}

/** Preserves resolved wiki targets when notes move, qualifying ambiguous names with folders. */
export function rewriteMovedWikiLinks<T extends LinkableNote>(
  markdown: string,
  previousNotes: T[],
  nextNotes: T[],
  previousPath: string,
  nextPath: string,
  resolvePrevious: WikiLinkResolver<T> = createWikiLinkResolver(previousNotes),
  resolveNext: WikiLinkResolver<T> = createWikiLinkResolver(nextNotes),
  nextById?: ReadonlyMap<string, T>,
): string {
  if (!markdown.includes("[[")) return markdown;
  const targetById = nextById ?? new Map(nextNotes.map((note) => [note.id, note]));
  return mapMarkdownProse(markdown, (prose) =>
    prose.replace(WIKI_LINK, (match: string, embed: string, target: string) => {
      if (embed) return match;
      const { name } = splitWikiTarget(target);
      const previous = resolvePrevious(name, previousPath);
      const next = previous ? targetById.get(previous.id) : undefined;
      if (!previous || !next) return match;
      if (
        noteFilePath(previous) === noteFilePath(next) &&
        resolveNext(name, nextPath)?.id === next.id
      ) {
        return match;
      }
      const path = noteFilePath(next);
      const stem = fileStem(path);
      const full = withoutExtension(path);
      const replacement =
        resolveNext(stem, nextPath)?.id === next.id
          ? stem
          : resolveNext(full, nextPath)?.id === next.id
            ? full
            : `/${full}`;
      return match.replace(
        target,
        replacement + target.slice(target.indexOf("#") < 0 ? target.length : target.indexOf("#")),
      );
    }),
  );
}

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

interface IndexedNote<T extends LinkableNote> {
  note: T;
  filePath: string;
  path: string;
  folder: string;
}

function compareCandidates<T extends LinkableNote>(
  left: IndexedNote<T>,
  right: IndexedNote<T>,
  folder: string,
): number {
  return (
    Number(right.folder === folder) - Number(left.folder === folder) ||
    left.path.length - right.path.length ||
    left.path.localeCompare(right.path)
  );
}

function pickBest<T extends LinkableNote>(
  candidates: Iterable<IndexedNote<T>> | undefined,
  folder: string,
): T | undefined {
  let best: IndexedNote<T> | undefined;
  if (!candidates) return;
  for (const candidate of candidates) {
    if (!best || compareCandidates(candidate, best, folder) < 0) best = candidate;
  }
  return best?.note;
}

function indexNote<T extends LinkableNote>(note: T): IndexedNote<T> {
  const filePath = noteFilePath(note).toLocaleLowerCase();
  const path = withoutExtension(filePath);
  return { note, filePath, path, folder: parentPath(path) };
}

function matchesSuffix(full: string, wanted: string): boolean {
  return full === wanted || full.endsWith(`/${wanted}`);
}

/**
 * The note a wiki link names. A leading slash prefers an exact vault-relative path and falls back
 * to standard matching if none exists. Explicit Markdown extensions prefer matching filenames.
 * Ties prefer the linking note's folder, then the shortest path.
 */
export function resolveWikiLink<T extends LinkableNote>(
  notes: T[],
  name: string,
  fromPath?: string,
): T | undefined {
  const trimmed = name.trim();
  const exact = trimmed.startsWith("/");
  const stripped = trimmed.replace(/^\.?\/+/, "");
  const hasExt = isMarkdownPath(stripped);
  const wantedFile = stripped.toLocaleLowerCase();
  const wanted = withoutExtension(stripped).toLocaleLowerCase();
  if (!wanted) return;
  const folder = parentPath(fromPath ?? "").toLocaleLowerCase();
  const indexed = notes.map(indexNote);
  if (exact) {
    const exactMatch =
      (hasExt
        ? pickBest(
            indexed.filter((candidate) => candidate.filePath === wantedFile),
            folder,
          )
        : undefined) ??
      pickBest(
        indexed.filter((candidate) => candidate.path === wanted),
        folder,
      );
    if (exactMatch) return exactMatch;
  }
  return (
    (hasExt
      ? pickBest(
          indexed.filter((candidate) => matchesSuffix(candidate.filePath, wantedFile)),
          folder,
        )
      : undefined) ??
    pickBest(
      indexed.filter((candidate) => matchesSuffix(candidate.path, wanted)),
      folder,
    )
  );
}

export type WikiLinkResolver<T extends LinkableNote> = (
  name: string,
  fromPath?: string,
) => T | undefined;

function addSuffixes<T extends LinkableNote>(
  index: Map<string, IndexedNote<T>[]>,
  value: string,
  candidate: IndexedNote<T>,
): void {
  const parts = value.split("/");
  for (let i = 0; i < parts.length; i += 1) {
    const suffix = parts.slice(i).join("/");
    const list = index.get(suffix);
    if (list) list.push(candidate);
    else index.set(suffix, [candidate]);
  }
}

export function createWikiLinkResolver<T extends LinkableNote>(notes: T[]): WikiLinkResolver<T> {
  const byExactFile = new Map<string, IndexedNote<T>[]>();
  const byExactPath = new Map<string, IndexedNote<T>[]>();
  const bySuffixFile = new Map<string, IndexedNote<T>[]>();
  const bySuffixPath = new Map<string, IndexedNote<T>[]>();
  for (const note of notes) {
    const candidate = indexNote(note);
    const exactFiles = byExactFile.get(candidate.filePath);
    if (exactFiles) exactFiles.push(candidate);
    else byExactFile.set(candidate.filePath, [candidate]);
    const exactPaths = byExactPath.get(candidate.path);
    if (exactPaths) exactPaths.push(candidate);
    else byExactPath.set(candidate.path, [candidate]);
    addSuffixes(bySuffixFile, candidate.filePath, candidate);
    addSuffixes(bySuffixPath, candidate.path, candidate);
  }
  return (name: string, fromPath?: string): T | undefined => {
    const trimmed = name.trim();
    const exact = trimmed.startsWith("/");
    const stripped = trimmed.replace(/^\.?\/+/, "");
    const hasExt = isMarkdownPath(stripped);
    const wantedFile = stripped.toLocaleLowerCase();
    const wanted = withoutExtension(stripped).toLocaleLowerCase();
    if (!wanted) return;
    const folder = parentPath(fromPath ?? "").toLocaleLowerCase();
    if (exact) {
      const exactMatch =
        (hasExt ? pickBest(byExactFile.get(wantedFile), folder) : undefined) ??
        pickBest(byExactPath.get(wanted), folder);
      if (exactMatch) return exactMatch;
    }
    return (
      (hasExt ? pickBest(bySuffixFile.get(wantedFile), folder) : undefined) ??
      pickBest(bySuffixPath.get(wanted), folder)
    );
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

/** What a note links to, before its links are resolved against the vault. */
export interface NoteLinks {
  wikiNames: string[];
  relativePaths: string[];
}

/** The wiki links and relative Markdown links in a note's text. */
export function noteLinks(markdown: string): NoteLinks {
  const links: NoteLinks = { wikiNames: [], relativePaths: [] };
  if (!markdown.includes("[[") && !/\]\s*[:(]/.test(markdown)) return links;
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
  visitProse(tree, (node: SourceNode) => {
    if (node.type === "text") {
      for (const match of (node.value ?? "").matchAll(WIKI_LINK)) {
        if (
          match[1] ||
          literalAt(node, match.index, 2) ||
          literalAt(node, match.index + match[0].length - 2, 2)
        )
          continue;
        const { name } = splitWikiTarget(match[2]!);
        if (name) links.wikiNames.push(name);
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
    links.relativePaths.push(decodePath(path));
  });
  return links;
}

/** Whether `links`, found in the note at `sourcePath`, lead to `target`. */
export function linksReach<T extends LinkableNote>(
  links: NoteLinks,
  sourcePath: string,
  target: T,
  resolve: WikiLinkResolver<T>,
): boolean {
  const targetPath = noteFilePath(target).toLocaleLowerCase();
  const folder = parentPath(sourcePath);
  return (
    links.wikiNames.some((name) => resolve(name, sourcePath)?.id === target.id) ||
    links.relativePaths.some(
      (path) => resolveRelativePath(folder, path)?.toLocaleLowerCase() === targetPath,
    )
  );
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
      const replacement = [stem, full, `/${full}`, path, `/${path}`].find(
        (candidate) => resolveNext(candidate, nextPath)?.id === next.id,
      );
      if (!replacement) return match;
      return match.replace(
        target,
        replacement + target.slice(target.indexOf("#") < 0 ? target.length : target.indexOf("#")),
      );
    }),
  );
}

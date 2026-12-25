import {
  mapMarkdownProse,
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

function pickBest<T extends LinkableNote>(
  candidates: IndexedNote<T>[],
  folder: string,
): T | undefined {
  let best: IndexedNote<T> | undefined;
  for (const candidate of candidates) {
    const order =
      best &&
      (Number(best.folder === folder) - Number(candidate.folder === folder) ||
        candidate.path.length - best.path.length ||
        candidate.path.localeCompare(best.path));
    if (order === undefined || order < 0) best = candidate;
  }
  return best?.note;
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

/**
 * Finds the note a wiki link names. A leading slash prefers an exact vault-relative path and falls
 * back to standard matching if none exists. Explicit Markdown extensions prefer matching filenames.
 * Ties prefer the linking note's folder, then the shortest path.
 */
export function createWikiLinkResolver<T extends LinkableNote>(notes: T[]): WikiLinkResolver<T> {
  const byFile = new Map<string, IndexedNote<T>[]>();
  const byPath = new Map<string, IndexedNote<T>[]>();
  for (const note of notes) {
    const filePath = noteFilePath(note).toLocaleLowerCase();
    const path = withoutExtension(filePath);
    const candidate = { note, filePath, path, folder: parentPath(path) };
    addSuffixes(byFile, filePath, candidate);
    addSuffixes(byPath, path, candidate);
  }
  return (name, fromPath) => {
    const trimmed = name.trim();
    const wantedFile = trimmed.replace(/^\.?\/+/, "").toLocaleLowerCase();
    const wanted = withoutExtension(wantedFile);
    if (!wanted) return;
    const files = byFile.get(wantedFile) ?? [];
    const paths = byPath.get(wanted) ?? [];
    const best = (candidates: IndexedNote<T>[]) =>
      pickBest(candidates, parentPath(fromPath ?? "").toLocaleLowerCase());
    const exact = trimmed.startsWith("/")
      ? (best(files.filter(({ filePath }) => filePath === wantedFile)) ??
        best(paths.filter(({ path }) => path === wanted)))
      : undefined;
    return exact ?? best(files) ?? best(paths);
  };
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
export function createWikiLinkMover<T extends LinkableNote>(previousNotes: T[], nextNotes: T[]) {
  const resolvePrevious = createWikiLinkResolver(previousNotes);
  const resolveNext = createWikiLinkResolver(nextNotes);
  const nextById = new Map(nextNotes.map((note) => [note.id, note]));
  return (markdown: string, previousPath: string, nextPath: string): string => {
    if (!markdown.includes("[[")) return markdown;
    return mapMarkdownProse(markdown, (prose) =>
      prose.replace(WIKI_LINK, (match: string, embed: string, target: string) => {
        if (embed) return match;
        const { name } = splitWikiTarget(target);
        const previous = resolvePrevious(name, previousPath);
        const next = previous ? nextById.get(previous.id) : undefined;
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
  };
}

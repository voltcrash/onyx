import { extend } from "#lib/extend.ts";
import type { EditorSelection } from "#lib/markdown-editor.ts";
import { findTextMatches } from "#lib/find-replace.ts";
import type { MarkdownEditor } from "#lib/markdown-editor.ts";
import { tick } from "svelte";

export interface FindReplaceHost {
  markdown(): string;
  canEdit(): boolean;
  editor(): MarkdownEditor | undefined;
  editorSelection(): EditorSelection | undefined;
  /** Shows the source pane when a single-pane layout is showing the rendered one. */
  revealSource(): void;
  /** Opens the sidebar for the find panel and returns a callback that puts it back. */
  openSidebar(): () => void;
  restoreFocus(opener: HTMLElement | undefined): void;
}

class FindState {
  isOpen = $state(false);
  query = $state("");
  replacement = $state("");
  matchCase = $state(false);
  wholeWord = $state(false);
  input: HTMLInputElement | undefined = $state();
  replaceInput: HTMLInputElement | undefined = $state();
}

/** Find and replace within the active note. */
export function createFindReplace(host: FindReplaceHost) {
  const self = new FindState();
  let matchIndex = $state(-1);
  let opener: HTMLElement | undefined;
  let restoreSidebar: (() => void) | undefined;
  let navigationSequence = 0;
  let disposed = false;

  const matches = $derived(
    findTextMatches(host.markdown(), self.query, {
      matchCase: self.matchCase,
      wholeWord: self.wholeWord,
    }),
  );
  const activeMatch = $derived(
    matches.length > 0 ? Math.min(Math.max(matchIndex, 0), matches.length - 1) : -1,
  );

  function focusMatch(index: number, sequence = navigationSequence, attempts = 0): void {
    if (disposed || !self.isOpen || sequence !== navigationSequence) return;
    const match = matches[index];
    if (!match) return;

    host.revealSource();
    const target = host.editor();
    if (!target) {
      if (attempts >= 2) return;
      void tick().then(() => focusMatch(index, sequence, attempts + 1));
      return;
    }

    target.revealRange(match.start, match.end);
  }

  function queueNavigation(): void {
    const sequence = ++navigationSequence;
    void tick().then(() => {
      if (sequence !== navigationSequence || !self.isOpen || activeMatch < 0) return;
      focusMatch(activeMatch, sequence);
    });
  }

  function restartMatches(): void {
    matchIndex = self.query ? 0 : -1;
    queueNavigation();
  }

  function moveMatch(direction: 1 | -1): void {
    if (matches.length === 0) return;
    const current = activeMatch < 0 ? (direction > 0 ? -1 : 0) : activeMatch;
    matchIndex = (current + direction + matches.length) % matches.length;
    queueNavigation();
  }

  function openFind(): void {
    if (disposed) return;
    if (self.isOpen) {
      requestAnimationFrame(() => {
        self.input?.focus();
        self.input?.select();
      });
      return;
    }
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const selection = host.editorSelection();
    if (selection && selection.start !== selection.end) {
      self.query = host.markdown().slice(selection.start, selection.end);
    }
    matchIndex = self.query ? 0 : -1;
    restoreSidebar = host.openSidebar();
    self.isOpen = true;
    const sequence = ++navigationSequence;
    void tick().then(() => {
      if (sequence !== navigationSequence || !self.isOpen) return;
      self.input?.focus();
      self.input?.select();
      if (activeMatch >= 0) focusMatch(activeMatch, sequence);
    });
  }

  function closeFind(): void {
    if (!self.isOpen) return;
    const restore = restoreSidebar;
    restoreSidebar = undefined;
    self.isOpen = false;
    navigationSequence += 1;
    restore?.();
    const previousOpener = opener;
    opener = undefined;
    host.restoreFocus(previousOpener);
  }

  function replace(): void {
    const match = matches[activeMatch];
    const editor = host.editor();
    if (!match || !host.canEdit() || !editor) return;
    editor.setSelectionRange(match.start, match.end);
    const markdown = host.markdown();
    const nextValue = markdown.slice(0, match.start) + self.replacement + markdown.slice(match.end);
    const nextMatches = findTextMatches(nextValue, self.query, {
      matchCase: self.matchCase,
      wholeWord: self.wholeWord,
    });
    const nextIndex = nextMatches.findIndex(
      (candidate) => candidate.start >= match.start + self.replacement.length,
    );
    editor.edit(nextValue);
    matchIndex = nextMatches.length === 0 ? -1 : nextIndex >= 0 ? nextIndex : 0;
    queueNavigation();
  }

  function replaceAll(): void {
    const editor = host.editor();
    if (matches.length === 0 || !host.canEdit() || !editor) return;
    const current = matches;
    editor.setSelectionRange(current[0]!.start, current.at(-1)!.end);
    const markdown = host.markdown();
    let nextValue = "";
    let position = 0;
    for (const match of current) {
      nextValue += markdown.slice(position, match.start) + self.replacement;
      position = match.end;
    }
    nextValue += markdown.slice(position);
    const nextMatches = findTextMatches(nextValue, self.query, {
      matchCase: self.matchCase,
      wholeWord: self.wholeWord,
    });
    editor.edit(nextValue);
    matchIndex = nextMatches.length > 0 ? 0 : -1;
    queueNavigation();
  }

  return extend(self, {
    get matches() {
      return matches;
    },
    get activeMatch() {
      return activeMatch;
    },
    open: openFind,
    close: closeFind,
    dispose: () => {
      disposed = true;
      closeFind();
      navigationSequence += 1;
    },
    toggle: () => (self.isOpen ? closeFind() : openFind()),
    setQuery: (value: string) => {
      self.query = value;
      restartMatches();
    },
    setReplacement: (value: string) => {
      self.replacement = value;
    },
    setMatchCase: (value: boolean) => {
      self.matchCase = value;
      restartMatches();
    },
    setWholeWord: (value: boolean) => {
      self.wholeWord = value;
      restartMatches();
    },
    previous: () => moveMatch(-1),
    next: () => moveMatch(1),
    replace,
    replaceAll,
  });
}

import { createLazyResource } from "#lib/lazy-resource.ts";
import {
  renderMarkdownBlocks as renderLiteMarkdownBlocks,
  type RenderedBlock,
} from "#lib/markdown-lite.ts";
import {
  createMarkdownRenderWorker,
  type MarkdownRenderWorker,
  type RenderedPreview,
} from "#lib/markdown-render-worker.ts";
import type { LocalAttachmentUrl } from "#lib/markdown-utils.ts";
import { noteOutline } from "#lib/note-insights.ts";
import { track } from "#lib/track.ts";
import { untrack } from "svelte";

type MarkdownModule = typeof import("#lib/markdown.ts");

interface PreviewKey {
  source: string;
  attachments: LocalAttachmentUrl[];
  noteSourcePath: string | undefined;
}

interface WorkerPreview extends PreviewKey, RenderedPreview {}

export interface PreviewRendererHost {
  source(): string;
  attachments(): LocalAttachmentUrl[];
  noteSourcePath(): string | undefined;
  resolveAttachmentUrl: (destination: string) => string | undefined;
}

/**
 * Keeps the last full preview during edits while the worker prepares its replacement.
 * The lite renderer handles first paint; unavailable workers use the main-thread parser.
 */
export function createPreviewRenderer(host: PreviewRendererHost) {
  let markdownModule: MarkdownModule | undefined;
  const markdownResource = createLazyResource(() =>
    import("#lib/markdown.ts").then((module) => {
      markdownModule = module;
      revision += 1;
      return module;
    }),
  );
  let revision = $state(0);
  // Undefined until first needed, and null once workers prove unavailable.
  let renderWorker: MarkdownRenderWorker | null | undefined;
  let workerPreview = $state.raw<WorkerPreview>();
  let pendingWorkerPreview: (PreviewKey & { done: Promise<void> }) | undefined;
  let renderSequence = 0;
  let displayedSequence = 0;
  let disposed = false;

  const displayed = $derived.by(() => {
    track(revision);
    const preview = workerPreview;
    return preview &&
      renderWorker !== null &&
      preview.noteSourcePath === host.noteSourcePath() &&
      preview.attachments === host.attachments()
      ? preview
      : undefined;
  });
  const blocks = $derived.by(() => {
    if (!displayed) track(revision);
    return (displayed?.blocks ?? renderOnPage(host.source())).filter((block) => block.element);
  });
  const html = $derived(blocks.map((block) => block.html));
  const lines = $derived(blocks.map((block) => block.lines));
  // The worker reads the outline while rendering, which spares the page a parse for every edit.
  const outline = $derived(displayed ? displayed.outline : noteOutline(host.source()));

  $effect(() => {
    const source = host.source();
    const attachments = host.attachments();
    const noteSourcePath = host.noteSourcePath();
    untrack(() => void render(source, { attachments, noteSourcePath }));
  });

  function loadMarkdownModule(): Promise<MarkdownModule> {
    return markdownResource.load();
  }

  // Only first paint uses lite output; edits retain full blocks until the worker answers.
  function renderOnPage(source: string): RenderedBlock[] {
    return (
      (renderWorker === null
        ? markdownModule?.renderMarkdownBlocks(source, host.resolveAttachmentUrl)
        : undefined) ?? renderLiteMarkdownBlocks(source, host.resolveAttachmentUrl)
    );
  }

  function worker(): MarkdownRenderWorker | undefined {
    if (renderWorker === undefined) renderWorker = createMarkdownRenderWorker() ?? null;
    if (renderWorker?.failed) renderWorker = null;
    return renderWorker ?? undefined;
  }

  function matches(
    preview: PreviewKey,
    source: string,
    attachments = host.attachments(),
    noteSourcePath = host.noteSourcePath(),
  ): boolean {
    return (
      preview.source === source &&
      preview.attachments === attachments &&
      preview.noteSourcePath === noteSourcePath
    );
  }

  async function render(
    source: string,
    context = { attachments: host.attachments(), noteSourcePath: host.noteSourcePath() },
  ): Promise<void> {
    if (disposed) return;
    const { attachments, noteSourcePath } = context;
    if (workerPreview && matches(workerPreview, source, attachments, noteSourcePath)) {
      // Returning to the displayed content invalidates any different render still in flight.
      if (pendingWorkerPreview) {
        displayedSequence = ++renderSequence;
        pendingWorkerPreview = undefined;
      }
      return;
    }
    const pending = pendingWorkerPreview;
    if (pending && matches(pending, source, attachments, noteSourcePath)) return pending.done;
    const done = renderInWorker(source, attachments, noteSourcePath, ++renderSequence);
    const request = { source, attachments, noteSourcePath, done };
    pendingWorkerPreview = request;
    try {
      await done;
    } finally {
      if (pendingWorkerPreview === request) pendingWorkerPreview = undefined;
    }
  }

  async function renderInWorker(
    source: string,
    attachments: LocalAttachmentUrl[],
    noteSourcePath: string | undefined,
    sequence: number,
  ): Promise<void> {
    const current = worker();
    if (current) {
      try {
        const rendered = await current.render({ source, noteSourcePath, attachments });
        if (!disposed && current === renderWorker && rendered && sequence > displayedSequence) {
          displayedSequence = sequence;
          workerPreview = { source, attachments, noteSourcePath, ...rendered };
        }
        return;
      } catch {
        current.dispose();
        if (disposed) return;
        renderWorker = null;
        workerPreview = undefined;
        revision += 1;
      }
    }
    if (disposed) return;
    await loadMarkdownModule().catch(() => undefined);
  }

  return {
    get html() {
      return html;
    },
    get lines() {
      return lines;
    },
    get outline() {
      return outline;
    },
    /** The text the outline's offsets point into, which can trail the editor by a render. */
    get outlineSource() {
      return displayed ? displayed.source : host.source();
    },
    render,
    loadMarkdownModule,
    ensureFullParser(): void {
      if (worker()) return;
      if (!markdownModule) void loadMarkdownModule().catch(() => undefined);
    },
    invalidate(): void {
      revision += 1;
    },
    dispose(): void {
      disposed = true;
      renderSequence += 1;
      renderWorker?.dispose();
      renderWorker = null;
    },
  };
}

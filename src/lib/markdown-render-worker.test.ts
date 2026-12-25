import { describe, expect, it, vi } from "vite-plus/test";
import {
  MarkdownRenderWorker,
  type MarkdownRenderRequest,
  type MarkdownRenderResponse,
  type MarkdownWorkerPort,
} from "./markdown-render-worker.js";

class FakePort implements MarkdownWorkerPort {
  readonly requests: MarkdownRenderRequest[] = [];
  terminated = false;
  #listeners = new Map<string, Array<(event: never) => void>>();

  postMessage(message: MarkdownRenderRequest): void {
    this.requests.push(message);
  }

  addEventListener(type: string, listener: (event: never) => void): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }

  terminate(): void {
    this.terminated = true;
  }

  reply(response: MarkdownRenderResponse): void {
    for (const listener of this.#listeners.get("message") ?? []) {
      listener({ data: response } as never);
    }
  }

  crash(): void {
    for (const listener of this.#listeners.get("error") ?? [])
      listener(new Event("error") as never);
  }
}

const job = (source: string) => ({ source, attachments: [] });
const block = (html: string) => ({ html, element: true });
const preview = (...blocks: ReturnType<typeof block>[]) => ({ blocks, outline: [] });

describe("MarkdownRenderWorker", () => {
  it("keeps only the newest waiting render while one is running", async () => {
    const port = new FakePort();
    const worker = new MarkdownRenderWorker(port);
    const first = worker.render(job("a"));
    const superseded = worker.render(job("b"));
    const latest = worker.render(job("c"));

    expect(port.requests.map((request) => request.source)).toEqual(["a"]);
    await expect(superseded).resolves.toBeUndefined();

    port.reply({ id: port.requests[0]!.id, ...preview(block("<p>a</p>")) });
    await expect(first).resolves.toEqual(preview(block("<p>a</p>")));
    expect(port.requests.map((request) => request.source)).toEqual(["a", "c"]);

    port.reply({ id: port.requests[1]!.id, ...preview(block("<p>c</p>")) });
    await expect(latest).resolves.toEqual(preview(block("<p>c</p>")));
  });

  it("rejects pending and later renders once the worker fails", async () => {
    const port = new FakePort();
    const worker = new MarkdownRenderWorker(port);
    const running = worker.render(job("a"));
    const waiting = worker.render(job("b"));
    port.crash();

    await expect(running).rejects.toThrow("failed");
    await expect(waiting).rejects.toThrow("failed");
    await expect(worker.render(job("c"))).rejects.toThrow("failed");
    expect(worker.failed).toBe(true);
  });

  it("rejects a render the worker reports as failed and moves on", async () => {
    const port = new FakePort();
    const worker = new MarkdownRenderWorker(port);
    const broken = worker.render(job("a"));
    const next = worker.render(job("b"));
    port.reply({ id: port.requests[0]!.id, error: "boom" });

    await expect(broken).rejects.toThrow("boom");
    port.reply({ id: port.requests[1]!.id, ...preview() });
    await expect(next).resolves.toEqual(preview());
  });
});

it("terminates a worker that stops replying and rejects its queue", async () => {
  vi.useFakeTimers();
  try {
    const port = new FakePort();
    const worker = new MarkdownRenderWorker(port);
    const running = expect(worker.render(job("a"))).rejects.toThrow("timed out");
    const queued = expect(worker.render(job("b"))).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(15_000);
    await Promise.all([running, queued]);
    expect(port.terminated).toBe(true);
    port.reply({ id: 1, ...preview(block("late")) });
    expect(worker.failed).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

import { describe, expect, it } from "vite-plus/test";

import {
  createSearchPostings,
  diffSearchPostings,
  orderedBackupOperations,
  shouldRecordSnapshot,
  type SearchDocument,
  type SearchPosting,
} from "./database.js";

describe("createSearchPostings", () => {
  it("indexes Unicode terms and tracks field weights", () => {
    const document: SearchDocument = {
      noteId: "note-1",
      title: "project aurora",
      body: "aurora research नमस्ते aurora",
      tags: ["research"],
      updatedAt: "2026-09-05T00:00:00.000Z",
    };

    expect(createSearchPostings(document)).toEqual(
      expect.arrayContaining([
        {
          term: "aurora",
          noteId: "note-1",
          titleMatches: 1,
          bodyMatches: 2,
          tagMatches: 0,
        },
        {
          term: "research",
          noteId: "note-1",
          titleMatches: 0,
          bodyMatches: 1,
          tagMatches: 1,
        },
        {
          term: "नमस्ते",
          noteId: "note-1",
          titleMatches: 0,
          bodyMatches: 1,
          tagMatches: 0,
        },
      ]),
    );
  });
});

describe("diffSearchPostings", () => {
  const posting = (term: string, bodyMatches: number): SearchPosting => ({
    term,
    noteId: "note-1",
    titleMatches: 0,
    bodyMatches,
    tagMatches: 0,
  });

  it("writes only new or changed terms and removes vanished ones", () => {
    expect(
      diffSearchPostings(
        [posting("kept", 1), posting("changed", 1), posting("gone", 2)],
        [posting("kept", 1), posting("changed", 2), posting("added", 1)],
      ),
    ).toEqual({ removed: ["gone"], written: [posting("changed", 2), posting("added", 1)] });
  });
});

it("orders same-millisecond backup changes by their persisted sequence", () => {
  const operation = {
    kind: "note:upsert" as const,
    entityId: "n",
    noteId: "n",
    path: "notes/n.md",
    revision: 1,
    createdAt: "same",
  };
  expect(
    orderedBackupOperations([
      { ...operation, id: "a", sequence: 2 },
      { ...operation, id: "z", sequence: 1 },
    ]).map((op) => op.id),
  ).toEqual(["z", "a"]);
});

describe("snapshot throttling", () => {
  const versions = [
    { id: "one", noteId: "note", markdown: "first", createdAt: "2026-11-14T00:00:00.000Z" },
  ];
  it("keeps the first version and waits five minutes between edits", () => {
    expect(shouldRecordSnapshot([], "first", versions[0]!.createdAt)).toBe(true);
    expect(shouldRecordSnapshot(versions, "second", "2026-11-14T00:04:59.999Z")).toBe(false);
    expect(shouldRecordSnapshot(versions, "second", "2026-11-14T00:05:00.000Z")).toBe(true);
  });
  it("preserves destructive rewrites immediately without duplicate content", () => {
    expect(shouldRecordSnapshot(versions, "second", "2026-11-14T00:00:01.000Z", true)).toBe(true);
    expect(shouldRecordSnapshot(versions, "first", "2026-11-14T00:06:00.000Z", true)).toBe(false);
  });
});

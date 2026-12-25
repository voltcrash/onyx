import { expect, it } from "vite-plus/test";
import type { AttachmentMetadata } from "#lib/storage/types.ts";
import type { Vault } from "#lib/storage/vault.ts";
import { createFileTreeController } from "./file-tree-controller.svelte.ts";

it("keeps a trashed note's attachments when its empty-looking folder is deleted", async () => {
  const tree = {
    notes: [{ id: "note", sourcePath: "Note.md", deletedAt: "2026-01-01T00:00:00.000Z" }],
    attachments: [{ id: "image", noteId: "note", sourcePath: "Attachments/image.png" }],
    folders: [{ id: "folder", path: "Attachments" }],
  };
  const visible: AttachmentMetadata[] = [];
  const vault = {
    listAttachments: async () => visible,
    updateFileTree: async (update: (current: typeof tree) => void) => update(tree),
  } as unknown as Vault;
  const files = createFileTreeController({
    vault,
    attachmentFolder: "Attachments",
    activeNoteId: "",
    transfer: { transferState: "idle" },
    settleDraft: async () => true,
    refreshFileTree: async () => [],
  } as unknown as Parameters<typeof createFileTreeController>[0]);

  await files.deleteFolder("Attachments");

  expect(tree.folders).toEqual([]);
  expect(tree.attachments).toHaveLength(1);
});

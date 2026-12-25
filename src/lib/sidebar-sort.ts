import type { SidebarSort } from "./browser-storage.ts";
import { fileStem, noteFilePath } from "./paths.ts";
import type { NoteMetadata } from "./storage/types.ts";

type SortableNote = Pick<
  NoteMetadata,
  "id" | "title" | "sourcePath" | "pinned" | "createdAt" | "updatedAt"
>;
const noteNames = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function compareNames(left: SortableNote, right: SortableNote): number {
  return noteNames.compare(
    left.title || fileStem(noteFilePath(left)),
    right.title || fileStem(noteFilePath(right)),
  );
}

export function compareSidebarNotes(
  left: SortableNote,
  right: SortableNote,
  sort: SidebarSort,
): number {
  const pinned = Number(right.pinned === true) - Number(left.pinned === true);
  if (pinned) return pinned;
  // Dates are ISO strings, so their text order is their time order.
  const order =
    sort.by === "name"
      ? compareNames(left, right)
      : Number(left[sort.by] > right[sort.by]) - Number(left[sort.by] < right[sort.by]);
  return (
    (sort.direction === "asc" ? order : -order) ||
    (sort.by === "name" ? 0 : compareNames(left, right)) ||
    noteFilePath(left).localeCompare(noteFilePath(right)) ||
    left.id.localeCompare(right.id)
  );
}

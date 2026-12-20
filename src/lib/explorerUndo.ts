// The undo step of an Explorer Delete or Discard changes (spec #409): what the store
// keeps, in memory only, to take back the latest one, and where a request goes back.
import type { FileEdit, SourceEdit } from "./textViews.svelte";
import type { HttpFile, Request } from "./types";

/** A request a Delete removed from its file. */
export interface DeletedRequest {
  path: string;
  /** As it was removed, with the text that preceded it (`leading`), which went on to what followed it. */
  request: Request;
  /** The request that preceded it then (null: it was the first). */
  after: string | null;
  /** Whether the Delete saved its file (it was clean): Undo saves it back. */
  saved: boolean;
}

/** A document's unsaved state: what Discard changes threw away, or what a trashed file held. */
export interface UnsavedDoc {
  path: string;
  file: HttpFile;
  orphans: Request[];
  /** The snapshots its requests were last saved as, for the orphans among them. */
  saved: Record<string, string>;
  sources: Record<string, SourceEdit>;
  fileText: FileEdit | null;
}

/** A folder or file a Delete moved to the trash. */
export interface TrashedPath {
  path: string;
  /** The unsaved edits of its documents (it, or the files under it), lost from the window with it. */
  unsaved: UnsavedDoc[];
  /**
   * What the backend reported for the item in the trash, which a restore names. Not
   * reported yet: restoring trashed items is #416, which plugs in here and in the
   * store's `restoreTrashed`.
   */
  item?: unknown;
}

/** A Request file whose unsaved edits Discard changes threw away. */
export interface DiscardedDoc {
  before: UnsavedDoc;
  /** The document's saved state right after the discard (`savedState`): Undo restores only while it's still so. */
  savedAfter: string;
}

/** A request whose unsaved edits Discard changes threw away (the rest of its file kept its own). */
export interface DiscardedRequest {
  path: string;
  request: Request;
  /** Held by an Orphaned tab, not in the file. */
  orphan: boolean;
  /** The request that preceded it in the file (null: it was the first), where it goes back if the discard dropped it. */
  after: string | null;
  source: SourceEdit | null;
}

/** The latest Explorer Delete or Discard changes, as Undo takes it back. */
export type UndoStep =
  | { action: "delete"; requests: DeletedRequest[]; trashed: TrashedPath[] }
  | { action: "discard"; docs: DiscardedDoc[]; requests: DiscardedRequest[] };

/** The Edit menu's Undo item while the Explorer has focus and `step` can be undone. */
export function undoLabel(step: UndoStep | null): string | null {
  if (!step) return null;
  return step.action === "delete" ? "Undo Delete" : "Undo Discard";
}

/**
 * Puts `request` back in `file`: after request `after` if that's still there, else at the
 * end of the file (at its start, when nothing preceded it). With `fromNext`, its leading
 * text went on to what followed it when it was removed, and comes back off it if it's
 * still there; otherwise the request keeps it.
 */
export function putBack(file: HttpFile, request: Request, after: string | null, fromNext: boolean) {
  const at = after === null ? 0 : file.requests.findIndex((r) => r._key === after) + 1 || file.requests.length;
  const lead = request.leading;
  if (fromNext && lead) {
    const next = file.requests[at];
    if (next?.leading.startsWith(lead)) next.leading = next.leading.slice(lead.length);
    else if (!next && file.trailing.startsWith(lead)) file.trailing = file.trailing.slice(lead.length);
  }
  file.requests.splice(at, 0, request);
}

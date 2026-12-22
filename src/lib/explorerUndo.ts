// The undo step of an Explorer Delete or Discard changes (spec #409): what the store
// keeps, in memory only, to take back the latest one, and how Undo puts it back
// through the store (`UndoHost`, as RunnerStore works through RunnerHost).
import { inPlaceOf } from "./requestOrder";
import { api, errorMessage } from "./api";
import { basename, displayName } from "./http";
import { wording } from "./platform";
import type { FileEdit, SourceEdit } from "./textViews.svelte";
import type { Doc } from "./store.svelte";
import { isRequestFile } from "./tree";
import type { HttpFile, Request } from "./types";

/** A request as a Delete or Discard changes found it, in the file at `path`. */
interface RequestBefore {
  path: string;
  request: Request;
  /** The request that preceded it in the file then (null: it was the first), where it goes back if it's gone. */
  after: string | null;
}

/** A request a Delete removed from its file, `request` with the text that preceded it (`leading`), which went on to what followed it. */
export interface DeletedRequest extends RequestBefore {
  /** The request that followed it then, which that text went to (null: it was the last, and the file's `trailing` has it). */
  next: string | null;
  /** Whether the Delete saved its file (it was clean): Undo saves it back. */
  saved: boolean;
}

/** A document's unsaved state: what Discard changes threw away. */
export interface UnsavedDoc {
  path: string;
  file: HttpFile;
  orphans: Request[];
  /** The snapshots its requests were last saved as, for the orphans among them. */
  saved: Record<string, string>;
  sources: Record<string, SourceEdit>;
  fileText: FileEdit | null;
  /** As the document's. */
  textHandedOn?: string[];
}

/** A folder or file a Delete moved to the trash. */
export interface TrashedPath {
  path: string;
  /** Its documents (it, or the files under it) that had unsaved edits, as they were: Undo gives them back. */
  unsaved: Doc[];
  /** The backend's identifier of the item in the trash, which a restore names; null where it can't be found again (the trash didn't say where it went). */
  item: string | null;
}

/** A Request file whose unsaved edits Discard changes threw away. */
export interface DiscardedDoc {
  before: UnsavedDoc;
  /** The document's saved state right after the discard (`savedState`): Undo restores only while it's still so. */
  savedAfter: string;
}

/** A request whose unsaved edits Discard changes threw away (the rest of its file kept its own). */
export interface DiscardedRequest extends RequestBefore {
  /** Held by an Orphaned tab, not in the file. */
  orphan: boolean;
  source: SourceEdit | null;
  /** A reorder since took the text before the request, or gave it some: that's the file's, and Undo leaves it. */
  textChangedHands?: boolean;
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

/** `step` once a reorder of the file at `path` changed the text before requests `keys`. */
export const textChangedHands = (step: Extract<UndoStep, { action: "discard" }>, path: string, keys: string[]): UndoStep => ({
  ...step,
  requests: step.requests.map((r) => (r.path === path && keys.includes(r.request._key!) ? { ...r, textChangedHands: true } : r)),
});

/**
 * Puts `request` back in `file`: after request `after` if that's still there, else at the
 * end of the file (at its start, when nothing preceded it). With `next`, its leading text
 * went on to request `next` when it was removed (null: the file's `trailing`), and comes
 * back off it if it's still there, else off the text a reorder left it in; otherwise the
 * request keeps it. The request goes back right after the text.
 */
export function putBack(file: HttpFile, request: Request, after: string | null, next?: string | null) {
  let at = after === null ? 0 : file.requests.findIndex((r) => r._key === after) + 1 || file.requests.length;
  const lead = request.leading;
  if (next !== undefined && lead) {
    const holds = (r: Request | undefined) => !!r?.leading.startsWith(lead);
    const inTrailing = file.trailing.startsWith(lead);
    // Another divider may have the same text: the one it went to comes first.
    const taker = file.requests.findIndex((r) => r._key === next && holds(r));
    const holder = taker >= 0 ? taker : next === null && inTrailing ? -1 : holds(file.requests[at]) ? at : file.requests.findIndex(holds);
    if (holder >= 0) {
      at = holder;
      file.requests[at].leading = file.requests[at].leading.slice(lead.length);
    } else if (inTrailing) {
      at = file.requests.length;
      file.trailing = file.trailing.slice(lead.length);
    }
  }
  file.requests.splice(at, 0, request);
}

/** What Undo needs of the store: its documents, and the ways it changes them and the tree. */
export interface UndoHost {
  readonly docs: Record<string, Doc>;
  /** The document of the Request file at `path`, read from disk if it isn't open. */
  readDoc(path: string): Promise<Doc | null>;
  /** Whether a view of the file at `path` holds text that doesn't parse, typed a moment before included, refusing changes from outside it. */
  blocked(path: string): Promise<boolean>;
  isDocDirty(path: string): boolean;
  isRequestDirty(path: string, key: string): boolean;
  findRequest(path: string, key: string): Request | undefined;
  /** Makes a change to requests from outside their tabs (`AppStore.fromElsewhere`). */
  fromElsewhere(change: () => void): void;
  /** Makes such a change to the file at `path`, saving it straight away if it was clean (`AppStore.changeFile`). Null when the document went meanwhile. */
  changeFile<T>(path: string, change: (file: HttpFile) => T): Promise<T | null>;
  refreshTree(): Promise<void>;
  loadEnvironments(): Promise<void>;
  /** The app put back `path` (no watcher event follows): the Problems panel looks at it again. */
  problemsChanged(path: string): void;
  /** Whether `file`, fresh from disk, is still what `doc` was last loaded or saved as. */
  matchesSaved(doc: Doc, file: HttpFile): boolean;
  /** `doc`'s saved state, which a Discard's undo step compares (`DiscardedDoc.savedAfter`). */
  savedState(doc: Doc): string;
}

/** Puts back the requests a Delete removed and the items it trashed; what couldn't be, said. */
export async function undoDelete(host: UndoHost, step: Extract<UndoStep, { action: "delete" }>): Promise<string[]> {
  const failed: string[] = [];
  for (const path of new Set(step.requests.map((r) => r.path))) {
    const removed = step.requests.filter((r) => r.path === path);
    const doc = await host.readDoc(path);
    if (!doc || doc.missing) {
      failed.push(`${basename(path)} is gone`);
      continue;
    }
    if (await host.blocked(path)) {
      failed.push(`${basename(path)} has text that doesn't parse`);
      continue;
    }
    const putAllBack = (file: HttpFile) => {
      // Last removed first: each went back from where the ones after it left the file.
      for (const r of [...removed].reverse()) {
        if (!file.requests.some((q) => q._key === r.request._key)) putBack(file, structuredClone(r.request), r.after, r.next);
      }
      return true;
    };
    // Removed as unsaved edits, they come back as unsaved edits.
    if (!removed.some((r) => r.saved)) host.fromElsewhere(() => putAllBack(doc.file));
    else if (!(await host.changeFile(path, putAllBack))) failed.push(`${basename(path)} is gone`);
  }
  const restored: TrashedPath[] = [];
  for (const t of step.trashed) {
    const why = await restoreTrashed(t);
    if (why) failed.push(why);
    else restored.push(t);
  }
  if (restored.length) {
    await host.refreshTree();
    if (!restored.every((t) => isRequestFile(t.path))) await host.loadEnvironments();
    for (const t of restored) {
      host.problemsChanged(t.path);
      for (const doc of t.unsaved) {
        const why = await giveBackUnsaved(host, doc);
        if (why) failed.push(why);
      }
    }
  }
  return failed;
}

/** Restores folder or file `t` from the trash to its path, never over anything there; why not, if it can't. */
async function restoreTrashed(t: TrashedPath): Promise<string | null> {
  const name = `"${basename(t.path)}"`;
  if (t.item === null) return `${name} is in ${wording().trash}`;
  try {
    const outcome = await api.restoreFromTrash(t.item, t.path);
    if (outcome === "pathTaken") return `${name}'s path is taken`;
    if (outcome === "notInTrash") return `${name} is no longer in ${wording().trash}`;
    return null;
  } catch (e) {
    return `${name} (${errorMessage(e)})`;
  }
}

/** A restored file's document `before` gets its unsaved edits back, while the file is still as it was saved then. */
async function giveBackUnsaved(host: UndoHost, before: Doc): Promise<string | null> {
  let file: HttpFile;
  try {
    file = await api.readHttpFile(before.path);
  } catch {
    return `${basename(before.path)} is gone`;
  }
  if (host.docs[before.path] || !host.matchesSaved(before, file)) return `${basename(before.path)} has been changed since`;
  host.fromElsewhere(() => (host.docs[before.path] = structuredClone(before)));
  return null;
}

/** Gives the documents and requests a Discard changes threw away their unsaved edits back, where nothing changed since. */
export function undoDiscard(host: UndoHost, step: Extract<UndoStep, { action: "discard" }>): string[] {
  const failed: string[] = [];
  for (const { before, savedAfter } of step.docs) {
    const doc = host.docs[before.path];
    if (!doc || host.savedState(doc) !== savedAfter || host.isDocDirty(before.path)) {
      failed.push(`${basename(before.path)} has been changed since`);
      continue;
    }
    const orphanSaved = Object.fromEntries(before.orphans.filter((r) => r._key! in before.saved).map((r) => [r._key!, before.saved[r._key!]]));
    host.fromElsewhere(
      () =>
        (host.docs[before.path] = {
          ...doc,
          file: structuredClone(before.file),
          orphans: structuredClone(before.orphans),
          saved: { ...orphanSaved, ...doc.saved },
          sources: { ...before.sources },
          fileText: before.fileText,
          textHandedOn: before.textHandedOn,
        }),
    );
  }
  for (const r of step.requests) {
    const doc = host.docs[r.path];
    const now = host.findRequest(r.path, r.request._key!);
    // Source text that doesn't parse has the text before the request in it, which is another's now.
    const sourceGone = !!now && r.textChangedHands && r.source?.parses === false;
    if (!doc || sourceGone || (now && host.isRequestDirty(r.path, r.request._key!))) {
      failed.push(`"${displayName(r.request)}" has been changed since`);
      continue;
    }
    const request = structuredClone(r.request);
    host.fromElsewhere(() => {
      const list = r.orphan ? doc.orphans : doc.file.requests;
      const at = list.findIndex((q) => q._key === request._key);
      if (at >= 0) list[at] = inPlaceOf(list[at], r.textChangedHands ? { ...request, leading: list[at].leading } : request);
      else if (r.orphan) list.push(request);
      else putBack(doc.file, request, r.after);
      if (r.source) doc.sources[request._key!] = r.source;
    });
  }
  return failed;
}

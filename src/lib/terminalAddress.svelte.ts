// How a command from a Terminal names a request (ADR-0016): `<file>#<request>` on the
// command line, which the CLI (crates/httpdesk-cli/src/address.rs) sends as
// `{ file, request }`: the file's absolute path and the request's `###` name or
// `# @name`. Every command that acts on a request (open, send, response) finds it
// here, so they all refuse a file outside the workspace, a missing file or request,
// and a name two requests share, the same way.
import { api } from "./api";
import { displayName, getDirective, joinAnd, verbOf, workspaceLabel } from "./http";
import { app } from "./store.svelte";
import { findNode, isRequestFile } from "./tree";
import { Refusal } from "./terminalRefusal";
import type { Request } from "./types";

/** A request a command named, as found in its file (with the edits the window holds). */
export interface AddressedRequest {
  /** The Request file's absolute path. */
  path: string;
  request: Request;
  /** The request's key: what its tab (`RequestTab.key`) and `openRequest` know it by. */
  key: string;
  /** What the window calls it (`displayName`): what a command answers it as. */
  name: string;
}

/**
 * The indices of the requests in `requests` that `name` names: by `###` name, by
 * `# @name`, or by the name the window shows for it (so a request with neither is
 * named as `status` names it, by its method and URL).
 */
export function matchingRequests(requests: readonly Request[], name: string): number[] {
  const wanted = name.trim();
  return requests.flatMap((r, i) =>
    r.name.trim() === wanted || getDirective(r, "name")?.trim() === wanted || displayName(r) === wanted ? [i] : [],
  );
}

/**
 * The Request file `args.file` names (absolute): one in the workspace that exists.
 * Refuses (`Refusal`) with `bad-arguments` when there is no file argument or it isn't
 * a Request file, `outside-workspace`, or `not-found`.
 */
export async function workspaceFile(args: Record<string, unknown>): Promise<string> {
  const path = args.file;
  if (typeof path !== "string" || !path) throw new Refusal("bad-arguments", "The command names no file.");
  const root = app.root;
  if (!root || !inside(root, path)) throw new Refusal("outside-workspace", `${path} isn't in the workspace.`);
  const label = workspaceLabel(root, path);
  if (!isRequestFile(path)) throw new Refusal("bad-arguments", `${label} isn't a Request file (.http or .rest).`);
  const node = app.tree && findNode(app.tree, path);
  // A tree cut short at its cap may not list a file that is there.
  const exists = node ? node.kind === "file" : !!app.docs[path] || (!!app.tree?.truncated && (await api.pathExists(path)));
  if (!exists) throw new Refusal("not-found", `There's no file ${label} in the workspace.`);
  return path;
}

/**
 * The request `args` names (`{ file, request }`), in its file as the window has it,
 * unsaved edits included. Refuses as `workspaceFile` does, and with `not-found` when
 * the file has no such request or `ambiguous`, listing them, when it has more than one.
 */
export async function addressedRequest(args: Record<string, unknown>): Promise<AddressedRequest> {
  const name = typeof args.request === "string" ? args.request.trim() : "";
  if (!name) throw new Refusal("bad-arguments", "The command names no request.");
  const path = await workspaceFile(args);
  const label = workspaceLabel(app.root, path);
  const doc = await app.loadDoc(path);
  if (!doc) throw new Refusal("not-found", `HttpDesk couldn't read ${label}.`);
  const requests = doc.file.requests;
  const found = matchingRequests(requests, name);
  if (found.length === 0) throw new Refusal("not-found", `${label} has no request named ${name}.`);
  if (found.length > 1) {
    const each = found.map((i) => `request ${i + 1} (${verbOf(requests[i].method)} ${requests[i].url})`);
    throw new Refusal("ambiguous", `${label} has ${found.length} requests named ${name}: ${joinAnd(each)}. Rename one of them to tell them apart.`);
  }
  const request = requests[found[0]];
  return { path, request, key: request._key!, name: displayName(request) };
}

/** Whether absolute `path` is in folder `root` (and doesn't climb out of it with `..`). */
function inside(root: string, path: string): boolean {
  const parts = (p: string) => p.split(/[\\/]+/).filter(Boolean);
  const [base, full] = [parts(root), parts(path)];
  return (
    full.length > base.length &&
    base.every((part, i) => part === full[i]) &&
    !full.some((part) => part === "." || part === "..") &&
    /^[\\/]/.test(path) === /^[\\/]/.test(root)
  );
}

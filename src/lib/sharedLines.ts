// What a new request takes from the other requests of its Request file (GLOSSARY
// "Shared authorization", "Shared header"): read from the file each time a blank request is added,
// never stored, and written into the new request as ordinary lines (ADR 0015).
import { authIdentity, copyAuth, unmodelledAuthorization } from "./authorization";
import { headerNamed } from "./http";
import type { Auth, KeyValue, Request } from "./types";

/**
 * The file's Shared authorization: among `requests` (the file's other requests) that have
 * an authorization, all have the same one, turned on, and there is at least one. A
 * request with none doesn't count against it. Null when there is none to take. A copy.
 */
export function sharedAuthorization(requests: readonly Request[]): Auth | null {
  if (requests.some(unmodelledAuthorization)) return null;
  const authorized = requests.map((r) => r.auth).filter((a) => a.kind !== "none");
  if (!authorized.length || authorized.some((a) => !a.enabled || authIdentity(a) !== authIdentity(authorized[0]))) return null;
  return copyAuth(authorized[0]);
}

/** Headers a new request never takes: they describe a body it may not have, or are its authorization (taken by `sharedAuthorization`). */
const NEVER_SHARED = new Set(["content-type", "content-length", "content-encoding", "authorization"]);

/** The values `req` sends header `name` with: its turned-on lines of that name, while its Headers section is on. */
const sentValues = (req: Request, name: string) => {
  const named = headerNamed(name);
  return req.headers.enabled ? new Set(req.headers.items.filter((h) => h.enabled && named(h)).map((h) => h.value)) : new Set<string>();
};

/**
 * The file's Shared headers: each header every one of `requests` (the file's other
 * requests) has, turned on, with the same value, when there are at least two of them.
 * Never `Content-Type`, `Content-Length`, `Content-Encoding` or `Authorization`, in any
 * case. In the first request's order and casing, turned on, without descriptions. Copies.
 */
export function sharedHeaders(requests: readonly Request[]): KeyValue[] {
  if (requests.length < 2) return [];
  const shared: KeyValue[] = [];
  const seen = new Set<string>();
  for (const h of requests[0].headers.items.filter((h) => h.enabled)) {
    const name = h.name.trim().toLowerCase();
    if (!name || NEVER_SHARED.has(name) || seen.has(name)) continue;
    seen.add(name);
    const agree = requests.every((r) => {
      const values = sentValues(r, name);
      return values.size === 1 && values.has(h.value);
    });
    if (agree) shared.push({ enabled: true, name: h.name.trim(), value: h.value });
  }
  return shared;
}

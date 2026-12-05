// What a new request takes from the other requests of its Request file (GLOSSARY
// "Shared authorization", "Shared header"): read from the file each time a blank request is added,
// never stored, and written into the new request as ordinary lines (ADR 0015).
import type { Auth, KeyValue, Request } from "./types";

/** What an authorization writes, for telling whether two are the same one: its type and its text. */
export function written(auth: Auth): string {
  switch (auth.kind) {
    case "basic":
      return JSON.stringify(["basic", auth.username, auth.password]);
    case "bearer":
      return JSON.stringify(["bearer", auth.token]);
    case "apiKey":
      return JSON.stringify(["apiKey", auth.keyLocation, auth.keyName, auth.keyValue]);
    default:
      return "none";
  }
}

/** A header line named `Authorization`, in any case. */
export const isAuthorizationHeader = (h: KeyValue) => h.name.trim().toLowerCase() === "authorization";

/** An `Authorization` header the Auth editor doesn't model (such as `Digest …`): an authorization of its own. */
export const unmodelledAuthorization = (req: Request) => req.headers.items.some(isAuthorizationHeader);

/**
 * The file's Shared authorization: among `requests` (the file's other requests) that have
 * an authorization, all have the same one, turned on, and there is at least one. A
 * request with none doesn't count against it. Null when there is none to take. A copy.
 */
export function sharedAuthorization(requests: readonly Request[]): Auth | null {
  if (requests.some(unmodelledAuthorization)) return null;
  const authorized = requests.map((r) => r.auth).filter((a) => a.kind !== "none");
  if (!authorized.length || authorized.some((a) => !a.enabled || written(a) !== written(authorized[0]))) return null;
  // By JSON: the requests may be the store's state proxies, which structuredClone refuses.
  return JSON.parse(JSON.stringify(authorized[0])) as Auth;
}

/** Headers a new request never takes: they describe a body it may not have, or are its authorization (taken by `sharedAuthorization`). */
const NEVER_SHARED = new Set(["content-type", "content-length", "content-encoding", "authorization"]);

/** The values `req` sends header `name` (lower-cased) with: its turned-on lines of that name, while its Headers section is on. */
const sentValues = (req: Request, name: string) =>
  req.headers.enabled ? new Set(req.headers.items.filter((h) => h.enabled && h.name.trim().toLowerCase() === name).map((h) => h.value)) : new Set<string>();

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

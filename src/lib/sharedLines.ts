// What a new request takes from the other requests of its Request file (GLOSSARY
// "Shared authorization"): read from the file each time a blank request is added,
// never stored, and written into the new request as ordinary lines (ADR 0015).
import type { Auth, Request } from "./types";

/** What an authorization writes, for telling whether two are the same one: its type and its text. */
function written(auth: Auth): string {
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

/** An `Authorization` header the Auth editor doesn't model (such as `Digest …`): an authorization of its own. */
const unmodelledAuthorization = (req: Request) => req.headers.items.some((h) => h.name.trim().toLowerCase() === "authorization");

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

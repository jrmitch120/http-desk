// Multi-request edits (GLOSSARY "Multi-request edit"): one change written into many
// requests (ADR 0015). A plan classifies each target request before anything is
// written, for the dialog to show; the store applies it to the chosen ones.
import { isAuthorizationHeader, unmodelledAuthorization, written } from "./sharedLines";
import type { Auth, Request } from "./types";

/** A request a Multi-request edit is aimed at, in the file at `path`. */
export interface Target {
  path: string;
  request: Request;
}

/**
 * What a Multi-request edit does to each target: `unchanged` already has what is asked
 * for (left alone, bytes included), `set` has none and gets it, `replace` has another
 * and gets it only under Replace.
 */
export interface Plan<T extends Target = Target> {
  unchanged: T[];
  set: T[];
  replace: T[];
}

/** The targets a plan writes: those to set, and with `replace` those to replace. */
export function applied<T extends Target>(plan: Plan<T>, replace: boolean): T[] {
  return replace ? [...plan.set, ...plan.replace] : plan.set;
}

/** Whether `req` has an authorization of any kind, turned on or off, the editor's or a hand-written `Authorization` header. */
const hasAuthorization = (req: Request) => req.auth.kind !== "none" || unmodelledAuthorization(req);

/**
 * Set authorization…'s plan: a request already has `auth` when it writes the same type
 * and text, turned on, and nothing else claims to be its authorization. Any other
 * authorization (turned off, another type or text, a hand-written `Authorization`
 * header) is replaced. With No Auth, requests without one are unchanged.
 */
export function planAuthorization<T extends Target>(targets: readonly T[], auth: Auth): Plan<T> {
  const plan: Plan<T> = { unchanged: [], set: [], replace: [] };
  for (const t of targets) {
    const req = t.request;
    const has = hasAuthorization(req);
    const same = auth.kind === "none" ? !has : !unmodelledAuthorization(req) && req.auth.enabled && written(req.auth) === written(auth);
    plan[same ? "unchanged" : has ? "replace" : "set"].push(t);
  }
  return plan;
}

/**
 * Gives `req` authorization `auth` (a copy), turned on, as its only one: every
 * `Authorization` header it had, turned on or off, goes.
 */
export function setAuthorization(req: Request, auth: Auth) {
  req.auth = { ...(JSON.parse(JSON.stringify(auth)) as Auth), enabled: true, raw: null };
  if (req.headers.items.some(isAuthorizationHeader)) req.headers.items = req.headers.items.filter((h) => !isAuthorizationHeader(h));
}

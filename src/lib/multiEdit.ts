// Multi-request edits (GLOSSARY "Multi-request edit"): one change written into many
// requests (ADR 0015). A plan classifies each target request before anything is
// written, for the dialog to show; the store applies it to the chosen ones.
import { isAuthorizationHeader, unmodelledAuthorization, written } from "./sharedLines";
import { authType, wholeAuthReference } from "./authReference";
import type { Auth, Request } from "./types";

/**
 * Where a target's Auth configurations come from: `folder`, the folder of the env file
 * that governs its file (relative to the workspace root, "" for the root's; ADR 0004),
 * and `configurations`, the names of the Auth configurations any environment of it has.
 */
export interface TargetEnv {
  folder: string;
  configurations: readonly string[];
}

/** A request a Multi-request edit is aimed at, in the file at `path`; with `env`, an Auth configuration it can't get is warned about. */
export interface Target {
  path: string;
  request: Request;
  env?: TargetEnv;
}

/**
 * What a Multi-request edit does to each target: `unchanged` already has what is asked
 * for (left alone, bytes included), `set` has none and gets it, `replace` has another
 * and gets it only under Replace. `warned` would get a reference to an Auth
 * configuration its env file has in no environment: written only when the user ticks
 * them (and, for those with another authorization, under Replace too).
 */
export interface Plan<T extends Target = Target> {
  unchanged: T[];
  set: T[];
  replace: T[];
  warned: T[];
}

/** Whether `req` has an authorization of any kind, turned on or off, the editor's or a hand-written `Authorization` header. */
const hasAuthorization = (req: Request) => req.auth.kind !== "none" || unmodelledAuthorization(req);

/** The targets a plan writes: those to set, with `replace` those to replace, and with `warned` the warned ones (those with another authorization only with `replace`). */
export function applied<T extends Target>(plan: Plan<T>, replace: boolean, warned = false): T[] {
  const ticked = warned ? plan.warned.filter((t) => replace || !hasAuthorization(t.request)) : [];
  return [...plan.set, ...(replace ? plan.replace : []), ...ticked];
}

/** The warned targets of a plan by the folder of their env file, in the order met. */
export function warningGroups<T extends Target>(warned: readonly T[]): { folder: string; targets: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const t of warned) {
    const folder = t.env?.folder ?? "";
    groups.set(folder, [...(groups.get(folder) ?? []), t]);
  }
  return [...groups].map(([folder, targets]) => ({ folder, targets }));
}

/** The Auth configuration `auth` refers to when it is OAuth 2.0 (a Bearer token that is one whole reference). */
const configurationOf = (auth: Auth) => (authType(auth) === "oauth2" ? (wholeAuthReference(auth.token)?.name ?? null) : null);

/**
 * Set authorization…'s plan: a request already has `auth` when it writes the same type
 * and text, turned on, and nothing else claims to be its authorization. Any other
 * authorization (turned off, another type or text, a hand-written `Authorization`
 * header) is replaced. With No Auth, requests without one are unchanged. With OAuth 2.0,
 * a request to change whose env file has no Auth configuration of that name in any
 * environment is warned about instead (a configuration only some environments have is fine).
 */
export function planAuthorization<T extends Target>(targets: readonly T[], auth: Auth): Plan<T> {
  const plan: Plan<T> = { unchanged: [], set: [], replace: [], warned: [] };
  const configuration = configurationOf(auth);
  for (const t of targets) {
    const req = t.request;
    const has = hasAuthorization(req);
    const same = auth.kind === "none" ? !has : !unmodelledAuthorization(req) && req.auth.enabled && written(req.auth) === written(auth);
    const missing = configuration !== null && !!t.env && !t.env.configurations.includes(configuration);
    plan[same ? "unchanged" : missing ? "warned" : has ? "replace" : "set"].push(t);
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

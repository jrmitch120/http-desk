// Multi-request edits (GLOSSARY "Multi-request edit"): one change written into many
// requests (ADR 0015). A plan classifies each target request before anything is
// written, for the dialog to show; the store applies it to the chosen ones.
import { isAuthorizationHeader, unmodelledAuthorization, written } from "./sharedLines";
import { authType, wholeAuthReference } from "./authReference";
import { headerNameError } from "./http";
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

/** Set header…'s change: Set gives every request header `name` with `value`; Remove takes every occurrence of `name`. */
export type HeaderChange = { op: "set"; name: string; value: string } | { op: "remove"; name: string };

/** Whether header `h` is named `name` (lower-cased, trimmed): names match in any case. */
const named = (name: string) => (h: { name: string }) => h.name.trim().toLowerCase() === name;

/**
 * Why Set header… can't make `change`, or null: the name is missing or malformed, or is
 * `Authorization`, which only Set authorization… changes (one way to change authorization).
 */
export function headerChangeError(change: HeaderChange): string | null {
  const name = change.name.trim();
  if (!name) return "Enter a header name.";
  if (name.toLowerCase() === "authorization") return "Authorization is changed with Set authorization…, not here.";
  return headerNameError(name);
}

/**
 * Set header…'s plan. Set: a request is unchanged when it has the header exactly once,
 * turned on, with the same value; set when it has none; replaced (under Replace) when it
 * has another value, has it turned off, or has it more than once. Remove: requests
 * without it are unchanged, the others (any occurrence, turned on or off) are replaced.
 * Names match in any case. Nothing is warned about.
 */
export function planHeader<T extends Target>(targets: readonly T[], change: HeaderChange): Plan<T> {
  const plan: Plan<T> = { unchanged: [], set: [], replace: [], warned: [] };
  const match = named(change.name.trim().toLowerCase());
  for (const t of targets) {
    const found = t.request.headers.items.filter(match);
    const same = change.op === "remove" ? !found.length : found.length === 1 && found[0].enabled && found[0].value === change.value;
    plan[same ? "unchanged" : found.length ? "replace" : "set"].push(t);
  }
  return plan;
}

/**
 * Makes `change` in `req`. Set: the first occurrence of the header takes the value, turned
 * on, in place and in its own casing; further occurrences go; with none, it is added after
 * the last header. Remove: every occurrence goes, turned on or off.
 */
export function setHeader(req: Request, change: HeaderChange) {
  const name = change.name.trim();
  const match = named(name.toLowerCase());
  const items = req.headers.items;
  if (change.op === "remove") {
    req.headers.items = items.filter((h) => !match(h));
    return;
  }
  const first = items.findIndex(match);
  if (first < 0) {
    items.push({ enabled: true, name, value: change.value });
    return;
  }
  items[first].value = change.value;
  items[first].enabled = true;
  if (items.some((h, i) => i > first && match(h))) req.headers.items = items.filter((h, i) => i <= first || !match(h));
}

// Rename variable: renames a variable in every environment and, optionally, every
// `{{name}}` reference Find usages found. This module edits the models in place;
// the store saves them.
import { displayName, lastNamed } from "./http";
import { envVarsOf } from "./vars";
import { extractNameError } from "./extract";
import { folderOf, within } from "./envFolders";
import type { EnvironmentSet, EnvVar, HttpFile, Request, Usage, UsageField } from "./types";

type At = { start: number; end: number };

/**
 * `text` with each reference at `at` (`{{ old }}`, braces included) naming `next`
 * instead, spacing kept. A range that no longer holds a reference to `old` (the
 * text changed since the search) is left alone.
 */
function renameAt(text: string, at: At[], old: string, next: string): string {
  // From the end, so earlier offsets stay valid.
  for (const { start, end } of [...at].sort((a, b) => b.start - a.start)) {
    const m = /^(\{\{\s*)(.*?)(\s*\}\})$/s.exec(text.slice(start, end));
    if (!m || m[2] !== old) continue;
    text = text.slice(0, start) + m[1] + next + m[3] + text.slice(end);
  }
  return text;
}

/** The text of a request's field, and how to put it back. */
function field(req: Request, f: UsageField): [string, (text: string) => void] | null {
  switch (f.kind) {
    case "url":
      return [req.url, (t) => (req.url = t)];
    case "param":
    case "header": {
      const kv = (f.kind === "param" ? req.query : req.headers).items[f.index];
      return kv ? [kv[f.part], (t) => (kv[f.part] = t)] : null;
    }
    case "auth":
      return [req.auth[f.part], (t) => (req.auth[f.part] = t)];
    case "body":
      return [req.body.text, (t) => (req.body.text = t)];
    case "variable": {
      const v = req.variables[f.index];
      return v ? [v.value, (t) => (v.value = t)] : null;
    }
  }
}

/** The request a usage is in: at its index if it is still the same request, else
 *  the one with its name, method and URL (as `openSearchHit` finds it). */
function requestOf(file: HttpFile, u: Extract<Usage, { kind: "request" }>): Request | undefined {
  const same = (r: Request | undefined) => !!r && displayName(r) === u.name && r.method === u.method && r.url === u.url;
  const at = file.requests[u.index];
  return same(at) ? at : file.requests.find(same);
}

/**
 * Renames `{{old}}` to `{{next}}` at the request and File variable usages found
 * in `file` (in place). Every request is found before any is edited, since an
 * edited URL no longer matches its usage.
 */
export function renameInFile(file: HttpFile, usages: Usage[], old: string, next: string) {
  const edits = new Map<string, { text: [string, (t: string) => void]; at: At[] }>();
  const add = (key: string, text: [string, (t: string) => void] | null, at: At) => {
    if (!text) return;
    const e = edits.get(key) ?? { text, at: [] };
    e.at.push(at);
    edits.set(key, e);
  };
  for (const u of usages) {
    if (u.kind === "fileVariable") {
      const v = file.header.variables[u.index];
      if (v?.name === u.name) add(`@${u.index}`, [v.value, (t) => (v.value = t)], u);
    } else if (u.kind === "request") {
      const req = requestOf(file, u);
      if (req) add(`${file.requests.indexOf(req)}\0${JSON.stringify(u.field)}`, field(req, u.field), u);
    }
  }
  for (const { text, at } of edits.values()) text[1](renameAt(text[0], at, old, next));
}

/**
 * Renames `old` to `next` in the shared variables and every environment (in place;
 * a Secret stays a Secret), and rewrites `{{old}}` at the environment usages found
 * in their values. Values are rewritten first: a usage names the variable holding it.
 */
export function renameInEnvironments(set: EnvironmentSet, usages: Usage[], old: string, next: string) {
  const edits = new Map<EnvVar, At[]>();
  for (const u of usages) {
    if (u.kind !== "environment") continue;
    const v = lastNamed(envVarsOf(set, u.env) ?? [], u.name);
    if (v) edits.set(v, [...(edits.get(v) ?? []), u]);
  }
  for (const [v, at] of edits) v.value = renameAt(v.value, at, old, next);
  for (const v of [...set.shared, ...set.environments.flatMap((e) => e.variables)]) if (v.name === old) v.name = next;
}

/**
 * Why `next` can't be the variable's new name, if it can't: a name a reference
 * can't use, or one Shared or an environment already has. Empty or unchanged is
 * no error (there is just nothing to rename).
 */
export function renameNameError(next: string, old: string, set: EnvironmentSet | null): string | null {
  if (next === "" || next === old) return null;
  const bad = extractNameError(next);
  if (bad) return bad;
  if (set?.shared.some((v) => v.name === next)) return `The shared variables already have a variable named ${next}`;
  const env = set?.environments.find((e) => e.variables.some((v) => v.name === next));
  return env ? `${env.name} already has a variable named ${next}` : null;
}

/** Where a rename of a variable in folder `dir`'s env files applies (folders relative to `root`). */
export interface RenameScope {
  root: string;
  /** The folder whose own env files are renamed in ("" for the root). */
  dir: string;
  /** Folders below `dir` whose own env files also define the name. */
  shadowing: string[];
}

/**
 * The usages a rename in folder `dir`'s env files changes. Env values: those in
 * `dir`'s own files. `.http` files: those in `dir` or below it, except where a
 * folder between the file and `dir` has env files defining the name too: the
 * nearest folder wins (ADR-0004), so there `{{name}}` doesn't mean this variable.
 */
export function renameScope(usages: Usage[], { root, dir, shadowing }: RenameScope): Usage[] {
  return usages.filter((u) => {
    const folder = folderOf(root, u.path);
    if (u.kind === "environment") return folder === dir;
    return within(folder, dir) && !shadowing.some((s) => s !== dir && within(s, dir) && within(folder, s));
  });
}

/** Whether `set` (one folder's own env files) defines `name`, in the shared variables or any environment. */
export function definesVariable(set: EnvironmentSet, name: string): boolean {
  return [set.shared, ...set.environments.map((e) => e.variables)].some((vars) => vars.some((v) => v.name === name));
}

/** A file a rename edits, and what in it. */
export interface RenamePreviewRow {
  path: string;
  /** E.g. "2 requests, 1 File variable" or "3 environment values". */
  detail: string;
  /** What `detail` counts, by name, in the same order: request names, `@name` for a File variable, "name in env" for an environment value. */
  items: string[];
}

const count = (n: number, one: string, many = `${one}s`) => (n ? [`${n} ${n === 1 ? one : many}`] : []);

/** The files the usages are in, in the order found, with how many requests (File variables, environment values) in each, and their names. */
export function renamePreview(usages: Usage[]): RenamePreviewRow[] {
  const files = new Map<string, { requests: Map<number, string>; fileVariables: Map<number, string>; values: Map<string, string> }>();
  for (const u of usages) {
    let f = files.get(u.path);
    if (!f) files.set(u.path, (f = { requests: new Map(), fileVariables: new Map(), values: new Map() }));
    if (u.kind === "request") f.requests.set(u.index, displayName(u));
    else if (u.kind === "fileVariable") f.fileVariables.set(u.index, `@${u.name}`);
    else f.values.set(`${u.env}\0${u.name}`, `${u.name} in ${u.env === "$shared" ? "Shared" : u.env}`);
  }
  return [...files].map(([path, f]) => ({
    path,
    detail: [...count(f.requests.size, "request"), ...count(f.fileVariables.size, "File variable"), ...count(f.values.size, "environment value")].join(", "),
    items: [...f.requests.values(), ...f.fileVariables.values(), ...f.values.values()],
  }));
}

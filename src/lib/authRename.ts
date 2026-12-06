// Renaming an Auth configuration (#305): the configuration is renamed in every
// environment of one folder's env file that has it, and, with "Update references",
// every `{{$auth.token("name")}}` and `{{$auth.idToken("name")}}` naming it in the
// Request files that get it from that env file (ADR 0004, ADR 0015) is rewritten.
// This module edits the models in place; the store saves them.
import { displayName, segments } from "./http";
import { authReference } from "./authReference";
import { nameError } from "./authConfiguration";
import type { RenamePreviewRow } from "./rename";
import type { Environment, EnvironmentSet, HttpFile, Request } from "./types";

// A reference's text up to the first argument, and that argument (the name, as written).
const FIRST_ARGUMENT = /^(\s*\$auth\.(?:token|idToken)\()([^,)]*)/;
// A first argument's name between its spacing and quotes, as `authReference` strips them.
const QUOTED = /^(\s*["']*)(.*?)(["']*\s*)$/s;

/** `text` with each `{{$auth.token(…)}}` / `{{$auth.idToken(…)}}` naming `old` naming `next` instead, quotes and spacing kept. */
export function renameAuthReferences(text: string, old: string, next: string): string {
  let out = "";
  for (const { text: part, ref } of segments(text)) {
    if (ref === undefined || authReference(ref)?.name !== old) {
      out += part;
      continue;
    }
    const inner = part.slice(2, -2);
    const call = FIRST_ARGUMENT.exec(inner.trimStart());
    const lead = inner.slice(0, inner.length - inner.trimStart().length);
    const name = call && QUOTED.exec(call[2]);
    out += call && name ? `{{${lead}${call[1]}${name[1]}${next}${name[3]}${inner.trimStart().slice(call[0].length)}}}` : part;
  }
  return out;
}

/** Each text of `req` a reference can be in, and how to put it back. */
function requestTexts(req: Request): [string, (text: string) => void][] {
  const kv = (items: Request["headers"]["items"]) =>
    items.flatMap((item): [string, (t: string) => void][] => [
      [item.name, (t) => (item.name = t)],
      [item.value, (t) => (item.value = t)],
    ]);
  const { auth } = req;
  return [
    [req.url, (t) => (req.url = t)],
    ...kv(req.query.items),
    ...kv(req.headers.items),
    [auth.username, (t) => (auth.username = t)],
    [auth.password, (t) => (auth.password = t)],
    [auth.token, (t) => (auth.token = t)],
    [auth.keyName, (t) => (auth.keyName = t)],
    [auth.keyValue, (t) => (auth.keyValue = t)],
    // As written, so the line keeps its own spelling while it carries the same credentials.
    ...(auth.raw === null ? [] : [[auth.raw, (t: string) => (auth.raw = t)] as [string, (t: string) => void]]),
    [req.body.text, (t) => (req.body.text = t)],
    ...req.variables.map((v): [string, (t: string) => void] => [v.value, (t) => (v.value = t)]),
  ];
}

/** Rewrites `texts`; whether any changed. */
function renameIn(texts: [string, (text: string) => void][], old: string, next: string): boolean {
  let changed = false;
  for (const [text, put] of texts) {
    const renamed = renameAuthReferences(text, old, next);
    if (renamed === text) continue;
    put(renamed);
    changed = true;
  }
  return changed;
}

/** What a rename changed in a file: the indexes of its requests and its File variables that referred to the old name. */
export interface AuthRenameChanges {
  requests: number[];
  fileVariables: number[];
}

/** Renames the references to Auth configuration `old` in `file` (in place), turned-off lines included. */
export function renameAuthInFile(file: HttpFile, old: string, next: string): AuthRenameChanges {
  const fileVariables = file.header.variables.flatMap((v, i) => (renameIn([[v.value, (t) => (v.value = t)]], old, next) ? [i] : []));
  const requests = file.requests.flatMap((req, i) => (renameIn(requestTexts(req), old, next) ? [i] : []));
  return { requests, fileVariables };
}

const count = (n: number, one: string) => (n ? [`${n} ${one}${n === 1 ? "" : "s"}`] : []);

/** The files that refer to Auth configuration `old`, in the order given, with how many requests (and File variables) in each. Changes nothing. */
export function authRenamePreview(files: { path: string; file: HttpFile }[], old: string): RenamePreviewRow[] {
  return files.flatMap(({ path, file }) => {
    const { requests, fileVariables } = renameAuthInFile(structuredClone(file), old, `${old}\0`);
    const detail = [...count(requests.length, "request"), ...count(fileVariables.length, "File variable")].join(", ");
    const items = [...requests.map((i) => displayName(file.requests[i])), ...fileVariables.map((i) => `@${file.header.variables[i].name}`)];
    return detail ? [{ path, detail, items }] : [];
  });
}

/**
 * Whether the env file of folder `dir` governs the references to Auth configuration
 * `name` in a file whose requests get the environments `set` (`app.envSetFor`): in some
 * environment, the file gets its Auth configurations from `dir`'s env file (the nearest
 * one defining that environment, ADR 0004), and it has one named `name` there.
 */
export function governsAuthConfiguration(set: EnvironmentSet | null, dir: string, name: string): boolean {
  return !!set?.environments.some((e) => e.source?.public === dir && e.authConfigurations?.some((c) => c.name === name));
}

/** Renames Auth configuration `old` to `next` in every environment of `set` (one folder's own env files) that has it, in place. The environments renamed in. */
export function renameAuthInEnvironments(set: EnvironmentSet, old: string, next: string): string[] {
  const renamed: string[] = [];
  for (const e of set.environments) {
    const configuration = e.authConfigurations?.find((c) => c.name === old);
    if (!configuration) continue;
    configuration.name = next;
    renamed.push(e.name);
  }
  return renamed;
}

/**
 * Why `next` can't be Auth configuration `old`'s new name, if it can't: a name a
 * reference can't hold, or one a configuration has in an environment the rename applies
 * to (those of `set` that have `old`). `environment` is the one being edited, which the
 * message calls "this environment". Unchanged is no error (there is nothing to rename).
 */
export function authRenameNameError(next: string, old: string, set: EnvironmentSet | null, environment: string): string | null {
  const name = next.trim();
  if (name === old) return null;
  const has = (e: Environment, n: string) => !!e.authConfigurations?.some((c) => c.name === n);
  const clashes = (set?.environments ?? []).filter((e) => has(e, old) && has(e, name));
  if (!clashes.length || clashes.some((e) => e.name === environment)) return nameError(name, clashes.length ? [name] : []);
  return nameError(name, []) ?? `${clashes[0].name} already has an Auth configuration named "${name}".`;
}

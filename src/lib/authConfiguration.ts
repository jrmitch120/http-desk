// An Auth configuration as the Environments modal's form reads and writes it (#272):
// pure helpers over the raw entry of `Security.Auth` (`AuthConfigurationEntry.value`),
// which the core loads and saves whole, so every key the form has no field for stays
// as written. Key names and values are the JetBrains ones the core reads
// (`crates/httpdesk-core/src/auth/config.rs`, `docs/research/oauth-security-auth.md`).
//
// The form is driven by data: a `Grant` lists the fields its form shows, and each
// `Field` kind has its reader and writer here. Another grant is another entry in
// `GRANTS` with its own field list.
//
// The helpers that write change the entry (or environment) they are given, in place:
// those are the modal's edited copies, and a key keeps its place in the file that way.

import { segments } from "./http";
import type { AuthConfigurationEntry, EnvVar, Environment } from "./types";

/** An entry of `Security.Auth`: an Auth configuration's keys, as written. */
export type AuthConfigurationValue = Record<string, unknown>;

/** The keys the form reads and writes, as JetBrains spells them. */
export const KEYS = {
  type: "Type",
  grantType: "Grant Type",
  tokenUrl: "Token URL",
  clientId: "Client ID",
  clientSecret: "Client Secret",
  clientCredentials: "Client Credentials",
  scope: "Scope",
  acquireAutomatically: "Acquire Automatically",
  customRequestParameters: "Custom Request Parameters",
} as const;

/** The `Type` of every configuration the form edits. */
export const TYPE_OAUTH2 = "OAuth2";

interface FieldBase {
  /** The entry's key the field reads and writes. */
  key: string;
  /** The field's label, and its accessible name. */
  label: string;
  /** One line under the field: what the key does, and its default. */
  help?: string;
}

/** A line of text that may hold `{{variables}}`. */
export interface TextField extends FieldBase {
  kind: "text";
  placeholder?: string;
}

/** A secret: the entry holds a `{{variable}}` reference and the environment the value, as a Secret (`writeSecret`). */
export interface SecretField extends FieldBase {
  kind: "secret";
}

/** One of a few documented values. */
export interface ChoiceField extends FieldBase {
  kind: "choice";
  options: { value: string; label: string }[];
  /** What an entry without the key means. */
  default: string;
}

/** A boolean. */
export interface ToggleField extends FieldBase {
  kind: "toggle";
  /** What an entry without the key means. */
  default: boolean;
}

/** Names and values sent with the configuration's requests (`parameterRows`). */
export interface ParametersField extends FieldBase {
  kind: "parameters";
}

/** A field of the form. A new kind needs a reader and writer here and a branch in AuthConfigurationForm.svelte. */
export type Field = TextField | SecretField | ChoiceField | ToggleField | ParametersField;

/** A grant the form edits: its `Grant Type` and the fields shown for it, top to bottom. */
export interface Grant {
  /** The value of `Grant Type`. */
  value: string;
  label: string;
  fields: Field[];
}

/** The client credentials grant: the keys HttpDesk honours for it. */
export const CLIENT_CREDENTIALS: Grant = {
  value: "Client Credentials",
  label: "Client credentials",
  fields: [
    { kind: "text", key: KEYS.tokenUrl, label: "Token URL", placeholder: "https://id.example.com/oauth/token" },
    { kind: "text", key: KEYS.clientId, label: "Client ID", placeholder: "{{clientId}}" },
    { kind: "secret", key: KEYS.clientSecret, label: "Client Secret" },
    { kind: "text", key: KEYS.scope, label: "Scope", placeholder: "read write", help: "Optional. Separate scopes with spaces." },
    {
      kind: "choice",
      key: KEYS.clientCredentials,
      label: "Send client credentials",
      default: "basic",
      options: [
        { value: "basic", label: "As a Basic Authorization header" },
        { value: "in body", label: "In the request body" },
        { value: "none", label: "Not at all" },
      ],
    },
    { kind: "toggle", key: KEYS.acquireAutomatically, label: "Acquire automatically", default: true, help: "A send acquires a token when it has no valid one." },
    { kind: "parameters", key: KEYS.customRequestParameters, label: "Custom request parameters", help: "Sent with the token request, e.g. audience." },
  ],
};

/** The grants the form edits. The first is what a new configuration gets. */
export const GRANTS: Grant[] = [CLIENT_CREDENTIALS];

const same = (a: unknown, b: string) => typeof a === "string" && a.trim().toLowerCase() === b.toLowerCase();

/** The grant whose fields the form shows for `value`: null for a `Type` or `Grant Type` it doesn't edit (kept as written). */
export function grantOf(value: AuthConfigurationValue): Grant | null {
  if (!same(value[KEYS.type], TYPE_OAUTH2)) return null;
  return GRANTS.find((g) => same(value[KEYS.grantType], g.value)) ?? null;
}

/** A new configuration's entry: OAuth2, with `grant`. */
export function newConfiguration(grant: Grant = GRANTS[0]): AuthConfigurationValue {
  return { [KEYS.type]: TYPE_OAUTH2, [KEYS.grantType]: grant.value };
}

/** The keys of `value` the form has no field for with `grant`: kept as written, and worth saying so. */
export function unknownKeys(value: AuthConfigurationValue, grant: Grant): string[] {
  const known: string[] = [KEYS.type, KEYS.grantType, ...grant.fields.map((f) => f.key)];
  return Object.keys(value).filter((k) => !known.includes(k));
}

/** The text of `key`: empty when absent or null; a number or boolean as its text. */
export function textOf(value: AuthConfigurationValue, key: string): string {
  const v = value[key];
  if (typeof v === "string") return v;
  return typeof v === "number" || typeof v === "boolean" ? String(v) : "";
}

/** Writes `text` as `key`; an emptied key is removed, as an optional key is simply absent. */
export function setText(value: AuthConfigurationValue, key: string, text: string): void {
  if (text === "") delete value[key];
  else value[key] = text;
}

/** What `field` shows for `value`: the option the file names (whatever its case), the file's own text when it is no option, the default when absent. */
export function choiceOf(value: AuthConfigurationValue, field: ChoiceField): string {
  const written = textOf(value, field.key).trim();
  if (!written) return field.default;
  return field.options.find((o) => same(written, o.value))?.value ?? written;
}

/** Writes a choice. The default isn't written into an entry without the key: absent already means it. */
export function setChoice(value: AuthConfigurationValue, field: ChoiceField, choice: string): void {
  if (choice === field.default && !(field.key in value)) return;
  value[field.key] = choice;
}

/** What `field` shows for `value`: the file's boolean (or `"true"`/`"false"` text), the default otherwise. */
export function toggleOf(value: AuthConfigurationValue, field: ToggleField): boolean {
  const v = value[field.key];
  if (typeof v === "boolean") return v;
  if (same(v, "true")) return true;
  if (same(v, "false")) return false;
  return field.default;
}

/** Writes a switch, as a JSON boolean. The default isn't written into an entry without the key. */
export function setToggle(value: AuthConfigurationValue, field: ToggleField, on: boolean): void {
  if (on === field.default && !(field.key in value)) return;
  value[field.key] = on;
}

// ------------------------------------------------------------------ the client secret

/** What the shared file has as a configuration's secret. */
export type SecretState =
  | { kind: "empty" }
  /** Exactly one `{{variable}}`: where the form keeps the value. */
  | { kind: "reference"; variable: string }
  /** Text with no reference in it: a secret in the shared file, which the form warns about. */
  | { kind: "literal"; value: string }
  /** References, but not exactly one variable (`{{a}}{{b}}`, a dynamic variable): written by hand, shown as written. */
  | { kind: "expression"; text: string };

/** What `value` has as its secret under `key`. */
export function secretState(value: AuthConfigurationValue, key: string = KEYS.clientSecret): SecretState {
  const text = textOf(value, key);
  if (text.trim() === "") return { kind: "empty" };
  const parts = segments(text.trim());
  if (!parts.some((p) => p.ref !== undefined)) return { kind: "literal", value: text };
  const ref = parts.length === 1 ? parts[0].ref!.trim() : "";
  return ref && !ref.startsWith("$") ? { kind: "reference", variable: ref } : { kind: "expression", text };
}

/** The variables `configurations` keep their secrets in. */
function secretVariables(configurations: AuthConfigurationEntry[], key: string): string[] {
  return configurations.flatMap((c) => {
    const state = secretState(c.value, key);
    return state.kind === "reference" ? [state.variable] : [];
  });
}

/** `clientSecret`, or for a name already in use `<configuration>ClientSecret`, numbered if that is taken too. */
function freeSecretVariable(environment: Environment, shared: EnvVar[], configuration: AuthConfigurationEntry, key: string): string {
  const taken = new Set([...environment.variables, ...shared].map((v) => v.name.trim()).concat(secretVariables(environment.authConfigurations ?? [], key)));
  const words = key.split(/\s+/).filter(Boolean);
  const base = words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join("");
  if (!taken.has(base)) return base;
  const own = configuration.name.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const prefix = own.map((w, i) => (i === 0 ? w[0].toLowerCase() : w[0].toUpperCase()) + w.slice(1)).join("") || "auth";
  const named = prefix + base[0].toUpperCase() + base.slice(1);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? named : `${named}${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * The client-secret rule: `text`, typed as the secret of `configuration` (one of
 * `environment`'s), is stored as a Secret of `environment`, so it is saved in the
 * private file, and the entry holds only a `{{variable}}` reference to it. An entry
 * that already refers to one variable keeps it (and the variable becomes a Secret);
 * otherwise the Secret gets a name no variable of the environment, shared variable or
 * other configuration uses. Whatever is typed is a value, `{{` included: nothing typed
 * here is ever written to the shared file. Emptying the field empties the Secret; with
 * no Secret to empty it removes the key.
 */
export function writeSecret(environment: Environment, shared: EnvVar[], configuration: AuthConfigurationEntry, text: string, key: string = KEYS.clientSecret): void {
  const state = secretState(configuration.value, key);
  if (state.kind !== "reference" && text === "") {
    delete configuration.value[key];
    return;
  }
  const variable = state.kind === "reference" ? state.variable : freeSecretVariable(environment, shared, configuration, key);
  const existing = environment.variables.find((v) => v.name.trim() === variable);
  if (existing) {
    existing.value = text;
    existing.secret = true;
    // Text now, whatever JSON type the file had.
    delete existing.jsonType;
  } else environment.variables.push({ name: variable, value: text, secret: true });
  configuration.value[key] = `{{${variable}}}`;
}

// ------------------------------------------------------------------ custom request parameters

/**
 * One value of one custom request parameter. `use` says how the file writes the
 * parameter: absent for a plain string (or array of strings), else the `Use` of its
 * `{ "Value", "Use" }` object, `""` for such an object without a `Use`.
 */
export interface ParameterRow {
  name: string;
  value: string;
  use?: string;
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

function rowsOf(written: unknown): ParameterRow[] | null {
  if (written === undefined) return [];
  if (typeof written !== "object" || written === null || Array.isArray(written)) return null;
  const rows: ParameterRow[] = [];
  for (const [name, v] of Object.entries(written)) {
    if (typeof v === "string") rows.push({ name, value: v });
    else if (isStrings(v)) rows.push(...v.map((value) => ({ name, value })));
    else if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      const { Value, Use, ...rest } = v as Record<string, unknown>;
      if (Object.keys(rest).length || (Use !== undefined && typeof Use !== "string")) return null;
      const use = (Use as string | undefined) ?? "";
      if (typeof Value === "string") rows.push({ name, value: Value, use });
      else if (isStrings(Value)) rows.push(...Value.map((value) => ({ name, value, use })));
      else return null;
    } else return null;
  }
  return rows;
}

/**
 * The value of `Custom Request Parameters` as rows, one per value. Null when the file
 * has something rows wouldn't write back exactly as it is: the form then leaves the
 * key alone rather than rewrite it.
 */
export function parameterRows(written: unknown): ParameterRow[] | null {
  const rows = rowsOf(written);
  if (!rows) return null;
  return JSON.stringify(parametersValue(rows)) === JSON.stringify(written) ? rows : null;
}

/** What `rows` are written as: undefined (no key) when no row has a name. A name's rows become one string, or an array when there are several. */
export function parametersValue(rows: ParameterRow[]): Record<string, unknown> | undefined {
  const byName = new Map<string, ParameterRow[]>();
  for (const row of rows) {
    const name = row.name.trim();
    if (name) byName.set(name, [...(byName.get(name) ?? []), row]);
  }
  if (!byName.size) return undefined;
  const out: Record<string, unknown> = {};
  for (const [name, list] of byName) {
    const values = list.map((r) => r.value);
    const value = values.length === 1 ? values[0] : values;
    const use = list.find((r) => r.use !== undefined)?.use;
    out[name] = use === undefined ? value : { Value: value, ...(use ? { Use: use } : {}) };
  }
  return out;
}

// ------------------------------------------------------------------ names and copies

/** Why `name` can't be a configuration's name beside `others` (its environment's other configurations), or null. */
export function nameError(name: string, others: string[]): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Give the Auth configuration a name.";
  // As the core reads a reference: the name is the first argument, quotes stripped (authReference.ts).
  if (/["',(){}]/.test(trimmed)) return 'A name can\'t contain quotes, commas, brackets or braces: requests refer to it as {{$auth.token("name")}}.';
  if (others.includes(trimmed)) return `This environment already has an Auth configuration named "${trimmed}".`;
  return null;
}

/**
 * "Copy to another environment": `target` gets a copy of `configuration` under the
 * same name, in place of one it already has by that name. The copy holds the same
 * `{{variable}}` references; values, the client secret's included, stay in their own
 * environment, so the copy uses `target`'s.
 */
export function copyConfiguration(configuration: AuthConfigurationEntry, target: Environment): void {
  const copy: AuthConfigurationEntry = { name: configuration.name, value: structuredClone(configuration.value) };
  const list = target.authConfigurations ?? [];
  // A new list, so an environment that had none yet gets one its owner sees change.
  target.authConfigurations = list.some((c) => c.name === copy.name) ? list.map((c) => (c.name === copy.name ? copy : c)) : [...list, copy];
}

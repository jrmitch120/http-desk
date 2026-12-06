// An Auth configuration as the Environments modal's form reads and writes it (#272):
// pure helpers over the raw entry of `Security.Auth` (`AuthConfigurationEntry.value`),
// which the core loads and saves whole, so every key the form has no field for stays
// as written. Key names and values are the JetBrains ones the core reads
// (`crates/httpdesk-core/src/auth/config.rs`, `docs/research/oauth-security-auth.md`).
//
// The form is driven by data: a `Grant` lists the fields its form shows, and each
// `Field` kind has its reader and writer here. Another grant is another entry in
// `GRANTS` with its own field list. What the form can tell is wrong before anything is
// sent (a required key left empty, a `Redirect URL` HttpDesk can't listen on) is
// `fieldProblem`; a configuration it doesn't edit at all says why in `unsupportedReason`.
//
// The helpers that write change the entry (or environment) they are given, in place:
// those are the modal's edited copies, and a key keeps its place in the file that way.

import { NOT_IN_A_CONFIGURATION_NAME } from "./authReference";
import { segments } from "./http";
import type { AuthConfigurationEntry, EnvVar, Environment, EnvironmentSet } from "./types";

/** An entry of `Security.Auth`: an Auth configuration's keys, as written. */
export type AuthConfigurationValue = Record<string, unknown>;

/** The keys the form reads and writes, as JetBrains spells them. */
export const KEYS = {
  type: "Type",
  grantType: "Grant Type",
  authUrl: "Auth URL",
  tokenUrl: "Token URL",
  redirectUrl: "Redirect URL",
  clientId: "Client ID",
  clientSecret: "Client Secret",
  clientCredentials: "Client Credentials",
  scope: "Scope",
  pkce: "PKCE",
  useIdToken: "Use ID Token",
  acquireAutomatically: "Acquire Automatically",
  customRequestParameters: "Custom Request Parameters",
} as const;

/** The `Type` of every configuration the form edits. */
export const TYPE_OAUTH2 = "OAuth2";
/** The `Type` JetBrains documents for a fixed token in place of an identity provider: used by requests, shown here, never edited. */
export const TYPE_MOCK = "Mock";

/** A section of the form: the fields are shown grouped under these headings, in this order (`SECTIONS`). */
export type SectionId = "endpoints" | "client" | "token" | "parameters";

/** The form's sections, top to bottom. A section no field of the grant is in isn't shown. */
export const SECTIONS: { id: SectionId; label: string }[] = [
  { id: "endpoints", label: "Endpoints" },
  { id: "client", label: "Client" },
  { id: "token", label: "Token" },
  { id: "parameters", label: "Custom request parameters" },
];

interface FieldBase {
  /** The entry's key the field reads and writes. */
  key: string;
  /** The field's label, and its accessible name. */
  label: string;
  /** The section it is shown in. */
  section: SectionId;
  /**
   * One short line under the field, muted: what it is for. A field that can be flagged
   * shows its problem in this line's place (`fieldProblem`), so a flag moves nothing.
   */
  hint?: string;
  /** More than the hint can say, only where it can't be cut short: the label's ⓘ (InfoTip). */
  help?: string;
}

/** A line of text that may hold `{{variables}}`. */
export interface TextField extends FieldBase {
  kind: "text";
  placeholder?: string;
  /** The grant can't do without the key: an empty field is flagged (`fieldProblem`). */
  required?: boolean;
  /** The value must be an address HttpDesk can listen on for a sign-in (`redirectProblem`). */
  loopback?: boolean;
}

/** A secret: the entry holds a `{{variable}}` reference and the environment the value, as a Secret (`writeSecret`). */
export interface SecretField extends FieldBase {
  kind: "secret";
  /** The grant works without it: emptying the field removes the key rather than keep an empty Secret. */
  optional?: boolean;
  /**
   * The grant can't do without it (an empty one is flagged, `fieldProblem`) unless the
   * entry's `key` is `value`: the client credentials grant with client credentials not sent.
   */
  requiredUnless?: { key: string; value: string };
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
  /** The core refuses anything but a boolean here (a send is blocked), so the form flags it (`fieldProblem`). */
  booleanOnly?: boolean;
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

// The fields both grants have: the same key under both, so a switch of grant keeps the value.
// Neither grant can do without the first two (the core's rule, `client_credentials` and
// `authorization_code` in auth/config.rs).
const TOKEN_URL: TextField = {
  kind: "text",
  section: "endpoints",
  key: KEYS.tokenUrl,
  label: "Token URL",
  placeholder: "https://id.example.com/oauth/token",
  required: true,
  hint: "Where the token is asked for.",
};
const CLIENT_ID: TextField = {
  kind: "text",
  section: "client",
  key: KEYS.clientId,
  label: "Client ID",
  placeholder: "{{clientId}}",
  required: true,
  hint: "As registered with the identity provider.",
};
const SCOPE: TextField = { kind: "text", section: "token", key: KEYS.scope, label: "Scope", placeholder: "read write", hint: "Optional. Separate scopes with spaces." };
const PLACEMENT: ChoiceField = {
  kind: "choice",
  section: "client",
  key: KEYS.clientCredentials,
  label: "Send client credentials",
  default: "basic",
  hint: "How the client ID and secret go with the token request.",
  options: [
    { value: "basic", label: "As a Basic Authorization header" },
    { value: "in body", label: "In the request body" },
    { value: "none", label: "Not at all" },
  ],
};
const AUTOMATIC: ToggleField = {
  kind: "toggle",
  section: "token",
  key: KEYS.acquireAutomatically,
  label: "Acquire automatically",
  default: true,
  booleanOnly: true,
  hint: "On: a send gets a token when it has none. Off: only Get token does.",
};

/** The client credentials grant: the keys HttpDesk honours for it. */
export const CLIENT_CREDENTIALS: Grant = {
  value: "Client Credentials",
  label: "Client credentials",
  fields: [
    TOKEN_URL,
    CLIENT_ID,
    // Needed unless nothing would send it.
    { kind: "secret", section: "client", key: KEYS.clientSecret, label: "Client Secret", requiredUnless: { key: KEYS.clientCredentials, value: "none" } },
    PLACEMENT,
    SCOPE,
    AUTOMATIC,
    { kind: "parameters", section: "parameters", key: KEYS.customRequestParameters, label: "Custom request parameters", hint: "Sent with the token request, e.g. audience." },
  ],
};

/**
 * The authorization code grant (#275): the user signs in in the browser, which comes
 * back to `Redirect URL`, where HttpDesk listens (ADR-0013). PKCE is on unless the file
 * says `false`, and the client secret is optional: without one this is a public client.
 */
export const AUTHORIZATION_CODE: Grant = {
  value: "Authorization Code",
  label: "Authorization code",
  fields: [
    {
      kind: "text",
      section: "endpoints",
      key: KEYS.authUrl,
      label: "Auth URL",
      placeholder: "https://id.example.com/oauth/authorize",
      required: true,
      hint: "Where the browser goes to sign in.",
    },
    { ...TOKEN_URL, hint: "Where the sign-in's code is exchanged for a token." },
    {
      kind: "text",
      section: "endpoints",
      key: KEYS.redirectUrl,
      label: "Redirect URL",
      placeholder: "http://localhost:8765/callback",
      required: true,
      loopback: true,
      // Two lines, the room its longest flag takes.
      hint: "Where HttpDesk listens for the browser: http://localhost or http://127.0.0.1, with a port.",
    },
    CLIENT_ID,
    { kind: "secret", section: "client", key: KEYS.clientSecret, label: "Client Secret", optional: true, hint: "Optional: leave it empty for a public client." },
    PLACEMENT,
    SCOPE,
    {
      kind: "toggle",
      section: "token",
      key: KEYS.pkce,
      label: "PKCE",
      default: true,
      hint: "Keep it on unless the identity provider refuses it.",
    },
    {
      kind: "toggle",
      section: "token",
      key: KEYS.useIdToken,
      label: "$auth.token returns the ID token",
      default: false,
      hint: "Every $auth.token of it gets the ID token, not the access token.",
      // Kept behind the ⓘ: where the setting comes from and the other way, which the line has no room for.
      help: 'The file\'s "Use ID Token", as JetBrains reads it.\nA request can choose the ID token itself instead: Send: ID token writes $auth.idToken.',
    },
    AUTOMATIC,
    {
      kind: "parameters",
      section: "parameters",
      key: KEYS.customRequestParameters,
      label: "Custom request parameters",
      hint: "Sent with the sign-in and the token request, e.g. audience.",
    },
  ],
};

/** The grants the form edits. The first is what a new configuration gets. */
export const GRANTS: Grant[] = [CLIENT_CREDENTIALS, AUTHORIZATION_CODE];

const same = (a: unknown, b: string) => typeof a === "string" && a.trim().toLowerCase() === b.toLowerCase();

/** The grant whose fields the form shows for `value`: null for a `Type` or `Grant Type` it doesn't edit (kept as written). */
export function grantOf(value: AuthConfigurationValue): Grant | null {
  if (!same(value[KEYS.type], TYPE_OAUTH2)) return null;
  return GRANTS.find((g) => same(value[KEYS.grantType], g.value)) ?? null;
}

/** Whether requests can use `value` although the form doesn't edit it: a `Mock`, which the core reads (#268). */
export function usableAsWritten(value: AuthConfigurationValue): boolean {
  return same(textOf(value, KEYS.type), TYPE_MOCK);
}

/**
 * Why the form shows `value` read-only, or null when it edits it: a `Mock`, or a `Type`
 * or `Grant Type` HttpDesk doesn't act on. Such a configuration is kept as written.
 */
export function unsupportedReason(value: AuthConfigurationValue): string | null {
  if (grantOf(value)) return null;
  const type = textOf(value, KEYS.type).trim();
  if (same(type, TYPE_MOCK)) return "It has Type Mock: requests get the Token written in it, in place of one from an identity provider.";
  if (!same(type, TYPE_OAUTH2)) return type ? `It has Type ${type}, which HttpDesk doesn't support: it reads OAuth2 and Mock configurations.` : "It has no Type: HttpDesk reads OAuth2 and Mock configurations.";
  const grant = textOf(value, KEYS.grantType).trim();
  const supported = GRANTS.map((g) => g.label.toLowerCase()).join(" and ");
  return grant ? `It has Grant Type ${grant}, which HttpDesk doesn't support: it acquires tokens with ${supported}.` : `It has no Grant Type: HttpDesk acquires tokens with ${supported}.`;
}

/** The keys whose literal value is a credential: `readOnlyRows` doesn't spell it out. */
const CREDENTIAL_KEYS: string[] = [KEYS.clientSecret, "Password", "Token", "ID Token"];

/** A key of a configuration shown read-only, with its value as the file has it. */
export interface ReadOnlyRow {
  key: string;
  /** A string as it is, anything else as JSON. */
  text: string;
  /** A credential written out in the shared file: shown masked. A `{{variable}}` reference is not one. */
  masked: boolean;
}

/** The keys of a configuration the form doesn't edit, in file order, for showing them. */
export function readOnlyRows(value: AuthConfigurationValue): ReadOnlyRow[] {
  return Object.entries(value).map(([key, v]) => ({
    key,
    text: typeof v === "string" ? v : JSON.stringify(v),
    masked: CREDENTIAL_KEYS.includes(key) && secretState(value, key).kind === "literal",
  }));
}

/** The keys `switchGrant` took out of an entry, by entry, for a switch back. */
const setAside = new WeakMap<AuthConfigurationValue, AuthConfigurationValue>();

/**
 * The grant picker: `value` becomes a configuration of `next`. The keys only the grant
 * it had has fields for leave the entry, so they aren't saved under a grant that never
 * reads them, and are kept beside it: switching back puts them where they were. Keys
 * both grants have, and keys the form has no field for, stay as they are.
 */
export function switchGrant(value: AuthConfigurationValue, next: Grant): void {
  const previous = grantOf(value);
  if (previous?.value === next.value) return;
  const kept = setAside.get(value) ?? {};
  const wanted = next.fields.map((f) => f.key);
  for (const { key } of previous?.fields ?? []) {
    if (wanted.includes(key) || !(key in value)) continue;
    kept[key] = value[key];
    delete value[key];
  }
  for (const key of wanted) {
    if (!(key in kept)) continue;
    if (!(key in value)) value[key] = kept[key];
    delete kept[key];
  }
  setAside.set(value, kept);
  value[KEYS.grantType] = next.value;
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

/**
 * What `field` shows for `value`: the file's boolean, the default otherwise. Text such
 * as `"false"` is no boolean, here as in the core, which never reads it as one.
 */
export function toggleOf(value: AuthConfigurationValue, field: ToggleField): boolean {
  const v = value[field.key];
  return typeof v === "boolean" ? v : field.default;
}

/** Writes a switch, as a JSON boolean. The default isn't written into an entry without the key. */
export function setToggle(value: AuthConfigurationValue, field: ToggleField, on: boolean): void {
  if (on === field.default && !(field.key in value)) return;
  value[field.key] = on;
}

// ------------------------------------------------------------------ what the form flags

/**
 * Why HttpDesk can't listen on `url` for a sign-in's redirect (the core's rule,
 * `redirect` in auth/config.rs, ADR-0013), or null: it must be plain `http` on
 * `localhost` or `127.0.0.1`, with the port written.
 */
export function redirectProblem(url: string): string | null {
  const written = url.trim();
  const example = "for example http://localhost:8765/callback";
  let parsed: URL;
  try {
    parsed = new URL(written);
  } catch {
    return `This isn't a URL. HttpDesk listens for the sign-in on this computer: ${example}.`;
  }
  if (parsed.protocol !== "http:") return `HttpDesk listens for the sign-in over plain http, not ${parsed.protocol.slice(0, -1)}: ${example}.`;
  if (parsed.username || parsed.password) return `A Redirect URL can't carry a user name or password: ${example}.`;
  if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1")
    return `${parsed.hostname || "This"} is not a loopback address. HttpDesk listens on this computer: use http://localhost or http://127.0.0.1.`;
  // The port has to be written, and the parser drops `:80`, http's default: that one is read from the text.
  const port = parsed.port !== "" ? Number(parsed.port) : writtenPort(written);
  if (port === 0) return `Port 0 can't be listened on. Use the port registered with the identity provider: ${example}.`;
  if (port === null) return `Add the port to listen on, as registered with the identity provider: ${example}.`;
  return null;
}

/**
 * The port written in the host's part of `url` (between `://` and the path, query or
 * fragment), as the core reads it (`written_port` in auth/config.rs); null when none is
 * written there, wherever else the text has one.
 */
function writtenPort(url: string): number | null {
  const start = url.indexOf("://");
  if (start < 0) return null;
  // A backslash ends the host's part of an http URL too, as the parser reads it.
  const authority = url.slice(start + 3).split(/[/?#\\]/)[0];
  const colon = authority.lastIndexOf(":");
  if (colon < 0 || authority.slice(0, colon).includes("@")) return null;
  const port = authority.slice(colon + 1);
  return /^[0-9]+$/.test(port) && Number(port) <= 65535 ? Number(port) : null;
}

/**
 * What is wrong with what `value` has for `field`, as the form can tell before a send,
 * or null. `resolve` gives a text with its `{{variables}}` filled in, or null when it
 * can't (one is undefined, or only known when sent): the text is then not judged.
 */
export function fieldProblem(value: AuthConfigurationValue, field: Field, resolve: (text: string) => string | null): string | null {
  switch (field.kind) {
    case "text": {
      const written = textOf(value, field.key);
      if (written.trim() === "") return field.required ? `${field.label} is required.` : null;
      if (!field.loopback) return null;
      const resolved = resolve(written);
      return resolved === null ? null : redirectProblem(resolved);
    }
    case "secret": {
      const { requiredUnless } = field;
      if (!requiredUnless || same(value[requiredUnless.key], requiredUnless.value)) return null;
      // Emptying the field leaves a reference to an emptied Secret (`writeSecret`): no secret either.
      const written = textOf(value, field.key);
      return written.trim() === "" || resolve(written)?.trim() === "" ? `${field.label} is required.` : null;
    }
    case "toggle": {
      const written = value[field.key];
      if (!field.booleanOnly || written === undefined || typeof written === "boolean") return null;
      return `The file has ${JSON.stringify(written)} here, which is neither true nor false. Switch it to write one.`;
    }
    case "choice":
    case "parameters":
      return null;
  }
}

/** How the form shows a field's problem: an error (red, keeps the configuration from being saved), or a warning (amber) about what the file wrote its own way. */
export function problemTone(field: Field): "error" | "warning" {
  return field.kind === "toggle" ? "warning" : "error";
}

/** A field's error: what keeps a configuration from being saved. */
export interface FieldError {
  key: string;
  label: string;
  text: string;
}

/**
 * The errors of `value` (`fieldProblem`s of `problemTone` error), in the form's order:
 * Save refuses a new or edited configuration with any. None for a configuration the form
 * doesn't edit, which is kept as written.
 */
export function configurationErrors(value: AuthConfigurationValue, resolve: (text: string) => string | null): FieldError[] {
  const grant = grantOf(value);
  if (!grant) return [];
  return grant.fields.flatMap((field) => {
    const text = problemTone(field) === "error" ? fieldProblem(value, field, resolve) : null;
    return text ? [{ key: field.key, label: field.label, text }] : [];
  });
}

/**
 * What a configuration is, as its row in the list says under its name: its grant, or
 * what makes it one the form only shows (`readOnly`); `usable` says whether requests
 * can use it (a Mock can), and `reason` why not when they can't.
 */
export function configurationKind(value: AuthConfigurationValue): { text: string; readOnly: boolean; usable: boolean; reason?: string } {
  const grant = grantOf(value);
  if (grant) return { text: grant.label, readOnly: false, usable: true };
  if (usableAsWritten(value)) return { text: "Mock token", readOnly: true, usable: true };
  const type = textOf(value, KEYS.type).trim();
  if (!same(type, TYPE_OAUTH2)) return { text: `${type || "No Type"} (unsupported)`, readOnly: true, usable: false, reason: type ? `HttpDesk doesn't support Type ${type}` : "it has no Type" };
  const written = textOf(value, KEYS.grantType).trim();
  return {
    text: `${written || "No Grant Type"} (unsupported)`,
    readOnly: true,
    usable: false,
    reason: written ? `HttpDesk doesn't support Grant Type ${written}` : "it has no Grant Type",
  };
}

/** A configuration Save refuses, and why. */
export interface SaveProblem {
  environment: string;
  name: string;
  errors: FieldError[];
}

/**
 * What keeps the Environments window from saving `edited`: each Auth configuration that
 * is new or changed since `saved` and has errors (`configurationErrors`, judged with
 * `resolver(environment)`). One saved as it is now is left alone, whatever it has: the
 * user may not be editing it, and Save must not be held up by a file written by hand.
 */
export function saveProblems(edited: EnvironmentSet, saved: EnvironmentSet, resolver: (environment: string) => (text: string) => string | null): SaveProblem[] {
  const problems: SaveProblem[] = [];
  for (const environment of edited.environments) {
    const before = saved.environments.find((e) => e.name === environment.name)?.authConfigurations ?? [];
    for (const configuration of environment.authConfigurations ?? []) {
      const was = before.find((c) => c.name === configuration.name);
      if (was && JSON.stringify(was.value) === JSON.stringify(configuration.value)) continue;
      const errors = configurationErrors(configuration.value, resolver(environment.name));
      if (errors.length) problems.push({ environment: environment.name, name: configuration.name, errors });
    }
  }
  return problems;
}

/** Save's line about `problems`: how many, and the fields of the first configuration ("2 problems in api: Token URL, Client ID"). */
export function saveProblemsText(problems: SaveProblem[]): string {
  const count = problems.reduce((n, p) => n + p.errors.length, 0);
  const counted = `${count} ${count === 1 ? "problem" : "problems"}`;
  const first = `${problems[0].name}: ${problems[0].errors.map((e) => e.label).join(", ")}`;
  return problems.length === 1 ? `${counted} in ${first}` : `${counted} in ${problems.length} Auth configurations. In ${first}`;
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

/** The Secrets `writeSecret` made, so it can take back one nobody else had: see its `optional`. */
const madeSecrets = new WeakSet<EnvVar>();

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
 *
 * With `optional` (a grant that works without the secret, as a public client) emptying
 * the field always removes the key, and with it the Secret if this is what made it and
 * no other configuration of the environment uses it. A Secret that was there before is
 * left as it is: requests may use it too.
 */
export function writeSecret(environment: Environment, shared: EnvVar[], configuration: AuthConfigurationEntry, text: string, key: string = KEYS.clientSecret, optional = false): void {
  const state = secretState(configuration.value, key);
  if (text === "" && (optional || state.kind !== "reference")) {
    delete configuration.value[key];
    if (state.kind !== "reference" || secretVariables(environment.authConfigurations ?? [], key).includes(state.variable)) return;
    const made = environment.variables.findIndex((v) => v.name.trim() === state.variable && madeSecrets.has(v));
    if (made >= 0) environment.variables.splice(made, 1);
    return;
  }
  const variable = state.kind === "reference" ? state.variable : freeSecretVariable(environment, shared, configuration, key);
  const existing = environment.variables.find((v) => v.name.trim() === variable);
  if (existing) {
    existing.value = text;
    existing.secret = true;
    // Text now, whatever JSON type the file had.
    delete existing.jsonType;
  } else {
    environment.variables.push({ name: variable, value: text, secret: true });
    // As the list now gives it back, which is what a later look finds.
    madeSecrets.add(environment.variables[environment.variables.length - 1]);
  }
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

/** How the Environments window keys a configuration it created and hasn't saved yet: by environment and name. */
export const freshKey = (environment: string, name: string): string => `${environment}\u0000${name}`;

/** Why `name` can't be a configuration's name beside `others` (its environment's other configurations), or null. */
export function nameError(name: string, others: string[]): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Give the Auth configuration a name.";
  // As the core reads a reference: the name is the first argument, quotes stripped (authReference.ts).
  if (NOT_IN_A_CONFIGURATION_NAME.some((c) => trimmed.includes(c))) return 'A name can\'t contain quotes, commas, brackets or braces: requests refer to it as {{$auth.token("name")}}.';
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

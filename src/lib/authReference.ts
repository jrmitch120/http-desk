// `{{$auth.token("name")}}`: a reference to an Auth configuration's Acquired token, and
// `{{$auth.idToken("name")}}` to its ID token (the JetBrains convention; GLOSSARY "Auth configuration"). Recognising one in a
// string, writing one, and listing the ones a request makes, as the core's Resolver
// reads them (`vars.rs`, `auth_token`): the name is the first argument, its quotes
// (single or double) optional. Also what autocomplete offers where a name goes.

import { segments } from "./http";
import type { PathCompletion } from "./requestPaths";
import { matchSuggestions } from "./suggest";
import type { Auth, AuthKind, EnvironmentSet, Request, Variable } from "./types";

/** Which token of the Auth configuration a reference reads (the core's `vars::AuthMember`). */
export type AuthMember = "token" | "idToken";

/** A reference to Auth configuration `name` (the core's `vars::AuthReference`). */
export interface AuthReference {
  name: string;
  member: AuthMember;
}

// As the core splits a call: the name is everything before `(`, so no space goes there.
const CALL = /^\$auth\.(token|idToken)\(([^)]*)\)?\s*$/;

/** The Auth configuration `reference` (the trimmed text between `{{` and `}}`) refers to, and which of its tokens, if it is such a reference. */
export function authReference(reference: string): AuthReference | null {
  const call = CALL.exec(reference);
  if (!call) return null;
  const name = call[2].split(",")[0].trim().replace(/^["']+|["']+$/g, "");
  return name ? { name, member: call[1] as AuthMember } : null;
}

/** The reference `text` consists of, when it is exactly one `$auth.token` or `$auth.idToken` and nothing else: a Bearer token that is an Auth configuration's. */
export function wholeAuthReference(text: string): AuthReference | null {
  const parts = segments(text.trim());
  return parts.length === 1 && parts[0].ref !== undefined ? authReference(parts[0].ref) : null;
}

/**
 * The Auth editor's types: the request model's kinds and OAuth 2.0, which is no kind of
 * its own (in the model or the file) but a Bearer token that is exactly one reference
 * (GLOSSARY "Auth configuration").
 */
export type AuthType = AuthKind | "oauth2";

/** The type the Auth editor shows `auth` as: OAuth 2.0 when it is a Bearer token that is one whole reference, however it was written. */
export function authType(auth: Pick<Auth, "kind" | "token">): AuthType {
  return auth.kind === "bearer" && wholeAuthReference(auth.token) ? "oauth2" : auth.kind;
}

/**
 * The characters a configuration's name can't contain: with one of them
 * `{{$auth.token("name")}}` wouldn't read back as a reference to it (the name is the
 * first argument, its quotes stripped). The core's `vars::NOT_IN_A_CONFIGURATION_NAME`.
 */
export const NOT_IN_A_CONFIGURATION_NAME = ['"', "'", ",", "(", ")", "{", "}"];

/** A reference to Auth configuration `name`, as written in a request: to its access token, or with `member` "idToken" to its ID token (the OAuth 2.0 pane's Send choice). */
export function authReferenceText(name: string, member: AuthMember = "token"): string {
  return `{{$auth.${member}("${name}")}}`;
}

/** The references in `text`, in order, each configuration once. */
export function authReferencesIn(text: string): AuthReference[] {
  const found: AuthReference[] = [];
  for (const { ref } of segments(text)) {
    const reference = ref === undefined ? null : authReference(ref);
    if (reference && !found.some((f) => f.name === reference.name && f.member === reference.member)) found.push(reference);
  }
  return found;
}

/**
 * The references `request` may make when it's sent: in its URL, params, headers, auth
 * and body, and in the values of the variables it can use: its own and `others` (its
 * file's, and its environment's for whoever knows them). Disabled parts aren't sent, so
 * they don't count. A variable's value counts whether or not the request uses it:
 * enough to know that a send may have acquired a token.
 */
export function requestAuthReferences(request: Request, others: Variable[] = []): AuthReference[] {
  const { auth, body } = request;
  const texts = [
    request.url,
    ...[...request.query.items, ...request.headers.items].filter((item) => item.enabled).flatMap((item) => [item.name, item.value]),
    ...(auth.enabled ? [auth.username, auth.password, auth.token, auth.keyValue] : []),
    ...(body.enabled ? [body.text] : []),
    ...[...others, ...request.variables].map((v) => v.value),
  ];
  return authReferencesIn(texts.join("\n"));
}

// Where a configuration's name is being typed: after the bracket of a member, an
// optional quote, and no comma or closing bracket yet.
const NAME_BEING_TYPED = /^\$auth\.(?:token|idToken)\(\s*(["']?)([^"'),]*)$/;

/**
 * What autocomplete offers with `typed` (a reference's text from after `{{` up to the
 * caret) when it is at the name of an Auth configuration, as in `$auth.token("ap`:
 * the `names` in scope for the request (those of environment `envName`, as its folder
 * gets it) that match what is typed, or why there are none. Null anywhere else.
 */
export function authNameCompletion(typed: string, names: readonly string[], envName: string | null): PathCompletion | null {
  const at = NAME_BEING_TYPED.exec(typed);
  if (!at) return null;
  const quote = at[1] || '"';
  const partial = at[2].trim();
  const options = matchSuggestions(partial, names).map(({ value }) => ({ label: value, insert: quote + value, detail: "Auth configuration" }));
  const hint =
    options.length || names.includes(partial)
      ? undefined
      : envName === null
        ? "No environment selected: Auth configurations belong to one"
        : names.length
          ? `No Auth configuration of environment "${envName}" matches`
          : `Environment "${envName}" has no Auth configurations`;
  return { from: typed.indexOf("(") + 1, options, ...(hint ? { hint } : {}), closing: `${quote})` };
}

/**
 * The names of the Auth configurations in scope for a request: those of environment
 * `envName` in `set`, its folder's environments (`app.envSetFor`), in file order. None
 * with no environment selected, or one the folder doesn't define.
 */
export function authConfigurationNames(set: EnvironmentSet | null, envName: string | null): string[] {
  const environment = envName === null ? undefined : set?.environments.find((e) => e.name === envName);
  return (environment?.authConfigurations ?? []).map((c) => c.name);
}

/** The names of the Auth configurations any environment of `set` has (a folder's environments, `app.envSetFor`), each once, in file order. */
export function anyAuthConfigurationNames(set: EnvironmentSet | null): string[] {
  return [...new Set((set?.environments ?? []).flatMap((e) => (e.authConfigurations ?? []).map((c) => c.name)))];
}

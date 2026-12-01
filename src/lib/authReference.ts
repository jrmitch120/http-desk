// `{{$auth.token("name")}}`: a reference to an Auth configuration's Acquired token
// (the JetBrains convention; GLOSSARY "Auth configuration"). Recognising one in a
// string, writing one, and listing the ones a request makes, as the core's Resolver
// reads them (`vars.rs`, `auth_token`): the name is the first argument, its quotes
// (single or double) optional.

import { segments } from "./http";
import type { Request, Variable } from "./types";

/** Which token of the Auth configuration a reference reads (the core's `vars::AuthMember`). */
export type AuthMember = "token";

/** A reference to Auth configuration `name` (the core's `vars::AuthReference`). */
export interface AuthReference {
  name: string;
  member: AuthMember;
}

// As the core splits a call: the name is everything before `(`, so no space goes there.
const CALL = /^\$auth\.token\(([^)]*)\)?\s*$/;

/** The Auth configuration `reference` (the trimmed text between `{{` and `}}`) refers to, if it is such a reference. */
export function authReference(reference: string): AuthReference | null {
  const args = CALL.exec(reference)?.[1];
  if (args === undefined) return null;
  const name = args.split(",")[0].trim().replace(/^["']+|["']+$/g, "");
  return name ? { name, member: "token" } : null;
}

/** The reference `text` consists of, when it is exactly one and nothing else: a Bearer token that is an Auth configuration's. */
export function wholeAuthReference(text: string): AuthReference | null {
  const parts = segments(text.trim());
  return parts.length === 1 && parts[0].ref !== undefined ? authReference(parts[0].ref) : null;
}

/** A reference to Auth configuration `name`, as written in a request. */
export function authReferenceText(name: string): string {
  return `{{$auth.token("${name}")}}`;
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
 * The references `request` makes when it's sent: in its URL, params, headers, auth and
 * body, and in the values of the variables it can use (its own and `fileVariables`).
 * Disabled parts aren't sent, so they don't count.
 */
export function requestAuthReferences(request: Request, fileVariables: Variable[] = []): AuthReference[] {
  const { auth, body } = request;
  const texts = [
    request.url,
    ...[...request.query.items, ...request.headers.items].filter((item) => item.enabled).flatMap((item) => [item.name, item.value]),
    ...(auth.enabled ? [auth.username, auth.password, auth.token, auth.keyValue] : []),
    ...(body.enabled ? [body.text] : []),
    ...[...fileVariables, ...request.variables].map((v) => v.value),
  ];
  return authReferencesIn(texts.join("\n"));
}

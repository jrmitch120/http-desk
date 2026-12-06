// What authorization a request has, as the Auth editor and the Multi-request edits tell
// them apart: the editor's type (OAuth 2.0 included, which the model and the file don't
// have), what an authorization writes, and the `Authorization` headers the editor
// doesn't model. GLOSSARY "Auth configuration", "Shared authorization".
import { wholeAuthReference } from "./authReference";
import { headerNamed } from "./http";
import type { Auth, AuthKind, Request } from "./types";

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

/** Which authorization `auth` is, by what it writes: its type and its text. Two are the same one when their identities are equal. */
export function authIdentity(auth: Auth): string {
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

/** A copy of `auth` to write into another request. By JSON: `auth` may be one of the store's state proxies, which structuredClone refuses. */
export const copyAuth = (auth: Auth): Auth => JSON.parse(JSON.stringify(auth)) as Auth;

/** A header line named `Authorization`, in any case. */
export const isAuthorizationHeader = headerNamed("Authorization");

/** Whether `req` has an `Authorization` header the Auth editor doesn't model (such as `Digest …`): an authorization of its own. */
export const unmodelledAuthorization = (req: Request) => req.headers.items.some(isAuthorizationHeader);

/** Whether `req` has an authorization of any kind, turned on or off, the editor's or a hand-written `Authorization` header. */
export const hasAuthorization = (req: Request) => req.auth.kind !== "none" || unmodelledAuthorization(req);

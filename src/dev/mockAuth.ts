// The dev mock's stand-in for Auth configurations and Acquired tokens (the core's
// `auth` module), called from mock.ts: which token the mock "acquired" for each Auth
// configuration, and its last token request, kept like the Session keeps them. No
// identity provider is involved: a token is made up when a send or an Acquire action
// needs one, lasts an hour, and is reused until then.
//
// The mock's Auth configurations themselves are in its environments
// (`Environment.authConfigurations`), like the core's.

import { requestAuthReferences } from "../lib/authReference";
import { MASK } from "../lib/vars";
import type { EnvironmentSet, Request, SendError, TokenRequestRecord, TokenStatus, Variable } from "../lib/types";

/** How long a made-up token lasts. */
const LIFETIME_MS = 60 * 60 * 1000;

/** An Acquired token of the mock's Session. */
interface Held {
  token: string;
  /** When it expires (epoch ms). */
  expiresAt: number;
}

/** The Acquired tokens of the mock's Session, by environment and configuration name. */
let tokens = new Map<string, Held>();
/** The last token request of each configuration, by the same key. */
let lastRequests = new Map<string, TokenRequestRecord>();
/** How many tokens the mock has made up: each is different, so a test can tell a reuse from a new one. */
let acquired = 0;
/** Every token request the mock "sent", in order: the configuration's name and whether it gave a token (`window.__mock.tokenRequests`). */
export const tokenRequests: { name: string; environment: string; ok: boolean }[] = [];

const tokenKey = (environment: string, name: string) => `${environment}\0${name}`;

/** Like the core's `Session::clear` (and a new Session): every Acquired token and token request kept is discarded. */
export function clearAcquiredTokens(): void {
  tokens = new Map();
  lastRequests = new Map();
}

/** The entry of configuration `name` in `environment` of `set`, if it has one. */
function configuration(set: EnvironmentSet, environment: string, name: string): Record<string, unknown> | undefined {
  return set.environments.find((e) => e.name === environment)?.authConfigurations?.find((c) => c.name === name)?.value;
}

/** The token request the core would send for `entry`, masked as it keeps it. */
function tokenRequest(entry: Record<string, unknown>): TokenRequestRecord["request"] {
  const scope = typeof entry.Scope === "string" && entry.Scope ? `&scope=${encodeURIComponent(entry.Scope)}` : "";
  const body = `grant_type=client_credentials${scope}`;
  return {
    method: "POST",
    url: String(entry["Token URL"] ?? ""),
    headers: [
      ["Authorization", MASK],
      ["Content-Type", "application/x-www-form-urlencoded"],
      ["Accept", "application/json"],
    ],
    bodyPreview: body,
    bodySize: body.length,
  };
}

/** The held token of `key`, unless it has expired. */
function valid(key: string): Held | undefined {
  const held = tokens.get(key);
  return held && held.expiresAt > Date.now() ? held : undefined;
}

/**
 * "Sends" the token request of configuration `name` in `environment`, whose entry is
 * `entry`, and keeps it as its last: with `refusal` the identity provider answers 401
 * (and the refusal is thrown, like the core's), otherwise a new token is held.
 */
function request(environment: string, name: string, entry: Record<string, unknown>, refusal: SendError | null): void {
  const key = tokenKey(environment, name);
  tokenRequests.push({ name, environment, ok: !refusal });
  if (refusal) {
    const body = refusal.kind === "auth" && refusal.details.reason === "provider" ? refusal.details.body : refusal.message;
    lastRequests.set(key, { status: 401, request: tokenRequest(entry), error: body });
    throw structuredClone(refusal);
  }
  lastRequests.set(key, { status: 200, request: tokenRequest(entry), error: null });
  tokens.set(key, { token: `mock-token-${++acquired}`, expiresAt: Date.now() + LIFETIME_MS });
}

/**
 * Like the core's send: a token is acquired for each Auth configuration `request` refers
 * to that `environment` of `set` (the request's folder's) has and that holds none yet.
 * Returns the names it acquired one for.
 */
export function acquireForSend(sent: Request, fileVariables: Variable[], set: EnvironmentSet, environment: string | null): string[] {
  const newly: string[] = [];
  for (const { name } of requestAuthReferences(sent, fileVariables)) {
    const entry = environment === null ? undefined : configuration(set, environment, name);
    if (environment === null || !entry || valid(tokenKey(environment, name))) continue;
    request(environment, name, entry, null);
    newly.push(name);
  }
  return newly;
}

/**
 * Like the core's Acquire actions (`auth::actions::acquire`): "Acquire or refresh"
 * leaves a valid token alone, `force` always makes up a new one. With `refusal` the
 * identity provider refuses every token request. Returns the status of the token then held.
 */
export function acquireToken(set: EnvironmentSet, environment: string | null, name: string, force: boolean, refusal: SendError | null): TokenStatus {
  const entry = environment === null ? undefined : configuration(set, environment, name);
  // The Auth editor turns its actions off without a configuration, so the mock doesn't word the core's errors for it.
  if (environment === null || !entry) throw `The mock has no Auth configuration ${name} in environment ${environment}`;
  if (force || !valid(tokenKey(environment, name))) request(environment, name, entry, refusal);
  return tokenStatus(environment, name);
}

/** Like the core's `auth::actions::token_status`: whether a token is held for the configuration, and until when. */
export function tokenStatus(environment: string | null, name: string): TokenStatus {
  const held = environment === null ? undefined : valid(tokenKey(environment, name));
  return held ? { held: true, expiresAt: new Date(held.expiresAt).toISOString() } : { held: false, expiresAt: null };
}

/** Like the core's `auth::actions::last_token_request`: the configuration's latest token request, or null. */
export function lastTokenRequest(environment: string | null, name: string): TokenRequestRecord | null {
  return (environment === null ? undefined : lastRequests.get(tokenKey(environment, name))) ?? null;
}

/** The Acquired token held for configuration `name` in `environment`, if any. */
export function acquiredToken(environment: string | null, name: string): string | undefined {
  return environment === null ? undefined : valid(tokenKey(environment, name))?.token;
}

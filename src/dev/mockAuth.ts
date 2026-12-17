// The dev mock's stand-in for Auth configurations and Acquired tokens (the core's
// `auth` module), called from mock.ts: which token the mock "acquired" for each Auth
// configuration, and its last token request, kept like the Session keeps them. No
// identity provider is involved: a token is made up when a send or an Acquire action
// needs one, lasts an hour, and is reused until then. For a configuration of the
// authorization code grant the send first waits for the mock's "user" to sign in
// (`signInForSend`), without any browser.
//
// The mock's Auth configurations themselves are in its environments
// (`Environment.authConfigurations`), like the core's.

import { emit } from "@tauri-apps/api/event";
import { requestAuthReferences } from "../lib/authReference";
import { MASK } from "../lib/vars";
import { automaticAcquisitionOff, noAuthConfiguration, noAuthEnvironment } from "./coreMessages";
import type { AuthConfigurationEntry, EnvironmentSet, HeldToken, Request, SendError, TokenRequestRecord, TokenStatus, TokenTest, Variable } from "../lib/types";

/** How long a made-up token lasts. */
const LIFETIME_MS = 60 * 60 * 1000;

/** An Acquired token of the mock's Session. */
interface Held {
  /** What the Session panel names it by to discard it: the number of its made-up token. */
  id: number;
  token: string;
  /** The `fingerprint` of the entry it was acquired with: like the core, a token is used only while the configuration's values are the same. */
  entry: string;
  /** When it expires (epoch ms). */
  expiresAt: number;
}

/** The Acquired tokens of the mock's Session, by environment and configuration name: like the core, one per set of values (entry) acquired with, latest last. */
let tokens = new Map<string, Held[]>();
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

/**
 * The references `sent` makes, as the core finds them: in the request, its variables,
 * `fileVariables`, and the values of the variables `environment` of `set` gives it.
 */
function references(sent: Request, fileVariables: Variable[], set: EnvironmentSet, environment: string | null) {
  const own = set.environments.find((e) => e.name === environment)?.variables ?? [];
  return requestAuthReferences(sent, [...fileVariables, ...set.shared, ...own]);
}

/** The token request the core would send for `entry`, masked as it keeps it. */
function tokenRequest(entry: Record<string, unknown>): TokenRequestRecord["request"] {
  const scope = typeof entry.Scope === "string" && entry.Scope ? `&scope=${encodeURIComponent(entry.Scope)}` : "";
  const body = signsIn(entry) ? `grant_type=authorization_code&code=${MASK}` : `grant_type=client_credentials${scope}`;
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

/** Whether `entry` is of the authorization code grant: its token takes a sign-in. */
const signsIn = (entry: Record<string, unknown>) => String(entry["Grant Type"] ?? "").toLowerCase() === "authorization code";

/** Like the core's `Fingerprint`: what decides which token an entry gets (all of it but `Acquire Automatically`). */
function fingerprint(entry: Record<string, unknown>): string {
  const { "Acquire Automatically": _, ...rest } = entry;
  return JSON.stringify(rest);
}

/** The held token of `key` acquired with `entry` (the configuration's entry now; without one, the latest), unless it has expired. */
function valid(key: string, entry?: Record<string, unknown>): Held | undefined {
  const all = tokens.get(key) ?? [];
  const held = entry ? all.find((h) => h.entry === fingerprint(entry)) : all.at(-1);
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
  const others = (tokens.get(key) ?? []).filter((h) => h.entry !== fingerprint(entry));
  const id = ++acquired;
  tokens.set(key, [...others, { id, token: `mock-token-${id}`, entry: fingerprint(entry), expiresAt: Date.now() + LIFETIME_MS }]);
}

/**
 * Like the core's send: a token is acquired for each Auth configuration `request` refers
 * to that `environment` of `set` (the request's folder's) has and that holds none yet,
 * before anything goes to the API. With `refusal` the identity provider refuses the
 * token request, which is then the send's error (thrown). Returns the names it acquired
 * one for.
 */
export function acquireForSend(sent: Request, fileVariables: Variable[], set: EnvironmentSet, environment: string | null, refusal: SendError | null = null): string[] {
  const newly: string[] = [];
  for (const { name } of references(sent, fileVariables, set, environment)) {
    const entry = environment === null ? undefined : configuration(set, environment, name);
    if (environment === null || !entry || valid(tokenKey(environment, name), entry)) continue;
    request(environment, name, entry, refusal);
    newly.push(name);
  }
  return newly;
}

/**
 * Like the core's send (`AuthProblem::NoEnvironment`, `NoConfiguration`,
 * `AutomaticAcquisitionOff`): the send error for the first Auth configuration `sent`
 * refers to that `environment` of `set` (the request's folder's) doesn't have, or has
 * with `"Acquire Automatically": false` and no valid token, or for the first it refers
 * to at all with no environment selected. Null when every reference can be satisfied.
 * Nothing is sent then.
 */
export function authProblemForSend(sent: Request, fileVariables: Variable[], set: EnvironmentSet, environment: string | null): SendError | null {
  for (const { name } of references(sent, fileVariables, set, environment)) {
    if (environment === null) return { kind: "auth", message: noAuthEnvironment(name), details: { name, reason: "noEnvironment" } };
    if (!configuration(set, environment, name)) {
      return { kind: "auth", message: noAuthConfiguration(name, environment), details: { name, reason: "noConfiguration", environment } };
    }
    const entry = configuration(set, environment, name);
    if (entry?.["Acquire Automatically"] === false && !valid(tokenKey(environment, name), entry)) {
      return { kind: "auth", message: automaticAcquisitionOff(name), details: { name, reason: "automaticAcquisitionOff" } };
    }
  }
  return null;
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
  if (force || !valid(tokenKey(environment, name), entry)) request(environment, name, entry, refusal);
  return tokenStatus(set, environment, name);
}

/**
 * Like the core's Test (`auth::actions::test`): a new token for configuration `name` of
 * `environment` as `set` (the Environments window's edits) has it, kept in the Session
 * like any acquired, or the refusal (`refusal`) with the request beside it. The token
 * comes with an ID token when the Scope asks for `openid`.
 */
export function testConfiguration(set: EnvironmentSet, environment: string, name: string, refusal: SendError | null): TokenTest {
  const entry = configuration(set, environment, name);
  if (!entry) throw `The mock has no Auth configuration ${name} in environment ${environment}`;
  const record = () => lastRequests.get(tokenKey(environment, name)) ?? null;
  try {
    request(environment, name, entry, refusal);
  } catch (e) {
    return { token: null, error: e as SendError, request: record() };
  }
  const held = valid(tokenKey(environment, name), entry)!;
  const idToken = /(^|\s)openid(\s|$)/.test(String(entry.Scope ?? ""));
  return { token: { expiresAt: new Date(held.expiresAt).toISOString(), idToken }, error: null, request: record() };
}

/**
 * Like the core's `auth::actions::token_status`: whether a token is held for the
 * configuration, and until when, and whether a send acquires one (`set` has its entry).
 * The mock has no refresh tokens, so an expired one is never `refreshable`.
 */
export function tokenStatus(set: EnvironmentSet, environment: string | null, name: string): TokenStatus {
  const held = environment === null ? undefined : valid(tokenKey(environment, name), configuration(set, environment, name));
  const acquiredBySend = environment === null || configuration(set, environment, name)?.["Acquire Automatically"] !== false;
  return { held: !!held, expiresAt: held ? new Date(held.expiresAt).toISOString() : null, refreshable: false, acquiredBySend };
}

/** Like the core's `auth::actions::last_token_request`: the configuration's latest token request, or null. */
export function lastTokenRequest(environment: string | null, name: string): TokenRequestRecord | null {
  return (environment === null ? undefined : lastRequests.get(tokenKey(environment, name))) ?? null;
}

/**
 * Like the core's `auth::actions::held_tokens`: every token held, for the Session panel.
 * Each configuration's together (by environment, then name), the one `set` (the saved
 * environments) has the values of first, then the others, latest first. `envFile` is the
 * shared file every one of the mock's configurations is taken to come from.
 */
export function heldTokens(set: EnvironmentSet, envFile: string): HeldToken[] {
  return [...tokens.keys()].sort().flatMap((key) => {
    const [environment, name] = key.split("\0");
    const saved = configuration(set, environment, name);
    const rows = (tokens.get(key) ?? []).map((h) => ({
      id: h.id,
      envFile,
      environment,
      name,
      usable: h.expiresAt > Date.now(),
      expiresAt: new Date(h.expiresAt).toISOString(),
      refreshable: false,
      usedBySends: !!saved && h.entry === fingerprint(saved),
    }));
    return rows.reverse().sort((a, b) => Number(b.usedBySends) - Number(a.usedBySends));
  });
}

/** Like the core's `AcquiredTokens::discard`: the token `heldTokens` gave as `id` goes, and nothing else; whether it was held. */
export function discardToken(id: number): boolean {
  for (const [key, held] of tokens) {
    const rest = held.filter((h) => h.id !== id);
    if (rest.length === held.length) continue;
    tokens.set(key, rest);
    return true;
  }
  return false;
}

/** The Auth configurations `sent` refers to whose token is held now, by name. */
export function heldReferences(sent: Request, fileVariables: Variable[], set: EnvironmentSet, environment: string | null): string[] {
  return [...new Set(references(sent, fileVariables, set, environment).map((r) => r.name))].filter((name) => acquiredToken(environment, name) !== undefined);
}

/** The Acquired token held for configuration `name` in `environment`, if any. */
export function acquiredToken(environment: string | null, name: string): string | undefined {
  return environment === null ? undefined : valid(tokenKey(environment, name))?.token;
}

// `?signIn=<ms>` or `?signIn=never`: the `local` environment also has Auth configuration
// `user`, of the authorization code grant, whose sign-in the mock's user finishes after
// that long, or never (until the send is cancelled).
const signIn = new URLSearchParams(location.search).get("signIn");

/** The Auth configuration `?signIn=` adds to the mock's `local` environment, if it's set. */
export const signInConfiguration: AuthConfigurationEntry | null =
  signIn === null
    ? null
    : {
        name: "user",
        value: {
          Type: "OAuth2",
          "Grant Type": "Authorization Code",
          "Auth URL": "https://idp.example.com/authorize",
          "Token URL": "https://idp.example.com/token",
          "Redirect URL": "http://localhost:8765/callback",
          "Client ID": "demo-client",
          PKCE: true,
        },
      };

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Like the core's sign-in (ADR-0013): for each authorization-code Auth configuration
 * `request` refers to that holds no token, the send `runId` says it is waiting on the
 * identity provider's host (`sign-in-waiting`) until the mock's user has signed in.
 * Returns false when `cancelled` said the send was cancelled meanwhile.
 */
export async function signInForSend(
  runId: string,
  request: Request,
  fileVariables: Variable[],
  set: EnvironmentSet,
  environment: string | null,
  cancelled: () => boolean,
): Promise<boolean> {
  const configurations = set.environments.find((e) => e.name === environment)?.authConfigurations ?? [];
  for (const { name } of references(request, fileVariables, set, environment)) {
    const value = configurations.find((c) => c.name === name)?.value;
    if (environment === null || !value || !signsIn(value) || valid(tokenKey(environment, name), value)) continue;
    if (!(await userSignsIn(runId, value, cancelled))) return false;
  }
  return true;
}

/** `runId` waits for the mock's user to sign in for the configuration whose entry is `entry`; false when `cancelled` said it was cancelled meanwhile. */
async function userSignsIn(runId: string, entry: Record<string, unknown>, cancelled: () => boolean): Promise<boolean> {
  await emit("sign-in-waiting", { runId, host: new URL(String(entry["Auth URL"])).host });
  const until = signIn === "never" ? Infinity : Date.now() + (Number(signIn) || 0);
  while (Date.now() < until && !cancelled()) await delay(25);
  await emit("sign-in-waiting", { runId, host: null });
  return !cancelled();
}

/**
 * Like the core's sign-in for an Acquire action: when the action `runId` would ask for a
 * token of an authorization-code configuration (`force`, or none valid), it first waits
 * for the mock's user to sign in. Returns false when it was cancelled meanwhile.
 */
export async function signInForAction(runId: string, set: EnvironmentSet, environment: string | null, name: string, force: boolean, cancelled: () => boolean): Promise<boolean> {
  const entry = environment === null ? undefined : configuration(set, environment, name);
  if (environment === null || !entry || !signsIn(entry) || (!force && valid(tokenKey(environment, name), entry))) return true;
  return userSignsIn(runId, entry, cancelled);
}

/** Like the core's sign-in for Test: an authorization-code configuration of `set` waits for the mock's user to sign in. False when cancelled meanwhile. */
export async function signInForTest(runId: string, set: EnvironmentSet, environment: string, name: string, cancelled: () => boolean): Promise<boolean> {
  const entry = configuration(set, environment, name);
  return !entry || !signsIn(entry) || userSignsIn(runId, entry, cancelled);
}

// The dev mock's stand-in for Auth configurations and Acquired tokens (the core's
// `auth` module), called from mock.ts: which token the mock "acquired" for each Auth
// configuration, kept like the Session keeps them. No identity provider is involved:
// a token is made up the first time a send needs one and reused after that. For a
// configuration of the authorization code grant the send first waits for the mock's
// "user" to sign in (`signInForSend`), without any browser.
//
// The mock's Auth configurations themselves are in its environments
// (`Environment.authConfigurations`), like the core's.

import { emit } from "@tauri-apps/api/event";
import { requestAuthReferences } from "../lib/authReference";
import type { AuthConfigurationEntry, EnvironmentSet, Request, Variable } from "../lib/types";

/** The Acquired tokens of the mock's Session, by environment and configuration name. */
let tokens = new Map<string, string>();
/** How many tokens the mock has made up: each is different, so a test can tell a reuse from a new one. */
let acquired = 0;

const tokenKey = (environment: string, name: string) => `${environment}\0${name}`;

/** Like the core's `Session::clear` (and a new Session): every Acquired token is discarded. */
export function clearAcquiredTokens(): void {
  tokens = new Map();
}

/**
 * Like the core's send: a token is acquired for each Auth configuration `request` refers
 * to that `environment` of `set` (the request's folder's) has and that holds none yet.
 * Returns the names it acquired one for.
 */
export function acquireForSend(request: Request, fileVariables: Variable[], set: EnvironmentSet, environment: string | null): string[] {
  const configurations = set.environments.find((e) => e.name === environment)?.authConfigurations ?? [];
  const newly: string[] = [];
  for (const { name } of requestAuthReferences(request, fileVariables)) {
    if (environment === null || !configurations.some((c) => c.name === name) || tokens.has(tokenKey(environment, name))) continue;
    tokens.set(tokenKey(environment, name), `mock-token-${++acquired}`);
    newly.push(name);
  }
  return newly;
}

/** The Acquired token held for configuration `name` in `environment`, if any. */
export function acquiredToken(environment: string | null, name: string): string | undefined {
  return environment === null ? undefined : tokens.get(tokenKey(environment, name));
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
  for (const { name } of requestAuthReferences(request, fileVariables)) {
    const value = configurations.find((c) => c.name === name)?.value;
    const signsIn = String(value?.["Grant Type"] ?? "").toLowerCase() === "authorization code";
    if (environment === null || !value || !signsIn || tokens.has(tokenKey(environment, name))) continue;
    await emit("sign-in-waiting", { runId, host: new URL(String(value["Auth URL"])).host });
    const until = signIn === "never" ? Infinity : Date.now() + (Number(signIn) || 0);
    while (Date.now() < until && !cancelled()) await delay(25);
    await emit("sign-in-waiting", { runId, host: null });
    if (cancelled()) return false;
  }
  return true;
}

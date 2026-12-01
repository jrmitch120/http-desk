// The dev mock's stand-in for Auth configurations and Acquired tokens (the core's
// `auth` module), called from mock.ts: which token the mock "acquired" for each Auth
// configuration, kept like the Session keeps them. No identity provider is involved:
// a token is made up the first time a send needs one and reused after that.
//
// The mock's Auth configurations themselves are in its environments
// (`Environment.authConfigurations`), like the core's.

import { requestAuthReferences } from "../lib/authReference";
import type { EnvironmentSet, Request, Variable } from "../lib/types";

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

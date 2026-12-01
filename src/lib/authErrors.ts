// Explaining a send blocked by an Auth configuration (a send error of kind `auth`): the
// request uses `{{$auth.token("name")}}` and no token could be had for it. The core says
// which problem it is in `details.reason` (`AuthError::reason` in
// crates/httpdesk-core/src/auth.rs) and owns the message; the heading, the hint and
// the fix-it button are chosen here, by reason. A new reason is one member of
// `AuthErrorDetails` and one entry in `HEADINGS` and in `hintFor`, which don't compile
// without it; `authErrorFix` names only the reasons that have a button. A reason this
// build doesn't know (a newer core) is explained in general terms (`known`).

import type { SendErrorFix } from "./sendError";

/**
 * The `details` of a send error of kind `auth` (the core's `AuthError::details`):
 * the Auth configuration's `name` as the request wrote it, why it gave no token, and
 * what that reason adds.
 */
export type AuthErrorDetails = { name: string } & (
  /** No environment is selected: Auth configurations belong to one. */
  | { reason: "noEnvironment" }
  /** The selected environment has no Auth configuration of that name for the request's folder. */
  | { reason: "noConfiguration"; environment: string }
  /** Its `Type` or `Grant Type` is `value`, which HttpDesk doesn't acquire a token for. */
  | { reason: "unsupportedType" | "unsupportedGrant"; value: string }
  /** It has no `key`, which its grant needs. */
  | { reason: "missingKey"; key: string }
  /** Its values use `variables`, which `environment` doesn't define. */
  | { reason: "undefinedVariables"; environment: string; variables: string[] }
  /** The request was resolved with no Acquired token for it. */
  | { reason: "notAcquired" }
  /** Its `Acquire Automatically` is `false` and no valid Acquired token is held: only an Acquire action gets one. */
  | { reason: "automaticAcquisitionOff" }
  /** The identity provider answered the token request with `status` and `body`. */
  | { reason: "provider"; status: number; body: string }
  /** The token request to `url` got no answer. */
  | { reason: "tokenRequest"; url: string }
  /** The identity provider answered with success, but with no token. */
  | { reason: "invalidResponse" }
  /** Its `key` (a path of keys, for a nested one) holds `value`, which isn't a value it can have. */
  | { reason: "unsupportedValue"; key: string; value: string }
  /** Its `Redirect URL`, `url`, isn't a loopback address with a port, which a sign-in listens on (ADR-0013). */
  | { reason: "redirectNotLoopback"; url: string }
  /** The token needs a sign-in, and the send was part of a Run, which doesn't wait for one. */
  | { reason: "signInNeeded" }
  /** The sign-in couldn't listen on `port`, its `Redirect URL`'s: `inUse` when something else is using it. */
  | { reason: "portUnavailable"; port: number; inUse: boolean }
  /** The browser couldn't be opened on the identity provider's page. */
  | { reason: "browserNotOpened" }
  /** Nobody finished signing in at `host` in time. */
  | { reason: "signInTimedOut"; host: string }
  /** The identity provider redirected back with `error` (and what it said about it) instead of a code. */
  | { reason: "signInRefused"; error: string; description: string | null }
  /** Its `key` uses `variable`, a dynamic variable that reads from this computer: none is resolved inside a configuration. */
  | { reason: "readsOutside"; key: string; variable: string }
  /** The request reads its ID token, and it has none. */
  | { reason: "noIdToken" }
  /** The Session was cleared while its token was being acquired (a sign-in, typically): the token wasn't kept. */
  | { reason: "sessionCleared" }
);

/** Every reason the core gives. */
export type AuthErrorReason = AuthErrorDetails["reason"];

const HEADINGS: Record<AuthErrorReason, string> = {
  noEnvironment: "No environment for the Auth configuration",
  noConfiguration: "Auth configuration not found",
  unsupportedType: "Auth configuration not supported",
  unsupportedGrant: "Auth configuration not supported",
  missingKey: "Auth configuration incomplete",
  undefinedVariables: "Undefined variables in the Auth configuration",
  notAcquired: "No token acquired",
  automaticAcquisitionOff: "No token acquired",
  provider: "The identity provider refused the token request",
  tokenRequest: "Token request failed",
  invalidResponse: "The identity provider gave no token",
  unsupportedValue: "Auth configuration not supported",
  redirectNotLoopback: "Redirect URL not supported",
  signInNeeded: "Sign-in needed",
  portUnavailable: "Redirect port unavailable",
  browserNotOpened: "Could not open the browser",
  signInTimedOut: "Sign-in timed out",
  signInRefused: "The identity provider refused the sign-in",
  readsOutside: "Auth configuration not supported",
  noIdToken: "No ID token",
  sessionCleared: "Session cleared while acquiring the token",
};

/** Whether `details` has a reason this build knows: the core may be newer than the page. */
const known = (details: AuthErrorDetails): boolean => Object.hasOwn(HEADINGS, details.reason);

/** The error panel's heading for an Auth configuration problem. */
export function authErrorHeading(details: AuthErrorDetails): string {
  if (!known(details)) return "Could not get a token";
  if (details.reason === "portUnavailable" && details.inUse) return "Redirect port in use";
  return HEADINGS[details.reason];
}

/** The hint under the core's message: every one of these stopped the send before anything went to the API. */
export function authErrorHint(details: AuthErrorDetails): string | null {
  return known(details) ? hintFor(details) : "Nothing was sent.";
}

/** The hint for each reason. No `default`: a new reason doesn't compile until it has one. */
function hintFor(details: AuthErrorDetails): string {
  const configuration = `Auth configuration \`${details.name}\``;
  switch (details.reason) {
    case "noEnvironment":
    case "noConfiguration":
    case "unsupportedType":
    case "unsupportedGrant":
    case "missingKey":
    case "undefinedVariables":
    case "notAcquired":
    case "unsupportedValue":
    case "redirectNotLoopback":
    case "readsOutside":
    case "noIdToken":
      return "Nothing was sent.";
    case "sessionCleared":
      return "Nothing was sent to the API. A token acquired for a Session that has since been cleared is discarded.";
    case "automaticAcquisitionOff":
      return `Nothing was sent. A send doesn't acquire a token for ${configuration}, which has "Acquire Automatically": false. Acquire one, then send again.`;
    case "signInNeeded":
      return "Nothing was sent for this request. The Acquired token is kept for the Session, so one sign-in is enough for the Run.";
    case "portUnavailable":
      return `Nothing was sent, and the browser wasn't opened. HttpDesk listens on the port only while a sign-in for ${configuration} is in progress.`;
    case "browserNotOpened":
      return `Nothing was sent. Check the Auth URL of ${configuration}.`;
    case "signInTimedOut":
      return "Nothing was sent to the API. The browser tab that was opened no longer leads anywhere: send again for a new one.";
    case "signInRefused":
      return `Nothing was sent to the API. Check the Client ID, Scope and Redirect URL of ${configuration} against what is registered with the identity provider.`;
    case "provider":
      return `Nothing was sent to the API. Check the Client ID, Client Secret and Scope of ${configuration}.`;
    case "tokenRequest":
      return `Nothing was sent to the API. Check the Token URL of ${configuration}, and that the identity provider is reachable.`;
    case "invalidResponse":
      return `Nothing was sent to the API. Check that the Token URL of ${configuration} is the identity provider's token endpoint.`;
  }
}

/** The fix-it button for an Auth configuration problem, or `null` when Retry is all there is. */
export function authErrorFix(details: AuthErrorDetails): SendErrorFix | null {
  switch (details.reason) {
    case "noEnvironment":
      return { label: "Choose environment", run: (actions) => actions.chooseEnvironment() };
    // Where the configuration is, or is missing: its environment's Auth configurations.
    case "noConfiguration":
      return { label: "Open Environments", run: (actions, tabId) => actions.openAuthConfigurationsFor(tabId, details.environment) };
    // What a send won't do for this configuration: the Auth editor's "Acquire or refresh", from here.
    case "automaticAcquisitionOff":
      return { label: "Acquire token", run: (actions, tabId) => void actions.acquireTokenFor(tabId, details.name) };
    default:
      return null;
  }
}

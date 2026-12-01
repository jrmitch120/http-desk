// Explaining a send blocked by an Auth configuration (a send error of kind `auth`): the
// request uses `{{$auth.token("name")}}` and no token could be had for it. The core says
// which problem it is in `details.reason` (`AuthError::reason` in
// crates/httpdesk-core/src/auth.rs) and owns the message; the heading, the hint and
// the fix-it button are chosen here, by reason. A new reason is one member of
// `AuthErrorDetails` and one entry in each of the three functions below.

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
  /** The identity provider answered the token request with `status` and `body`. */
  | { reason: "provider"; status: number; body: string }
  /** The token request to `url` got no answer. */
  | { reason: "tokenRequest"; url: string }
  /** The identity provider answered with success, but with no token. */
  | { reason: "invalidResponse" }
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
  provider: "The identity provider refused the token request",
  tokenRequest: "Token request failed",
  invalidResponse: "The identity provider gave no token",
};

/** The error panel's heading for an Auth configuration problem. */
export function authErrorHeading(details: AuthErrorDetails): string {
  return HEADINGS[details.reason] ?? "Could not get a token";
}

/** The hint under the core's message: every one of these stopped the send before anything went to the API. */
export function authErrorHint(details: AuthErrorDetails): string | null {
  const configuration = `Auth configuration \`${details.name}\``;
  switch (details.reason) {
    case "noEnvironment":
    case "noConfiguration":
    case "unsupportedType":
    case "unsupportedGrant":
    case "missingKey":
    case "undefinedVariables":
    case "notAcquired":
      return "Nothing was sent.";
    case "provider":
      return `Nothing was sent to the API. Check the Client ID, Client Secret and Scope of ${configuration}.`;
    case "tokenRequest":
      return `Nothing was sent to the API. Check the Token URL of ${configuration}, and that the identity provider is reachable.`;
    case "invalidResponse":
      return `Nothing was sent to the API. Check that the Token URL of ${configuration} is the identity provider's token endpoint.`;
    default:
      return "Nothing was sent.";
  }
}

/** The fix-it button for an Auth configuration problem, or `null` when Retry is all there is. */
export function authErrorFix(details: AuthErrorDetails): SendErrorFix | null {
  switch (details.reason) {
    case "noEnvironment":
      return { label: "Choose environment", run: (actions) => actions.chooseEnvironment() };
    default:
      return null;
  }
}

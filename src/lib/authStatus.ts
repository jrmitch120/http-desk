// What the Auth editor says about the Auth configuration a Bearer token refers to
// (`AuthConfigurationStatus.svelte`, #270): the wording of its Acquired token's status,
// why a reference has no configuration to act on, when to look at the status again, and
// the last token request as text. Pure: the component reads the status from the shell
// (`authTokens.svelte.ts`).

import { timeOrDate } from "./http";
import type { HeldToken, SendError, SentRequest, TokenStatus } from "./types";
import { MASK } from "./vars";

/**
 * How long before its expiry the core stops using an Acquired token (`EXPIRY_MARGIN` in
 * crates/httpdesk-core/src/auth/tokens.rs): from then on its status says none is held.
 */
export const EXPIRY_MARGIN_MS = 30_000;

/** What a send does about a token it doesn't acquire: the configuration has `"Acquire Automatically": false`, so only the Acquire actions get one. */
const NOT_BY_SEND = '("Acquire Automatically": false)';

/** The status line while an authorization code sign-in waits on the browser (SignInWaiting shows it with the host in monospace). */
export const signInWaitingText = (host: string) => `Waiting for sign-in at ${host} in your browser…`;

/**
 * The status line for `status`, read at `now`: whether a token is held and when it
 * expires; if not, whether it expired with its refresh token still held, and what the
 * next send does about it (nothing, for a configuration that doesn't acquire automatically).
 */
export function tokenStatusText(status: TokenStatus, now: Date = new Date()): string {
  if (!status.held) {
    if (!status.acquiredBySend) {
      return status.refreshable
        ? `The Acquired token has expired. A send doesn't refresh it ${NOT_BY_SEND}: use Get token.`
        : `No Acquired token. A send doesn't acquire one ${NOT_BY_SEND}: use Get token.`;
    }
    return status.refreshable ? "The Acquired token has expired. Sending the request refreshes it, without a new sign-in." : "No Acquired token. Sending the request acquires one.";
  }
  if (status.expiresAt === null) return "Acquired token held for this Session. The identity provider gave it no expiry.";
  // Like History's times: the time alone today, with its date on another day.
  return `Acquired token held. It expires at ${timeOrDate(status.expiresAt, now)}.`;
}

/** The Environments window's short line for `status`, read at `now`: whether a token is held and until when. */
export function tokenStatusShort(status: TokenStatus, now: Date = new Date()): string {
  if (!status.held) return status.refreshable ? "The Acquired token has expired" : "No Acquired token";
  if (status.expiresAt === null) return "Acquired token held for this Session";
  return `Acquired token held until ${timeOrDate(status.expiresAt, now)}`;
}

/** How long from `now` until `expiresAt`, roughly, for a sentence: "45 s", "5 min", "1 h", "3 days". */
function roughlyUntil(expiresAt: string, now: Date): string {
  const seconds = Math.max(0, Math.round((new Date(expiresAt).getTime() - now.getTime()) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

/**
 * The Environments window's line when Test got a token (`token`, read at `now`): that it
 * works, when the access token expires, and whether an ID token came too. `edited`: it
 * was tested with edits not saved yet, which requests use once they are.
 */
export function testWorkedText(token: { expiresAt: string | null; idToken: boolean }, edited: boolean, now: Date = new Date()): string {
  const expiry = token.expiresAt === null ? "no expiry given" : `expires in ${roughlyUntil(token.expiresAt, now)}`;
  const worked = `Works · ${token.idToken ? "access and ID token" : "access token"} · ${expiry}`;
  return edited ? `${worked} · save to use it` : worked;
}

/**
 * The Session panel's line for one Acquired token (`token`, read at `now`): how long it
 * still lasts, or that it has expired (as the core says: it stops using one shortly
 * before its expiry), and whether a refresh token is held with it.
 */
export function heldTokenText(token: HeldToken, now: Date = new Date()): string {
  const lasts = !token.usable ? "Expired" : token.expiresAt === null ? "Held for this Session" : `Expires in ${roughlyUntil(token.expiresAt, now)}`;
  return token.refreshable ? `${lasts} · refreshable` : lasts;
}

/** What the Session panel's mark on a token no send uses says, and its tooltip. */
export const NOT_USED_BY_SENDS = "not used by sends";
export const NOT_USED_BY_SENDS_WHY = "Acquired with values the saved configuration doesn't have now. A send acquires another token.";

/**
 * How many milliseconds after `now` (epoch ms) the Session panel's Acquired tokens are
 * worth reading again: just after the first of `tokens` stops being used
 * (`nextStatusCheck`). Null when none will change by itself.
 */
export function nextHeldTokenCheck(tokens: readonly HeldToken[], now: number): number | null {
  const waits = tokens.map((t) => nextStatusCheck({ held: t.usable, expiresAt: t.expiresAt }, now)).filter((wait) => wait !== null);
  return waits.length ? Math.min(...waits) : null;
}

/** What the standard error codes of a token endpoint mean (RFC 6749, 5.2), for a refusal that gives no description. */
const PROVIDER_ERRORS: Record<string, string> = {
  invalid_request: "The token request was malformed",
  invalid_client: "The client was not recognised",
  invalid_grant: "The grant or code was refused",
  unauthorized_client: "The client may not use this grant",
  unsupported_grant_type: "The grant type is not supported",
  invalid_scope: "The scope was refused",
};

/**
 * An identity provider's refusal of a token request, readable: its description and code
 * ("Unknown client (invalid_client)"), read from a JSON or form-encoded body (RFC 6749,
 * 5.2). Null for a body that isn't such an error: it is then shown as it is.
 */
export function providerError(body: string): string | null {
  let error: unknown;
  let description: unknown;
  const text = body.trim();
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      ({ error, error_description: description } = parsed);
    } catch {
      return null;
    }
  } else if (/^[\w.~%+-]+=/.test(text)) {
    const params = new URLSearchParams(text);
    [error, description] = [params.get("error"), params.get("error_description")];
  }
  if (typeof error !== "string" || !error.trim()) return null;
  const code = error.trim();
  const said = typeof description === "string" && description.trim() ? description.trim() : PROVIDER_ERRORS[code];
  return said ? `${said} (${code})` : code;
}

/**
 * Why getting a token failed, read out: an identity provider's refusal by its error code
 * (`providerError`), anything else as the core says it. `short`: for one line (the
 * Environments window's header); else the sentence the request's pane has room for.
 */
export function tokenFailureText(error: SendError, short: boolean): string {
  const details = error.kind === "auth" ? error.details : null;
  if (details?.reason !== "provider") return error.message;
  const said = providerError(details.body);
  if (short) return `Refused (${details.status})${said ? `: ${said}` : ""}`;
  return `The identity provider refused the token request (${details.status})${said ? `: ${said}` : "."}`;
}

/**
 * Why a reference to Auth configuration `name` has nothing to acquire a token with:
 * no environment is selected, or `envName` has no such configuration among `names`
 * (those in scope for the request, `authConfigurationNames`). Null when it has one.
 */
export function configurationProblem(name: string, envName: string | null, names: readonly string[]): string | null {
  if (envName === null) return "No environment is selected. Auth configurations belong to one.";
  return names.includes(name) ? null : `Environment "${envName}" has no Auth configuration \`${name}\`.`;
}

/**
 * What the hover card of a `{{$auth.…}}` reference to configuration `name` says it
 * reads (`varCard`): why it has no configuration (`configurationProblem`), else the
 * Acquired token masked when `status` says one is held, and what sending does about it
 * when not (acquires one, refreshes it, or nothing). Never the token itself, which
 * doesn't reach the page.
 */
export function authTokenCard(name: string, envName: string | null, names: readonly string[], status: TokenStatus | null, now: Date = new Date()): { text: string; bad: boolean } {
  const problem = configurationProblem(name, envName, names);
  if (problem) return { text: problem, bad: true };
  if (!status?.held) {
    const none = status?.refreshable ? `The Acquired token of \`${name}\` has expired` : `No Acquired token for \`${name}\``;
    if (status && !status.acquiredBySend) return { text: `${none}: a send doesn't acquire one ${NOT_BY_SEND}. Use Get token on the Authorization tab`, bad: false };
    return { text: status?.refreshable ? `${none}: sending the request refreshes it` : `${none} yet: sending the request acquires one`, bad: false };
  }
  const until = status.expiresAt === null ? "for this Session" : `until ${timeOrDate(status.expiresAt, now)}`;
  return { text: `${MASK} Acquired token of \`${name}\`, held ${until}`, bad: false };
}

/**
 * How many milliseconds after `now` (epoch ms) a status is worth reading again: just
 * after its token stops being used, so the editor never shows one as held that the next
 * send would replace. At least a second; null for a status that won't change by itself.
 */
export function nextStatusCheck(status: Pick<TokenStatus, "held" | "expiresAt"> | null, now: number): number | null {
  if (!status?.held || status.expiresAt === null) return null;
  return Math.max(1000, new Date(status.expiresAt).getTime() - EXPIRY_MARGIN_MS - now + 500);
}

/** A token request as text: its request line, headers and body, masked as the core kept it. */
export function tokenRequestText(request: SentRequest): string {
  const head = [`${request.method} ${request.url}`, ...request.headers.map(([name, value]) => `${name}: ${value}`)].join("\n");
  return request.bodyPreview ? `${head}\n\n${request.bodyPreview}` : head;
}

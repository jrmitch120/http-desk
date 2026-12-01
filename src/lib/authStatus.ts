// What the Auth editor says about the Auth configuration a Bearer token refers to
// (`AuthConfigurationStatus.svelte`, #270): the wording of its Acquired token's status,
// why a reference has no configuration to act on, when to look at the status again, and
// the last token request as text. Pure: the component reads the status from the shell
// (`authTokens.svelte.ts`).

import type { SentRequest, TokenStatus } from "./types";
import { MASK } from "./vars";

/**
 * How long before its expiry the core stops using an Acquired token (`EXPIRY_MARGIN` in
 * crates/httpdesk-core/src/auth/tokens.rs): from then on its status says none is held.
 */
const EXPIRY_MARGIN_MS = 30_000;

/** What a send does about a token it doesn't acquire: the configuration has `"Acquire Automatically": false`, so only the Acquire actions get one. */
const NOT_BY_SEND = '("Acquire Automatically": false)';

/**
 * The status line for `status`, read at `now`: whether a token is held and when it
 * expires; if not, whether it expired with its refresh token still held, and what the
 * next send does about it (nothing, for a configuration that doesn't acquire automatically).
 */
export function tokenStatusText(status: TokenStatus, now: Date = new Date()): string {
  if (!status.held) {
    if (!status.acquiredBySend) {
      return status.refreshable
        ? `The Acquired token has expired. A send doesn't refresh it ${NOT_BY_SEND}: use Acquire or refresh.`
        : `No Acquired token. A send doesn't acquire one ${NOT_BY_SEND}: use Acquire or refresh.`;
    }
    return status.refreshable ? "The Acquired token has expired. Sending the request refreshes it, without a new sign-in." : "No Acquired token. Sending the request acquires one.";
  }
  if (status.expiresAt === null) return "Acquired token held for this Session. The identity provider gave it no expiry.";
  const at = new Date(status.expiresAt);
  // Like History's times: the time alone today, with its date on another day.
  return `Acquired token held. It expires at ${at.toDateString() === now.toDateString() ? at.toLocaleTimeString() : at.toLocaleString()}.`;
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
    if (status && !status.acquiredBySend) return { text: `${none}: a send doesn't acquire one ${NOT_BY_SEND}. Use Acquire or refresh on the Authorization tab`, bad: false };
    return { text: status?.refreshable ? `${none}: sending the request refreshes it` : `${none} yet: sending the request acquires one`, bad: false };
  }
  const at = status.expiresAt === null ? null : new Date(status.expiresAt);
  const until = at === null ? "for this Session" : `until ${at.toDateString() === now.toDateString() ? at.toLocaleTimeString() : at.toLocaleString()}`;
  return { text: `${MASK} Acquired token of \`${name}\`, held ${until}`, bad: false };
}

/**
 * How many milliseconds after `now` (epoch ms) a status is worth reading again: just
 * after its token stops being used, so the editor never shows one as held that the next
 * send would replace. At least a second; null for a status that won't change by itself.
 */
export function nextStatusCheck(status: TokenStatus | null, now: number): number | null {
  if (!status?.held || status.expiresAt === null) return null;
  return Math.max(1000, new Date(status.expiresAt).getTime() - EXPIRY_MARGIN_MS - now + 500);
}

/** A token request as text: its request line, headers and body, masked as the core kept it. */
export function tokenRequestText(request: SentRequest): string {
  const head = [`${request.method} ${request.url}`, ...request.headers.map(([name, value]) => `${name}: ${value}`)].join("\n");
  return request.bodyPreview ? `${head}\n\n${request.bodyPreview}` : head;
}

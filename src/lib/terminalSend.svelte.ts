// `httpdesk send`: a Terminal send (ADR-0016). The window sends the request a
// Terminal's program named as if the user had pressed Send: it opens in a tab (the
// Preview tab when it wasn't open, and it stays one), goes through the one send flow
// (`app.sendTab`) with the selected environment and the Session, and shows in the
// tab like any send. What the program gets back is `SendResult`: the request as
// sent, masked by the shell as History masks it, and the response as received.
// `httpdesk response` reads the latest response the window holds for a request in
// the same shape, without sending or touching a tab.
import { api } from "./api";
import { describeSendError } from "./sendError";
import { app, type SendOutcome } from "./store.svelte";
import { isRequestTab } from "./tabView";
import { addressedRequest } from "./terminalAddress.svelte";
import type { TerminalOrigin } from "./terminalCommands.svelte";
import { Refusal, type TerminalErrorCode } from "./terminalRefusal";
import type { HttpResponse, SendError, SentRequest, TestResult } from "./types";

/** How much of a response body a result carries unless the whole of it is asked for (`--full`), in bytes. */
export const BODY_PREVIEW_BYTES = 4096;

/** What a send that got a response answers a Terminal's program with (`httpdesk send --json` prints it). */
export interface SendResult {
  /**
   * The request as it went out (after redirects, the last one), with credential
   * headers, Secret values and prompt answers masked as History masks them. Null when
   * the shell no longer holds it.
   */
  request: { method: string; url: string; headers: [string, string][]; body: string | null } | null;
  /** The response as received. */
  response: { status: number; statusText: string; headers: [string, string][]; body: ResultBody };
  /** The scripts' test results, and a response handler's own failure. */
  tests: TestResult[];
  /** What the scripts logged. */
  logs: string[];
  /** What the send warns about (scripts skipped, an environment the folder doesn't define). */
  warnings: string[];
  /** Why the send counts as failed though a response came (a failed test, a script error); null when it doesn't. */
  failed: string | null;
}

/**
 * A response body in a result: its start as text (`BODY_PREVIEW_BYTES` of it, cut
 * between characters) or all of it, the body's size in bytes, and how many bytes
 * `text` leaves out. A body that isn't text has no `text` and is all left out.
 */
export interface ResultBody {
  text: string | null;
  size: number;
  more: number;
}

/** The body of `response` for a result: all of it with `full`, else its start. */
async function resultBody(response: HttpResponse, full: boolean): Promise<ResultBody> {
  if (response.bodySize === 0) return { text: "", size: 0, more: 0 };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await api.responseBody(response.id, "raw"));
  } catch {
    // Not text (an image, a download), which the shell hands out only as bytes.
    return { text: null, size: response.bodySize, more: response.bodySize };
  }
  let end = full ? bytes.length : Math.min(bytes.length, BODY_PREVIEW_BYTES);
  // Not through the middle of a character (UTF-8 continuation bytes are 10xxxxxx).
  while (end < bytes.length && end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), size: bytes.length, more: bytes.length - end };
}

/** Why a send whose response has `tests` failed, or null if none of them did. */
function failedTests(tests: TestResult[]): string | null {
  const failed = tests.filter((t) => !t.passed);
  if (!failed.length) return null;
  const broke = failed.find((t) => t.scriptError);
  if (broke) return `The response handler failed: ${broke.message ?? broke.name}`;
  return failed.length === 1 && tests.length === 1 ? "Its test failed." : `${failed.length} of ${tests.length} tests failed.`;
}

/**
 * The result for `response`: what `send` answers, and what a command that reads a
 * response the window holds can answer in the same shape. `request` is the request as
 * sent already masked (`api.maskedSentRequest`), never `response.request`, which isn't.
 */
export async function sendResult(response: HttpResponse, request: SentRequest | null, full: boolean): Promise<SendResult> {
  return {
    request: request && { method: request.method, url: request.url, headers: request.headers, body: request.bodyPreview },
    response: { status: response.status, statusText: response.statusText, headers: response.headers, body: await resultBody(response, full) },
    tests: response.tests ?? [],
    logs: response.logs ?? [],
    warnings: response.warnings ?? [],
    failed: failedTests(response.tests ?? []),
  };
}

/**
 * The code a send the shell refused or that got no response is reported with. Every
 * kind is a failed send for now; the kinds that mean nothing went out are to be told
 * apart as blocked.
 */
function failureCode(_error: SendError): TerminalErrorCode {
  return "send-failed";
}

/** A failed send's reason on one line: what the tab's error panel says. */
function failureMessage(error: SendError): string {
  const { heading, hint } = describeSendError(error);
  return [`${heading}:`, error.message, hint].filter(Boolean).join(" ");
}

const DECLINED: Record<Extract<SendOutcome, { kind: "declined" }>["asked"], string> = {
  prompts: "The user cancelled the form asking for the request's Prompt variables, so nothing was sent.",
  production: "The user chose not to send this request to a production environment, so nothing was sent.",
  trust: "The user cancelled the question about running this workspace's scripts, so nothing was sent.",
};

/**
 * `httpdesk send`: sends the request `args` name (`file`, `request`) for the program
 * in Terminal `from`, and answers with its `SendResult` (the whole body with
 * `args.full`) once the response is in. Refuses with the reason when no response came.
 * While it waits on the user its dialog says which Terminal asked; `stopped` aborting
 * (the program went away) closes that dialog and cancels the send.
 */
export async function send(args: Record<string, unknown>, from: TerminalOrigin, stopped?: AbortSignal): Promise<SendResult> {
  const { path, key, name } = await addressedRequest(args);
  // Shown to the user: the tab it is open in, else the Preview tab.
  await app.openRequest(path, { key }, { preview: true });
  const tab = app.activeTab;
  if (!isRequestTab(tab) || tab.path !== path || tab.key !== key) throw new Refusal("blocked", `HttpDesk couldn't open ${name} in a tab.`);

  const outcome = await app.sendTab(tab.id, { id: from.id }, stopped);
  // The shell keeps the request as sent, masked, until it is taken: taken however the send ended.
  const sent = "runId" in outcome && outcome.runId ? await api.maskedSentRequest(outcome.runId).catch(() => null) : null;
  switch (outcome.kind) {
    case "sent":
      // Kept with the response, for `httpdesk response` to echo too.
      if (sent) app.keepSentRequest(outcome.runId, sent);
      return sendResult(outcome.response, sent, args.full === true);
    case "failed":
      throw new Refusal(failureCode(outcome.error), failureMessage(outcome.error));
    case "cancelled":
      throw new Refusal("cancelled", "The send was cancelled in HttpDesk.");
    case "declined":
      throw new Refusal("declined", DECLINED[outcome.asked]);
    case "alreadySending":
      throw new Refusal("already-sending", `${name} is already being sent. Wait for that send to finish.`);
    case "invalidSource":
      throw new Refusal("unsaved-edits", `The source of ${name} in its tab doesn't parse, so it can't be sent.`);
    case "gone":
      throw new Refusal("cancelled", `The tab of ${name} was closed before its response arrived.`);
  }
}

/**
 * `httpdesk response`: the latest response the window holds for the request `args`
 * name (`file`, `request`), the one its tab shows, as `send` answered with it (the
 * whole body with `args.full`). Sends nothing and opens or changes no tab. A request
 * with no response from this run of the window (no tab, never sent there, its tab
 * showing one from History) is refused as not sent yet, and one whose last send got
 * no response with why, as `send` refused it.
 */
export async function response(args: Record<string, unknown>): Promise<SendResult> {
  const { path, key, name } = await addressedRequest(args);
  const tab = app.tabs.find((t) => isRequestTab(t) && t.path === path && t.key === key);
  const run = tab && app.runs[tab.id];
  const notSent = (why = "") => new Refusal("not-sent-yet", `${name} hasn't been sent since HttpDesk opened this workspace${why}: \`httpdesk send\` sends it.`);
  if (!run) throw notSent();
  if (run.loading) throw new Refusal("not-sent-yet", `${name} is being sent now, and its response isn't in yet. Ask again once it is.`);
  if (run.error) throw new Refusal(failureCode(run.error), failureMessage(run.error));
  if (!run.response) throw notSent();
  if (run.fromHistory) throw notSent(" (its tab shows an earlier response from History)");
  return sendResult(run.response, run.sentRequest ?? null, args.full === true);
}

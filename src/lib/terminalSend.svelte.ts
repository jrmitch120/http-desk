// `httpdesk send`: a Terminal send (ADR-0016). The window sends the request a
// Terminal's program named as if the user had pressed Send: it opens in a tab (the
// Preview tab when it wasn't open, and it stays one), goes through the one send flow
// (`app.sendTab`) with the selected environment and the Session, and shows in the
// tab like any send. What the program gets back is `SendResult`: the request as
// sent, masked by the shell as History masks it, and the response as received; or,
// when no response came, why, masked the same way (the window shows it as it is).
// `httpdesk response` reads the latest response the window holds for a request in
// the same shape, without sending or touching a tab.
import { api } from "./api";
import { describeSendError } from "./sendError";
import { app, type SendOutcome } from "./store.svelte";
import { isRequestTab } from "./tabView";
import { addressedRequest } from "./terminalAddress.svelte";
import { sourceView } from "./textViews.svelte";
import type { SendDialog } from "./dialog";
import type { CommandRun, Pending } from "./terminalCommands.svelte";
import { Refusal, StillPending, type TerminalErrorCode } from "./terminalRefusal";
import type { HttpResponse, SendError, SentRequest, TestResult } from "./types";

/** How much of a response body a result carries unless the whole of it is asked for (`--full`), in bytes. */
export const BODY_PREVIEW_BYTES = 4096;

/** What a send that got a response answers a Terminal's program with (`httpdesk send --json` prints it). */
export interface SendResult {
  /**
   * The request as it went out (after redirects, the last one), with credential
   * headers, Secret values and prompt answers masked as History masks them, whoever
   * sent it. Null when the shell no longer holds it.
   */
  request: ResultRequest | null;
  /** When it was sent (ISO 8601, UTC; `SendOutcome`). The request was read before: a Run reads all of its own as it starts. */
  sentAt: string;
  /** The environment it was sent with; null for none. */
  environment: string | null;
  /** How long the response took, redirects included, in milliseconds. */
  timeMs: number;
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
 * The request as sent in a result. `body` is its echo (`SentRequest.bodyEcho`), never
 * its bytes: text as sent, but a file or body that isn't text as one line naming it and
 * its size. Unless the whole of it is asked for (`--full`) it is cut like the response
 * body (`BODY_PREVIEW_BYTES`, between characters); `bodyMore` is how many bytes of the
 * echo that leaves out, `bodySize` how many bytes of body were sent. Null without a body.
 */
export interface ResultRequest {
  method: string;
  url: string;
  headers: [string, string][];
  body: string | null;
  bodySize: number;
  bodyMore: number;
}

/** UTF-8 `bytes` as text: all of them with `full`, else their first `BODY_PREVIEW_BYTES` (cut between characters); and how many bytes that leaves out. */
function cutBytes(bytes: Uint8Array, full: boolean): { text: string; more: number } {
  let end = full ? bytes.length : Math.min(bytes.length, BODY_PREVIEW_BYTES);
  // Not through the middle of a character (UTF-8 continuation bytes are 10xxxxxx).
  while (end < bytes.length && end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), more: bytes.length - end };
}

/** `text` cut as `cutBytes` cuts its UTF-8. */
function cutText(text: string, full: boolean): { text: string; more: number } {
  return cutBytes(new TextEncoder().encode(text), full);
}

/** The request as sent, `request` (masked by the shell), for a result: its body's echo all with `full`, else its start. */
function resultRequest(request: SentRequest, full: boolean): ResultRequest {
  const echo = request.bodyEcho ?? null;
  const body = echo === null ? null : cutText(echo, full);
  return {
    method: request.method,
    url: request.url,
    headers: request.headers,
    body: body && body.text,
    bodySize: request.bodySize,
    bodyMore: body?.more ?? 0,
  };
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
  return { ...cutBytes(bytes, full), size: bytes.length };
}

/** Why a send whose response has `tests` failed, or null if none of them did. */
export function failedTests(tests: TestResult[]): string | null {
  const failed = tests.filter((t) => !t.passed);
  if (!failed.length) return null;
  const broke = failed.find((t) => t.scriptError);
  if (broke) return `The response handler failed: ${broke.message ?? broke.name}`;
  return failed.length === 1 && tests.length === 1 ? "Its test failed." : `${failed.length} of ${tests.length} tests failed.`;
}

/**
 * The result for a send that ended as `sent`: what `send` answers, and what a command
 * that reads a response the window holds can answer in the same shape. `request` is the
 * request as sent already masked (`api.maskedSentRequest`), never `response.request`,
 * which isn't.
 */
export async function sendResult(sent: Extract<SendOutcome, { kind: "sent" }>, request: SentRequest | null, full: boolean): Promise<SendResult> {
  const { response, environment, sentAt } = sent;
  return {
    request: request && resultRequest(request, full),
    sentAt,
    environment,
    timeMs: Math.round(response.timeMs),
    response: { status: response.status, statusText: response.statusText, headers: response.headers, body: await resultBody(response, full) },
    tests: response.tests ?? [],
    logs: response.logs ?? [],
    warnings: response.warnings ?? [],
    failed: failedTests(response.tests ?? []),
  };
}

/**
 * The kinds of failed send that mean the app blocked it and nothing went out: it
 * couldn't work out what to send, or a step before the request failed (a token, a
 * pre-request script). The others went out and got no response.
 */
const BLOCKED: ReadonlySet<SendError["kind"]> = new Set([
  "unsentRequest",
  "unmatchedPath",
  "file",
  "preRequestScript",
  "newServer",
  "untrustedWorkspace",
  "unresolvedVariable",
  "circularVariable",
  "invalidUrl",
  "auth",
]);

/** The code a send that got no response is reported with: blocked before anything went out, or failed on its way. */
function failureCode(error: SendError): TerminalErrorCode {
  return BLOCKED.has(error.kind) ? "blocked" : "send-failed";
}

/**
 * A failed send's reason on one line: what the tab's error panel says, from `masked`,
 * the error masked as History masks it (`api.maskedSendError`), never `error`, which
 * can quote a Secret or prompt answer in the URL. Without it, only `error`'s heading.
 */
export function failureMessage(error: SendError, masked: SendError | null | undefined): string {
  if (!masked) return `${describeSendError(error).heading}. HttpDesk shows why in the window.`;
  const { heading, hint } = describeSendError(masked);
  // (The hint of an unsent request offers the panel's button, and its message already names the request to send first.)
  return [`${heading}:`, masked.message, masked.kind === "unsentRequest" ? null : hint].filter(Boolean).join(" ");
}

/**
 * Refuses a send (or a run: `command`) that asserts environment `asked` (`httpdesk send
 * --env`) unless it is the selected one. A Terminal never changes the selection: the user does.
 */
export function assertEnvironment(asked: unknown, command: "send" | "run" = "send"): void {
  if (asked === undefined || asked === null) return;
  if (typeof asked !== "string" || !asked) throw new Refusal("bad-arguments", `${command}: \`env\` is the name of an environment.`);
  if (asked === app.envName) return;
  const selected = app.envName ? `The environment selected in HttpDesk is "${app.envName}"` : "No environment is selected in HttpDesk";
  throw new Refusal(
    "wrong-environment",
    `${selected}, not "${asked}", so nothing was sent. Ask the user to select "${asked}" there: a Terminal can't change the selected environment.`,
  );
}

/** The refusal of a send whose request's text in its tab doesn't parse: the app blocks it, as it does the user's own. */
function unparsed(name: string): Refusal {
  return new Refusal("blocked", `The text of ${name} in its tab doesn't parse, so nothing was sent. Ask the user to fix or discard it, then send again.`);
}

const DECLINED: Record<Extract<SendOutcome, { kind: "declined" }>["asked"], string> = {
  prompts: "The user cancelled the form asking for the request's Prompt variables, so nothing was sent.",
  production: "The user chose not to send this request to a protected environment, so nothing was sent.",
  trust: "The user cancelled the question about running this workspace's scripts, so nothing was sent.",
  server: "The user chose not to send the Session's values for this request to a server they haven't been sent to, so nothing was sent.",
};

/** How a Pending send (or run) names the dialog it waits on, in a sentence. */
export const DIALOG_SAID: Record<SendDialog, string> = {
  trust: "trust question",
  "production-confirmation": "protected-environment confirmation",
  "prompt-form": "Prompt form",
  "new-server-confirmation": "new-server confirmation",
};

/**
 * What the Terminal send of `name` in tab `tabId` (if it has one) waits on now, for
 * the program that stops waiting for it (a Pending send): the user, in one of its
 * dialogs, else the server: going out to it, or about to.
 */
function pendingSend(tabId: string | undefined, name: string): Pending {
  const dialog = tabId && app.sendWaitsOn(tabId);
  if (dialog) {
    return {
      reason: "waiting-for-user",
      dialog,
      message: `HttpDesk is waiting for the user to answer the ${DIALOG_SAID[dialog]} for ${name}. The send carries on in the window, where the user can finish or cancel it.`,
    };
  }
  const message = tabId && app.runs[tabId]?.loading ? `${name} was sent and the server hasn't replied yet.` : `${name} is about to go out to the server.`;
  return { reason: "waiting-for-server", message: `${message} The send carries on in the window, where the user can cancel it.` };
}

/**
 * `httpdesk send`: sends the request `args` name (`file`, `request`) for the program
 * in Terminal `from`, and answers with its `SendResult` (the whole body with
 * `args.full`) once the response is in. Refuses with the reason when no response came,
 * and before anything is opened or sent when `args.env` isn't the selected environment,
 * the request's text in its tab doesn't parse (`blocked`), or the request has unsaved edits (neither its text in the window nor the file's is
 * what both sides expect to go out).
 * While it waits on the user its dialog says which Terminal asked; `stopped` aborting
 * (the program went away) closes that dialog and cancels the send. A program that
 * stops waiting without going away (`--wait`) is told what the send waits on
 * (`waited.pending`), and the send carries on here to its end, a Pending send: shown
 * and recorded as any Terminal send, with no one to answer.
 */
export async function send(args: Record<string, unknown>, { from, stopped, waited }: CommandRun): Promise<SendResult> {
  const { path, key, name } = await addressedRequest(args);
  assertEnvironment(args.env);
  // Text typed a moment ago counts.
  if (app.texts.waiting(path)) await app.texts.readNow(path);
  // (Text that doesn't parse leaves the request as it last read, which isn't what the user sees.)
  if (app.texts.isInvalid(path, sourceView(key))) throw unparsed(name);
  if (app.isRequestDirty(path, key)) {
    throw new Refusal("unsaved-edits", `${name} has unsaved edits in HttpDesk, so nothing was sent. Ask the user to save or discard them, then send again.`);
  }
  // Shown to the user: the tab it is open in, else the Preview tab, behind a Filled panel
  // (the Terminal the user types in may be the one filled).
  await app.openRequest(path, { key }, { preview: true, behindPanel: true });
  const tab = app.activeTab;
  if (!isRequestTab(tab) || tab.path !== path || tab.key !== key) throw new Refusal("blocked", `HttpDesk couldn't open ${name} in a tab.`);

  waited.pending = () => pendingSend(tab.id, name);
  // History marks the send with the Terminal as its tab shows it now: its Terminal name, else its number.
  const outcome = await app.sendTab(tab.id, app.terminals.origin(from.id), stopped);
  if (outcome.kind !== "sent") throw endedRefusal(outcome, name, args.full === true);
  // The request as sent, masked, which `sendTab` kept with the response.
  const run = app.runs[tab.id];
  return sendResult(outcome, run?.runId === outcome.runId ? (run.sentRequest ?? null) : null, args.full === true);
}

/** What a send that went out and got no response answers with its error, in `SendResult`'s shape: what went out. */
export type SentWithoutResponse = Pick<SendResult, "sentAt" | "environment"> & { request: ResultRequest };

/** Why a send of `name` that ended as `outcome` got no response, as `send` and `response` refuse it; with what went out (its whole body with `full`), if anything did. */
function endedRefusal(outcome: Exclude<SendOutcome, { kind: "sent" }>, name: string, full: boolean): Refusal {
  switch (outcome.kind) {
    case "failed": {
      const { sentRequest: request, sentAt, environment } = outcome;
      const sent: SentWithoutResponse | undefined = request ? { request: resultRequest(request, full), sentAt, environment } : undefined;
      return new Refusal(failureCode(outcome.error), failureMessage(outcome.error, outcome.maskedError), sent);
    }
    case "cancelled":
      return new Refusal("cancelled", "The send was cancelled in HttpDesk.");
    case "declined":
      return new Refusal("declined", DECLINED[outcome.asked]);
    case "alreadySending":
      return new Refusal("already-sending", `${name} is already being sent. Wait for that send to finish.`);
    case "invalidSource":
      return unparsed(name);
    case "gone":
      return new Refusal("cancelled", `The tab of ${name} was closed before its response arrived.`);
  }
}

/** The tab of the request with key `key` in file `path`, if one is open. */
function requestTab(path: string, key: string) {
  return app.tabs.find((t) => isRequestTab(t) && t.path === path && t.key === key);
}

/** What the latest send of `name` (key `key` in file `path`), still under way, waits on, as a Pending send says it. */
function stillSending(path: string, key: string, name: string): Pending {
  if (app.runnerStore.isSending(path, key)) {
    return { reason: "waiting-for-server", message: `A Run is sending ${name} and the server hasn't replied yet. The Run carries on in the window, where the user can stop it.` };
  }
  return pendingSend(requestTab(path, key)?.id, name);
}

/** Resolves once `ended` does; refuses as cancelled once `stopped` aborts (the program waiting went away). */
function endOrStop(ended: Promise<void>, stopped?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Refusal("cancelled", "The program waiting for the response went away."));
    if (stopped?.aborted) return stop();
    stopped?.addEventListener("abort", stop, { once: true });
    void ended.then(() => {
      stopped?.removeEventListener("abort", stop);
      resolve();
    });
  });
}

/**
 * `httpdesk response`: how the latest send of the request `args` name (`file`,
 * `request`) went, whoever made it, never an earlier one's response. With a response
 * the window still holds (its tab shows it, or the Run in the Runner panel got it), that
 * response as `send` answered with it (the whole body with `args.full`); without one,
 * refused as `send` refused it (declined, cancelled, failed, blocked). Sends nothing and
 * opens or changes no tab. A request not sent in this Session, or whose response the
 * window no longer holds (its tab closed or showing one from History, or its Run
 * replaced by the next), is refused as not sent yet. A request a Run never reached
 * keeps its earlier latest send.
 *
 * A latest send still under way (a Pending send, or any send going out) is answered at
 * once with what it waits on (`StillPending`), unless `args.wait` is given: then
 * this waits for it to end and reports it. When the program stops waiting first, it is
 * told what the send waits on (`waited.pending`); the send is never this one's to
 * cancel: `stopped` aborting stops only the waiting.
 */
export async function response(args: Record<string, unknown>, { stopped, waited }: Pick<CommandRun, "stopped" | "waited">): Promise<SendResult> {
  const { path, key, name } = await addressedRequest(args);
  let latest = app.session.latestSend(path, key);
  if (latest?.kind === "sending" && args.wait === undefined) throw new StillPending(stillSending(path, key, name));
  waited.pending = () => (app.session.latestSend(path, key)?.kind === "sending" ? stillSending(path, key, name) : null);
  // Till the latest send has ended: another can start as one ends.
  while (latest?.kind === "sending") {
    await endOrStop(latest.ended, stopped);
    latest = app.session.latestSend(path, key);
  }
  const tab = requestTab(path, key);
  const run = tab && app.runs[tab.id];
  const notSent = () =>
    new Refusal(
      "not-sent-yet",
      `${name} hasn't been sent since HttpDesk opened this workspace${run?.fromHistory ? " (its tab shows an earlier response from History)" : ""}: \`httpdesk send\` sends it.`,
    );
  if (!latest) throw notSent();
  if (latest.kind !== "sent") throw endedRefusal(latest, name, args.full === true);
  // Sent from its tab, which still shows that response, or by the Run the Runner panel still shows.
  if (run?.runId === latest.runId && run.response && !run.fromHistory) return sendResult(latest, run.sentRequest ?? null, args.full === true);
  const fromRun = app.runnerStore.heldResponse(latest.runId, path, key);
  if (!fromRun) throw notSent();
  return sendResult(latest, fromRun.sentRequest ?? null, args.full === true);
}

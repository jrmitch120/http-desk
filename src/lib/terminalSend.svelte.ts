// `httpdesk send`: a Terminal send (ADR-0016). The window sends the request a
// Terminal's program named as if the user had pressed Send: it opens in a tab (the
// Preview tab when it wasn't open, and it stays one), goes through the one send flow
// (`app.sendTab`) with the selected environment and the Session, and shows in the
// tab like any send. What the program gets back is `SendResult`: the request as
// sent, masked by the shell as History masks it, and the response as received.
//
// How a command names a request (`<file>#<request>`) is read here too
// (`addressedRequest`), for the commands that take one.
import { api } from "./api";
import { displayName, getDirective } from "./http";
import { describeSendError } from "./sendError";
import { app, type SendOutcome } from "./store.svelte";
import { isRequestTab } from "./tabView";
import { Refusal, type TerminalErrorCode, type TerminalOrigin } from "./terminalCommands.svelte";
import { isRequestFile } from "./tree";
import type { HttpResponse, Request, SendError, SentRequest, TestResult } from "./types";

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

/** A request a command named, found: its file's path and its key in the file's document. */
export interface AddressedRequest {
  path: string;
  key: string;
  request: Request;
}

/** Whether `path` is in the workspace at `root` (both absolute, as the shell gives them). */
function inWorkspace(root: string, path: string): boolean {
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * The request a command's `args` name: `file`, an absolute path in the workspace, and
 * `request`, its `###` name (as the window shows it, `displayName`) or its `# @name`.
 * Refuses a file outside the workspace or that isn't a readable Request file, a name
 * no request of it has, and a name more than one has, listing them.
 */
export async function addressedRequest(args: Record<string, unknown>): Promise<AddressedRequest> {
  const { file, request: name } = args;
  if (typeof file !== "string" || typeof name !== "string" || !file || !name.trim()) {
    throw new Refusal("bad-arguments", "Name a request by its file and its name: <file>#<request>.");
  }
  const root = app.root ?? "";
  if (!inWorkspace(root, file)) throw new Refusal("outside-workspace", `${file} isn't in the workspace HttpDesk has open (${root}).`);
  const shown = file.slice(root.length + 1);
  if (!isRequestFile(file)) throw new Refusal("not-found", `${shown} isn't a Request file (.http or .rest).`);
  const doc = await app.loadDoc(file);
  if (!doc) throw new Refusal("not-found", `HttpDesk couldn't read ${shown}.`);
  const wanted = name.trim();
  const matches = doc.file.requests.filter((r) => displayName(r) === wanted || getDirective(r, "name")?.trim() === wanted);
  if (!matches.length) {
    const names = doc.file.requests.map((r) => displayName(r));
    const has = names.length ? `It has: ${names.join(", ")}.` : "It has no requests.";
    throw new Refusal("not-found", `${shown} has no request named ${wanted}. ${has}`);
  }
  if (matches.length > 1) {
    const listed = matches.map((r) => `${displayName(r)} (${r.method} ${r.url})`).join(", ");
    throw new Refusal("ambiguous", `${shown} has ${matches.length} requests named ${wanted}: ${listed}. Give one a name of its own.`);
  }
  return { path: file, key: matches[0]._key!, request: matches[0] };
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
 */
export async function send(args: Record<string, unknown>, from: TerminalOrigin): Promise<SendResult> {
  const { path, key, request } = await addressedRequest(args);
  // Shown to the user: the tab it is open in, else the Preview tab.
  await app.openRequest(path, { key }, { preview: true });
  const tab = app.activeTab;
  if (!isRequestTab(tab) || tab.path !== path || tab.key !== key) throw new Refusal("blocked", `HttpDesk couldn't open ${displayName(request)} in a tab.`);

  const outcome = await app.sendTab(tab.id, { id: from.id });
  // The shell keeps the request as sent, masked, until it is taken: taken however the send ended.
  const sent = "runId" in outcome && outcome.runId ? await api.maskedSentRequest(outcome.runId).catch(() => null) : null;
  switch (outcome.kind) {
    case "sent":
      return sendResult(outcome.response, sent, args.full === true);
    case "failed":
      throw new Refusal(failureCode(outcome.error), failureMessage(outcome.error));
    case "cancelled":
      throw new Refusal("cancelled", "The send was cancelled in HttpDesk.");
    case "declined":
      throw new Refusal("declined", DECLINED[outcome.asked]);
    case "alreadySending":
      throw new Refusal("already-sending", `${displayName(request)} is already being sent. Wait for that send to finish.`);
    case "invalidSource":
      throw new Refusal("unsaved-edits", `The source of ${displayName(request)} in its tab doesn't parse, so it can't be sent.`);
    case "gone":
      throw new Refusal("cancelled", `The tab of ${displayName(request)} was closed before its response arrived.`);
  }
}

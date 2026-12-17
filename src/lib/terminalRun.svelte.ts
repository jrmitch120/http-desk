// `httpdesk run`: a Terminal run (ADR-0016, GLOSSARY). The window runs the requests a
// Terminal's program named as one Run, through the Runner (`RunnerStore.runForTerminal`)
// a Run the user starts goes through: its questions (each naming the Terminal), its
// Runner options, its panel and Stop. It never touches the tabs. The program gets
// one row per request (`RunRow`); bodies are `httpdesk response`'s to give.
//
// Each target is a Request file, a folder or a request (`{ path }` or `{ file,
// request }`, as crates/httpdesk-cli/src/run.rs sends them), found as `send` finds
// one (terminalAddress.svelte.ts), with its refusals. What is refused here, before
// anything is sent: a Run in progress or asking, `env` that isn't the selected
// environment, targets with no requests, requests with unsaved edits, and a question
// the user cancelled.
import { basename, joinAnd, workspaceLabel } from "./http";
import { currentOS } from "./platform";
import type { RunItem, RunOutcome, RunPart } from "./runner.svelte";
import { describeSendError } from "./sendError";
import { app } from "./store.svelte";
import { addressedRequest, workspaceFile } from "./terminalAddress.svelte";
import type { CommandRun } from "./terminalCommands.svelte";
import { Refusal } from "./terminalRefusal";
import { assertEnvironment, failedTests, failureMessage } from "./terminalSend.svelte";
import { findNode } from "./tree";
import type { SendError } from "./types";
import { inWorkspace, samePath } from "./workspacePath";

/**
 * One request of a Terminal run, as its program gets it (`httpdesk run --json`): its
 * file (absolute) and name as the window shows them, how it ended (`not-run`: the run
 * stopped before it), its status and time when a response came, how many of its tests
 * passed and failed, and why it failed in one line.
 */
export interface RunRow {
  file: string;
  name: string;
  state: "passed" | "failed" | "cancelled" | "not-run";
  status: number | null;
  timeMs: number | null;
  tests: { passed: number; failed: number };
  error: string | null;
}

/** What `httpdesk run` answers with: each request's row, in order, and whether Stop (or the program going away) ended the run. */
export interface RunResult {
  rows: RunRow[];
  stopped: boolean;
}

const IN_PROGRESS = "A Run is in progress in HttpDesk, so nothing was sent. Wait for it to end, then run again.";

const DECLINED: Record<Extract<RunOutcome, { kind: "declined" }>["asked"], string> = {
  prompts: "The user cancelled the form asking for the run's Prompt variables, so nothing was sent.",
  server: "The user chose not to send the Session's tokens to servers they haven't been sent to, so nothing was sent.",
  production: "The user chose not to run these requests against a production environment, so nothing was sent.",
  trust: "The user cancelled the question about running this workspace's scripts, so nothing was sent.",
};

/** What a target is: a part of the run, and how the Runner's title names it. */
interface Target {
  part: RunPart;
  label: string;
  /** The file or folder as the workspace names it, for a refusal. */
  shown: string;
}

/** The target `named` (`{ path }`: a file or a folder; `{ file, request }`: a request), refused as `send` refuses one that isn't there. */
async function target(named: unknown): Promise<Target> {
  if (typeof named !== "object" || named === null) throw new Refusal("bad-arguments", "run: each target is a file, a folder or a request.");
  const args = named as Record<string, unknown>;
  if ("request" in args) {
    const found = await addressedRequest(args);
    return { part: { file: found.path, key: found.key }, label: found.name, shown: workspaceLabel(app.root, found.path) };
  }
  const path = args.path;
  if (typeof path !== "string" || !path) throw new Refusal("bad-arguments", "run: a target names no file or folder.");
  const root = app.root;
  const os = currentOS();
  if (!root || !inWorkspace(root, path, os)) throw new Refusal("outside-workspace", `${path} isn't in the workspace.`);
  const node = app.tree && findNode(app.tree, path, (a, b) => samePath(a, b, os));
  if (node?.kind === "dir") return { part: { folder: node.path }, label: basename(node.path), shown: workspaceLabel(root, node.path) };
  // A file, or nothing that is there: as `send` finds a file.
  const file = await workspaceFile({ file: path });
  return { part: { file }, label: basename(file), shown: workspaceLabel(root, file) };
}

/** Why a request of a run failed in one line. Only a blocked send to a new server says what it is: the error isn't masked for a Terminal here, and that one's message can hold nothing but the host and Auth configuration names. */
function failure(error: SendError): string {
  if (error.kind === "newServer") return `${describeSendError(error).heading}: ${error.message}`;
  return failureMessage(error, null);
}

/** `item`, ended, as its row. */
function rowOf(item: RunItem): RunRow {
  const tests = item.response?.tests ?? [];
  const failed = tests.filter((t) => !t.passed).length;
  const state = item.state === "queued" || item.state === "notRun" ? "not-run" : item.state === "sending" ? "cancelled" : item.state;
  return {
    file: item.path,
    name: item.name,
    state,
    status: item.response?.status ?? null,
    timeMs: item.response?.timeMs ?? null,
    tests: { passed: tests.length - failed, failed },
    error: state !== "failed" ? null : item.error ? failure(item.error) : failedTests(tests),
  };
}

/**
 * `httpdesk run`: runs the requests `args.targets` name, in order and each once, as a
 * Terminal run for the program in Terminal `from`, and answers with a row per request
 * once it ends. Refuses, sending nothing, as the module comment says. `stopped`
 * aborting (the program went away) closes an open question or stops the run, as Stop does.
 */
export async function run(args: Record<string, unknown>, { from, stopped }: CommandRun): Promise<RunResult> {
  if (app.runnerStore.busy) throw new Refusal("run-in-progress", IN_PROGRESS);
  const named = args.targets;
  if (!Array.isArray(named) || !named.length) throw new Refusal("bad-arguments", "run: name what to run: a file, a folder or a request.");
  const targets: Target[] = [];
  for (const each of named) targets.push(await target(each));
  assertEnvironment(args.env, "run");
  // Text typed a moment ago counts (a request it leaves with unsaved edits is refused).
  for (const path of Object.keys(app.docs)) if (app.texts.waiting(path)) await app.texts.readNow(path);

  const what = [...new Set(targets.map((t) => t.label))].join(", ");
  const outcome = await app.runnerStore.runForTerminal(
    what,
    targets.map((t) => t.part),
    { origin: app.terminals.origin(from.id), stopped },
  );
  switch (outcome.kind) {
    case "busy":
      throw new Refusal("run-in-progress", IN_PROGRESS);
    case "empty": {
      const shown = [...new Set(targets.map((t) => t.shown))];
      throw new Refusal("no-requests", `${shown.length === 1 ? shown[0] : joinAnd(shown)} ${shown.length === 1 ? "has" : "have"} no requests to run, so nothing was sent.`);
    }
    case "unsaved":
      throw new Refusal(
        "unsaved-edits",
        `${joinAnd(outcome.names)} ${outcome.names.length === 1 ? "has" : "have"} unsaved edits in HttpDesk, so nothing was sent. Ask the user to save or discard them, then run again.`,
      );
    case "declined":
      throw new Refusal("declined", DECLINED[outcome.asked]);
    case "cancelled":
      throw new Refusal("cancelled", "The Run was cancelled before it started.");
    case "ran":
      return { rows: outcome.runner.items.map(rowOf), stopped: outcome.stopped };
  }
}

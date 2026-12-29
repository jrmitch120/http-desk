// Typing in the file view of a large `.http` file stays fast (#168): the main
// thread's work for a keystroke, handling the key and painting the frame that
// shows it, fits in a frame (16 ms), so the keystroke shows on the next one; and
// reading the typed text into the file, once typing pauses, blocks nothing
// either, but for one kind of task: a request appearing or going above the
// file's others moves each of them along (`MOVE_MEASURE`), and only such a
// task may take up to 100 ms (#262). Run with `pnpm test:perf`.
//
// Every keystroke must fit in a frame, by its median over a few rounds of typing the
// same text (`typeAndMeasure`). What a request appearing or going costs (`@` at
// the top reads as a request line until ` = ` follows) waits until typing pauses: the
// outline and the explorer's selection follow the text once the editor is still, and the
// text is read into the file after a pause too. Measured at PERF_CPU_THROTTLE=2 (about
// CI's speed) on an M1 Pro, the slowest keystroke of each case is 10–12 ms.
//
// Timings come from a Chrome trace of the page's main thread (each task's
// duration), not from timestamps taken in the page: those would also count the
// wait for the next frame, which is up to a frame whatever the work.
// PERF_CPU_THROTTLE slows the CPU as in large-response.spec.ts.
//
// Enter is the slowest keystroke in a file of any size (about a third more work
// than a character, measured on #263): the editor sets the selection itself after
// a new line, and every line below it is painted again. So a stall on the machine
// that lands on it is the likeliest to take a keystroke past a frame.
import { expect, test, type Page } from "@playwright/test";
import { activeTab, openApp, tab, treeItem, treeMenu } from "../helpers";
import { MOVE_MEASURE } from "../../src/lib/textViews.svelte";
import { expectNoLongTasks, type Allowance } from "./longtasks";

/** How many requests the large file has. */
const REQUESTS = 1000;
/** A frame at 60 Hz: the most a keystroke's work may take. */
const FRAME_MS = 16;
/** The tasks allowed past 50 ms: a read that moves every request after one that appeared or went along. */
const MOVE_ALLOWANCE: Allowance = { measure: MOVE_MEASURE, maxMs: 100 };

// A Playwright trace snapshots the page's DOM, in the page, for each action: each keystroke here.
test.use({ trace: "off" });

test.beforeEach(async ({ page }, info) => {
  const rate = Number(info.project.metadata.cpuThrottle ?? 1); // PERF_CPU_THROTTLE (playwright.config.ts)
  if (rate > 1) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate });
});

const fileView = (page: Page) => page.locator(".file-view .file-code");
const line = (page: Page, text: string) => fileView(page).locator(".cm-line", { hasText: text });

/** Opens api/pets.http, made a file of REQUESTS requests, in its file view. */
async function openLargeFile(page: Page): Promise<void> {
  await openApp(page);
  await page.evaluate((n) => (window as unknown as { __mock: { prepareLargeFile(n: number): void } }).__mock.prepareLargeFile(n), REQUESTS);
  await treeItem(page, "api").click();
  await treeMenu(page, "pets.http", "View file as text");
  await expect(activeTab(page)).toContainText("pets.http");
  await expect(line(page, "@host = http://localhost:8765")).toBeVisible();
}

/** Puts the caret at the end of the first line holding `text`, found with the editor's Find. */
async function caretAfter(page: Page, text: string): Promise<void> {
  await fileView(page).locator(".cm-content").click();
  // CodeMirror's own key, so the test machine's (e2e/helpers.ts openApp).
  await page.keyboard.press("ControlOrMeta+f");
  const field = page.getByRole("search", { name: "Find in editor" }).getByRole("textbox", { name: "Find" });
  await field.fill(text);
  await field.press("Enter");
  await expect(fileView(page).locator(".cm-searchMatch-selected")).toHaveText(text);
  await field.press("Escape");
  await page.keyboard.press("End");
}

/** A Chrome trace event: a task the page's main thread ran, or a mark the page made. */
interface TraceEvent {
  name: string;
  ts: number;
  dur: number;
  pid: number;
  tid: number;
  ph: string;
  args?: { name?: string };
}

/** The page's marks, by which a keystroke's tasks are found: at each keydown, and in the frame after it. */
const KEY_MARK = "perf:keydown";
const FRAME_MARK = "perf:frame";

/**
 * The main thread's tasks while `step` runs, each with the marks made in it.
 * `toplevel` has the tasks, `blink.user_timing` the marks. Not `devtools.timeline`,
 * whose events would say what ran in each task: its `Layout` event counts the
 * page's layout objects each time, 6,500 of them with the outline of a
 * 1,000-request file and three times a keystroke, which added 1–1.5 ms to each
 * keystroke's work (#263).
 */
async function traceTasks(page: Page, step: () => Promise<void>): Promise<{ task: TraceEvent; marks: string[] }[]> {
  await page.evaluate(
    ([key, frame]) => {
      // Once a page, however many times its tasks are traced.
      const w = window as unknown as { __keysMarked?: boolean };
      if (w.__keysMarked) return;
      w.__keysMarked = true;
      window.addEventListener(
        "keydown",
        () => {
          performance.mark(key);
          requestAnimationFrame(() => performance.mark(frame));
        },
        true,
      );
    },
    [KEY_MARK, FRAME_MARK],
  );
  const cdp = await page.context().newCDPSession(page);
  const events: TraceEvent[] = [];
  cdp.on("Tracing.dataCollected", (e) => events.push(...(e.value as unknown as TraceEvent[])));
  const complete = new Promise((done) => cdp.once("Tracing.tracingComplete", done));
  await cdp.send("Tracing.start", { categories: "toplevel,blink.user_timing", transferMode: "ReportEvents" });
  await step();
  await cdp.send("Tracing.end");
  await complete;
  await cdp.detach();
  const main = events.find((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain")!;
  const onMain = events.filter((e) => e.pid === main.pid && e.tid === main.tid).sort((a, b) => a.ts - b.ts);
  const marks = onMain.filter((e) => e.name === KEY_MARK || e.name === FRAME_MARK);
  return onMain
    .filter((e) => e.ph === "X" && e.name === "ThreadControllerImpl::RunTask")
    .map((task) => ({ task, marks: marks.filter((m) => m.ts >= task.ts && m.ts <= task.ts + task.dur).map((m) => m.name) }));
}

/** Each keystroke's work, in ms: its key's task, and the task of the frame after it, which paints it. */
function keystrokes(tasks: Awaited<ReturnType<typeof traceTasks>>): number[] {
  const out: number[] = [];
  tasks.forEach(({ task, marks }, i) => {
    if (!marks.includes(KEY_MARK)) return;
    const frame = tasks.slice(i + 1).find((t) => t.marks.includes(FRAME_MARK));
    out.push((task.dur + (frame?.task.dur ?? 0)) / 1000);
  });
  return out;
}

/** Logs the median, 90th percentile and most of `times` (ms), for the run's output. */
function report(label: string, times: number[]): void {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))].toFixed(1);
  console.log(`${label}: ${times.length}, median ${at(0.5)} ms, p90 ${at(0.9)} ms, most ${at(1)} ms`);
}

/** How many times each test types its text. */
const ROUNDS = 5;

const median = (times: number[]) => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];

/**
 * Types `bursts` at the caret, a pause after each long enough for the text to be
 * read into the file, `ROUNDS` times (deleted again in between, unmeasured), and checks
 * that every keystroke fits in a frame, by its median over the rounds. One round's
 * slowest isn't it: the browser compiles the editor's code again as typing first takes
 * a new path (a `{{` list closing), which puts a few ms on a keystroke here and there,
 * past a frame on some CI runs (#440). A keystroke the app makes slow is slow each time.
 * The first round also checks that no task blocks the main thread but the one `allow` covers.
 */
async function typeAndMeasure(page: Page, label: string, bursts: string[], allow?: Allowance): Promise<void> {
  // A character typed and taken back first: an editor's first edit runs its code for
  // the first time, and costs as much in a file of 8 requests (11–15 ms, measured on
  // #168) as in one of a thousand. Then a pause, so what that set off is done.
  await page.keyboard.type(" ");
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(500);
  const typed = bursts.join("");
  const type = async () => {
    for (const burst of bursts) {
      await page.keyboard.type(burst, { delay: 40 });
      await page.waitForTimeout(400);
    }
  };
  const rounds: number[][] = [];
  for (let round = 0; round < ROUNDS; round++) {
    let tasks: Awaited<ReturnType<typeof traceTasks>> = [];
    if (round === 0) {
      await expectNoLongTasks(page, async () => void (tasks = await traceTasks(page, type)), allow);
    } else {
      for (let i = 0; i < typed.length; i++) await page.keyboard.press("Backspace");
      await page.waitForTimeout(500);
      tasks = await traceTasks(page, type);
    }
    const work = keystrokes(tasks);
    expect(work).toHaveLength(typed.length);
    rounds.push(work);
    report(`${label}, round ${round + 1}, each keystroke's work`, work);
    console.log(`  ${work.map((t) => t.toFixed(1)).join(" ")}`);
    report(`${label}, round ${round + 1}, every task`, tasks.map((t) => t.task.dur / 1000).filter((d) => d > 1));
  }
  const work = rounds[0].map((_, i) => median(rounds.map((r) => r[i])));
  report(`${label}, each keystroke's median`, work);
  const all = `each keystroke's median work over ${ROUNDS} rounds (ms): ${work.map((t) => t.toFixed(1)).join(", ")}`;
  expect(Math.max(...work), all).toBeLessThan(FRAME_MS);
}

test("typing in a request in the middle of a 1,000-request file", async ({ page }) => {
  await openLargeFile(page);
  await caretAfter(page, "page=500&limit=20");
  await typeAndMeasure(page, "A request in the middle", ["&sort", "=name", "&order=desc"]);
  await expect(line(page, "page=500&limit=20&sort=name&order=desc")).toBeVisible();
  // Read into the file: it reads as edited.
  await expect(tab(page, "pets.http").locator(".dot")).toBeVisible();
});

test("typing a new request between two in the middle of a 1,000-request file", async ({ page }) => {
  await openLargeFile(page);
  // The end of the middle request's last line (`#~ X-Debug: true`).
  await caretAfter(page, "page=500&limit=20");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await typeAndMeasure(page, "A new request", ["\n\n### Added", "\nGET {{host}}/added", "\nAccept: text/plain"]);
  await expect(line(page, "### Added")).toBeVisible();
  await expect(line(page, "GET {{host}}/added")).toBeVisible();
});

test("typing in the File variables at the top of a 1,000-request file", async ({ page }) => {
  await openLargeFile(page);
  await caretAfter(page, "@token = secret-token");
  await typeAndMeasure(page, "The File variables", ["-2", "\n@page", " = 1"], MOVE_ALLOWANCE);
  await expect(line(page, "@page = 1")).toBeVisible();
});

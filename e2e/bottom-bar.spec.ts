// The bottom bar along the bottom of the window, below the panel area and as wide as it, with
// the sidebar running down beside it (#217, #226). At its left end a slot per panel (#430):
// Session, Terminal, Problems, Runner, always there, each as wide as its text, with the
// panel's state after its name. The Runner's is last, so no other slot moves during a Run.
// A click shows the panel, and another hides it, wherever focus is; the open panel's slot is
// marked. The active file's facts are next to the right end. The Problems count follows the
// problems once they've stopped changing for about 300 ms, so it doesn't flicker as you
// type; the panel's list stays live. The Terminal slot has its own file, terminal-bottom-bar.spec.ts.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { activeTab, dialog, hasRing, menuClick, mockState, openApp, openRequest, seedHistory, sentRequests, settingsPage, showSettingsPage, tab, tabTo, treeItem, treeMenu, urlBar, writeFileText, openSettings } from "./helpers";
import { PANELS, panelRegion, slot, slots } from "./panelPreviews";

const bottomBar = (page: Page) => page.getByRole("contentinfo", { name: "Bottom bar" });
const problemsButton = (page: Page) => slot(page, "Problems");
const problemsPanel = (page: Page) => page.getByRole("region", { name: "Problems" });
const group = (page: Page, file: string) => problemsPanel(page).getByRole("group", { name: file });
const fileView = (page: Page) => page.locator(".file-view .file-code");
/** Before the right group: the active tab's file's facts, each a focusable text with a tooltip. */
const fileGroup = (page: Page) => bottomBar(page).getByRole("group", { name: "Active file" });
const fileFacts = (page: Page) => fileGroup(page).locator(":scope > *");
const runnerButton = (page: Page) => slot(page, "Runner");
const runnerPanel = (page: Page) => page.getByRole("region", { name: "Runner" });
/** The Runner slot's progress line along its bottom edge (decorative: its text says the same), and its fills. */
const progress = (page: Page) => runnerButton(page).locator(".run-line");
const fill = (page: Page, kind: "passed" | "failed" | "sending") => progress(page).locator(`.${kind}`);

/** A theme token (`--warning`) as a computed colour, comparable with an element's computed colour. */
function token(page: Page, name: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, name);
}

const colour = (el: Locator) => el.evaluate((e) => getComputedStyle(e).color);
const box = async (l: Locator) => (await l.boundingBox())!;

/** The colour of the accent edge along the top of an open panel's slot, or null without one. */
const edge = (button: Locator) =>
  button.evaluate((el) => {
    const s = getComputedStyle(el, "::before");
    return s.content === "none" ? null : { color: s.backgroundColor, height: s.height, top: s.top };
  });

const slotBoxes = (page: Page) => Promise.all(PANELS.map((panel) => box(slot(page, panel))));

/** The button's icon colour and background, as computed. */
const look = (button: Locator) =>
  button.evaluate((el) => {
    const s = getComputedStyle(el);
    return { color: s.color, background: s.backgroundColor };
  });

/** Fixes problems/broken.http's request line in its file view, from the Problems panel: 2 problems become 1. */
/** api/pets.http in the mock workspace, and its text with every line ending `ending`. */
const PETS = "/demo/api/pets.http";
const pets = (ending: string) => ["### List pets", "GET {{baseUrl}}/pets", "", "### Create pet", "POST {{baseUrl}}/pets", ""].join(ending);

const historyOff = (page: Page) => bottomBar(page).getByRole("button", { name: /History off/ });
/** The History slot, always shown: "History on" while the switch is on, "History off" while it's off. */
const historyItem = (page: Page) => bottomBar(page).getByRole("button", { name: /^History/ });
const historySection = (page: Page) => settingsPage(page, "History");
const historySwitch = (page: Page) => historySection(page).getByRole("switch", { name: "Record History" });

/** Flips the History switch in Settings (keeping what's stored when turning it off), then closes Settings. */
async function flipHistory(page: Page) {
  await page.keyboard.press("Meta+Comma");
  await showSettingsPage(page, "History");
  const wasOn = (await historySwitch(page).getAttribute("aria-checked")) === "true";
  await historySwitch(page).click();
  if (wasOn) await dialog(page, "Also delete existing history?").getByRole("button", { name: "Keep" }).click();
  await expect(historySwitch(page)).toHaveAttribute("aria-checked", wasOn ? "false" : "true");
  await dialog(page, "Settings").getByRole("button", { name: "Done" }).click();
}

/** Expands the folders of `path`, then picks Run file on its file. */
async function runFile(page: Page, ...path: string[]) {
  for (const folder of path.slice(0, -1)) {
    const row = treeItem(page, folder);
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  }
  await treeMenu(page, path.at(-1)!, "Run file");
}

const scriptsSkipped = (page: Page) => bottomBar(page).getByRole("button", { name: "Scripts skipped" });
/** The Scripts slot, always shown: "Scripts trusted", "Scripts ask" (not asked yet), or "Scripts skipped" while the skip is in force. */
const scriptsItem = (page: Page) => bottomBar(page).getByRole("button", { name: /^Scripts/ });
const trustPrompt = (page: Page) => dialog(page, "Run this workspace's scripts?");
const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true }).click();
const openHandler = (page: Page) => openRequest(page, ["samples", "jetbrains.http"], "Post with JSON body");

async function skipScripts(page: Page) {
  await openHandler(page);
  await send(page);
  await trustPrompt(page).getByRole("button", { name: "Send without scripts" }).click();
  await expect(page.getByText("Sent without scripts: the response handler didn't run.")).toBeVisible();
}

async function fixBrokenLine(page: Page) {
  await group(page, "problems/broken.http").getByRole("listitem").filter({ hasText: "Line 2" }).click();
  await expect(fileView(page).locator(".cm-activeLine")).toContainText("search for pets");
  await page.keyboard.press("Shift+End");
  await page.keyboard.type("GET {{baseUrl}}/search");
}

const sidebar = (page: Page) => page.getByRole("complementary");
const panelArea = (page: Page) => page.locator("[data-panel-area]");

test("spans the bottom of the content area, under the panels it opens, with the slots at its left end and Scripts at its right", async ({ page }) => {
  await openApp(page);
  await problemsButton(page).click();
  await expect(problemsPanel(page)).toBeVisible();

  const viewport = page.viewportSize()!;
  const bar = await box(bottomBar(page));
  const area = await box(panelArea(page));
  expect([bar.x, bar.width]).toEqual([area.x, area.width]);
  expect(area.y + area.height).toBeLessThanOrEqual(bar.y);
  expect([bar.x + bar.width, bar.y + bar.height]).toEqual([viewport.width, viewport.height]);

  expect((await box(slot(page, "Session"))).x - bar.x).toBeLessThan(16);
  const scripts = await box(scriptsItem(page));
  expect(viewport.width - (scripts.x + scripts.width)).toBeLessThan(16);
  // The slots, then Portability, History and Scripts.
  await expect(bottomBar(page).getByRole("button")).toHaveCount(7);
});

test("the sidebar runs down beside the bar, which follows its width and its collapsing", async ({ page }) => {
  await openApp(page);
  const side = await box(sidebar(page));
  expect(side.y + side.height).toBe(page.viewportSize()!.height);
  const before = await box(bottomBar(page));

  await page.getByRole("separator", { name: "Resize sidebar" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await box(bottomBar(page))).x).toBe(before.x + 16);

  await menuClick(page, "toggle-sidebar");
  const rail = page.getByRole("navigation", { name: "Sidebar" });
  await expect(rail).toBeVisible();
  const strip = await box(rail);
  expect(strip.y + strip.height).toBe(page.viewportSize()!.height);
  const bar = await box(bottomBar(page));
  expect(bar.x).toBe(strip.x + strip.width);
  expect(bar.x + bar.width).toBe(page.viewportSize()!.width);
});

test("the Explorer's footer beside the bar is as high, so their top lines meet", async ({ page }) => {
  await openApp(page);
  const footer = await box(sidebar(page).getByRole("button", { name: "Collapse all" }).locator(".."));
  const bar = await box(bottomBar(page));
  expect([footer.y, footer.height]).toEqual([bar.y, bar.height]);
});

test("the slots sit evenly: each is as wide as its text, whatever it says", async ({ page }) => {
  await openApp(page);
  /** From the end of each slot's text to the start of the next slot's icon. */
  const gaps = () =>
    slots(page).getByRole("button").evaluateAll((all) =>
      all.slice(1).map((next, i) => {
        const text = document.createRange();
        text.selectNodeContents(all[i].querySelector("span")!);
        return Math.round(next.querySelector("svg")!.getBoundingClientRect().left - text.getBoundingClientRect().right);
      }),
    );
  const even = async () => expect(new Set(await gaps()).size, String(await gaps())).toBe(1);
  await even();

  await openApp(page, "?problems=1");
  await expect(problemsButton(page)).toHaveText("Problems 2");
  await even();
});

test("a fresh workspace has all four slots, in order, each naming its panel, its state and its shortcut", async ({ page }) => {
  await openApp(page);
  await expect(slots(page).getByRole("button")).toHaveText([...PANELS]);
  await expect(slot(page, "Session")).toHaveAccessibleName("Session: variables, cookies and tokens kept between sends (⌘J)");
  await expect(slot(page, "Runner")).toHaveAccessibleName("Runner: no run yet");
  await expect(slot(page, "Terminal")).toHaveAccessibleName("Terminal: opens a shell in the workspace folder (⌃`)");
  await expect(slot(page, "Problems")).toHaveAccessibleName("Problems: none (⇧⌘M)");
  // Quiet, all alike.
  const quiet = await token(page, "--text-2");
  for (const panel of PANELS) await expect.poll(() => look(slot(page, panel))).toEqual({ color: quiet, background: "rgba(0, 0, 0, 0)" });
});

for (const panel of PANELS) {
  test(`${panel}: a click shows the panel with focus in it, another hides it with focus elsewhere, and aria-pressed follows`, async ({ page }) => {
    await openApp(page);
    await openRequest(page, ["api", "pets.http"], "List pets");
    await expect(slot(page, panel)).toHaveAttribute("aria-pressed", "false");

    await slot(page, panel).click();
    await expect(panelRegion(page, panel)).toBeVisible();
    await expect(slot(page, panel)).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest("[data-panel-area]"))).toBe(true);

    await urlBar(page).click();
    await slot(page, panel).click();
    await expect(panelRegion(page, panel)).toBeHidden();
    await expect(slot(page, panel)).toHaveAttribute("aria-pressed", "false");
  });
}

test("with a panel open, another's slot switches to it", async ({ page }) => {
  await openApp(page);
  await slot(page, "Session").click();
  await slot(page, "Runner").click();
  await expect(panelRegion(page, "Runner")).toBeVisible();
  await expect(panelRegion(page, "Session")).toHaveCount(0);
  await expect(slot(page, "Session")).toHaveAttribute("aria-pressed", "false");
  await expect(slot(page, "Runner")).toHaveAttribute("aria-pressed", "true");
});

test("the slots are reached with Tab, in order, each with a focus ring and no tooltip, and Enter shows the panel", async ({ page }) => {
  await openApp(page);
  await tabTo(page, slot(page, "Session"));
  for (const panel of PANELS) {
    await expect(slot(page, panel)).toBeFocused();
    expect(await hasRing(slot(page, panel))).toBe(true);
    // Its panel's preview shows instead, which Tab goes through on its way (panel-preview.spec.ts).
    await expect(page.getByRole("group", { name: `${panel} preview` })).toBeVisible();
    await expect(page.getByRole("tooltip")).toBeHidden();
    if (panel !== "Runner") await tabTo(page, slot(page, PANELS[PANELS.indexOf(panel) + 1]), 5);
  }
  await page.keyboard.press("Enter");
  await expect(runnerPanel(page)).toBeVisible();
});

for (const theme of ["dark", "light"] as const) {
  test(`${theme} theme: only the open panel's slot has the accent edge and background, under the pointer or not`, async ({ page }) => {
    await openApp(page, `?theme=${theme}`);
    const quiet = { color: await token(page, "--text-2"), background: "rgba(0, 0, 0, 0)" };
    const marked = { color: await token(page, "--text"), background: await token(page, "--hover") };
    expect(await edge(slot(page, "Session"))).toBeNull();

    await slot(page, "Session").click();
    await page.mouse.move(0, 300);
    await expect.poll(() => look(slot(page, "Session"))).toEqual(marked);
    expect(await edge(slot(page, "Session"))).toEqual({ color: await token(page, "--accent"), height: "2px", top: "0px" });
    expect(await look(slot(page, "Problems"))).toEqual(quiet);
    expect(await edge(slot(page, "Problems"))).toBeNull();

    // Hovered, a slot has the background without the edge.
    await slot(page, "Problems").hover();
    await expect.poll(() => look(slot(page, "Problems"))).toEqual(marked);
    expect(await edge(slot(page, "Problems"))).toBeNull();
  });
}

test("with problems, their slot shows the count in the warning colour, its panel open or closed, hovered or not", async ({ page }) => {
  await openApp(page, "?problems=1");
  await expect(problemsButton(page)).toHaveText("Problems 2");
  await expect(problemsButton(page)).toHaveAccessibleName("Problems: 2 in the workspace (⇧⌘M)");
  const warning = await token(page, "--warning");
  await expect.poll(() => look(problemsButton(page))).toEqual({ color: warning, background: "rgba(0, 0, 0, 0)" });

  await problemsButton(page).click();
  await expect(problemsPanel(page)).toBeVisible();
  await expect.poll(() => look(problemsButton(page))).toMatchObject({ color: warning });
  await page.mouse.move(0, 300);
  await expect.poll(() => look(problemsButton(page))).toEqual({ color: warning, background: await token(page, "--hover") });
});

test("above 99 problems the slot shows 99+, and its name the count", async ({ page }) => {
  await openApp(page);
  // Each request line is one the parser can't read.
  await writeFileText(page, PETS, Array.from({ length: 120 }, (_, i) => `### Broken ${i}\nnot a request line\n`).join("\n"));
  await page.reload();
  await expect(problemsButton(page)).toHaveText("Problems 99+");
  await expect(problemsButton(page)).toHaveAccessibleName(/^Problems: 1\d\d in the workspace/);
});

test("a changing count moves nothing in the topbar or the bottom bar but its own digits", async ({ page }) => {
  await openApp(page, "?problems=1");
  await expect(problemsButton(page)).toHaveText("Problems 2");
  const topbarControls = page.getByRole("banner").locator("button, [role=combobox]");
  const places = () => topbarControls.evaluateAll((els) => els.map((e) => JSON.stringify(e.getBoundingClientRect())));
  const before = { topbar: await places(), bar: await box(bottomBar(page)), slots: await slotBoxes(page) };

  await problemsButton(page).click();
  await fixBrokenLine(page);
  await expect(problemsButton(page)).toHaveText("Problems 1");
  expect(await places()).toEqual(before.topbar);
  expect(await box(bottomBar(page))).toEqual(before.bar);
  expect(await slotBoxes(page)).toEqual(before.slots);
});

test("the count waits until the problems stop changing, while the panel's list follows at once", async ({ page }) => {
  await openApp(page, "?problems=1");
  await expect(problemsButton(page)).toHaveText("Problems 2");
  await problemsButton(page).click();
  const tab = page.getByRole("radio", { name: /^Problems/ });
  await expect(tab).toContainText("2");

  // When the list and the count each last changed, in page time.
  await page.evaluate(() => {
    const w = window as unknown as { changed: { list: number[]; count: { at: number; text: string }[] } };
    w.changed = { list: [], count: [] };
    const button = document.querySelector("footer button[aria-label^='Problems']")!;
    new MutationObserver(() => w.changed.count.push({ at: performance.now(), text: button.textContent!.trim() })).observe(button, { subtree: true, characterData: true, childList: true });
    const panel = document.querySelector("section[aria-label=Problems]")!;
    new MutationObserver(() => w.changed.list.push(performance.now())).observe(panel, { subtree: true, childList: true });
  });
  await fixBrokenLine(page);
  await expect(group(page, "problems/broken.http")).toHaveCount(0);
  await expect(problemsButton(page)).toHaveText("Problems 1");
  await expect(tab).toContainText("1");

  const changed = await page.evaluate(() => (window as unknown as { changed: { list: number[]; count: { at: number; text: string }[] } }).changed);
  // The count changed once, to 1, about 300 ms after the list stopped changing.
  expect(changed.count.map((c) => c.text)).toEqual(["Problems 1"]);
  expect(changed.list.length).toBeGreaterThan(0);
  const lastListChange = Math.max(...changed.list);
  expect(changed.count[0].at - lastListChange).toBeGreaterThanOrEqual(250);
});

// #231: the file's facts show the active tab's file's line endings and encoding, for a
// request tab or a File view; nothing for anything not backed by a file.
test.describe("the active file's facts", () => {

  test("a request in an LF file shows LF and UTF-8", async ({ page }) => {
    await openApp(page);
    await openRequest(page, ["api", "pets.http"], "List pets");
    await expect(fileFacts(page)).toHaveText(["LF", "UTF-8"]);
  });

  for (const { name, text, facts } of [
    { name: "a CRLF file", text: pets("\r\n"), facts: ["CRLF", "UTF-8"] },
    // Mostly CRLF; List pets' request line ends in LF.
    { name: "a file with mixed endings", text: pets("\r\n").replace("pets\r\n", "pets\n"), facts: ["Mixed", "UTF-8"] },
    { name: "a file that starts with a BOM", text: `﻿${pets("\n")}`, facts: ["LF", "UTF-8 BOM"] },
  ]) {
    test(`a request in ${name} shows ${facts.join(" and ")}, and so does the file's File view`, async ({ page }) => {
      await openApp(page);
      await writeFileText(page, PETS, text);
      await page.reload();
      await openRequest(page, ["api", "pets.http"], "List pets");
      await expect(fileFacts(page)).toHaveText(facts);

      await treeMenu(page, "pets.http", "View file as text");
      await expect(activeTab(page)).toContainText("pets.http");
      // A File view adds the caret (#232).
      await expect(fileFacts(page)).toHaveText(["Ln 1, Col 1", ...facts]);
    });
  }

  test("they follow the active tab, and there are none on a History entry or with no tab open", async ({ page }) => {
    await seedHistory(page, [{ url: "https://api.test/pets/1", time: new Date(Date.UTC(2026, 10, 16, 8, 1)).toISOString() }]);
    await openApp(page);
    await writeFileText(page, "/demo/samples/jetbrains.http", "### Plain\r\nGET https://api.test/plain\r\n");
    await page.reload();
    await openRequest(page, ["api", "pets.http"], "List pets");
    await expect(fileFacts(page)).toHaveText(["LF", "UTF-8"]);
    await openRequest(page, ["samples", "jetbrains.http"], "Plain");
    await expect(fileFacts(page)).toHaveText(["CRLF", "UTF-8"]);
    await tab(page, "List pets").click();
    await expect(fileFacts(page)).toHaveText(["LF", "UTF-8"]);

    // A History entry isn't backed by a file.
    await page.getByRole("radiogroup", { name: "Sidebar" }).getByRole("radio", { name: "History" }).click();
    await page.getByRole("region", { name: "Workspace History" }).getByRole("listitem").first().click();
    await expect(dialog(page, "History entry")).toBeVisible();
    await expect(fileFacts(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog(page, "History entry")).toHaveCount(0);
    await expect(fileFacts(page)).toHaveText(["LF", "UTF-8"]);

    // No tab open.
    await activeTab(page).click();
    await page.keyboard.press("Meta+W");
    await page.keyboard.press("Meta+W");
    await expect(page.getByRole("tablist", { name: "Open requests" }).getByRole("tab")).toHaveCount(0);
    await expect(fileFacts(page)).toHaveCount(0);
  });

  test("a change on disk updates them", async ({ page }) => {
    await openApp(page);
    await writeFileText(page, PETS, pets("\r\n"));
    await page.reload();
    await openRequest(page, ["api", "pets.http"], "List pets");
    await expect(fileFacts(page)).toHaveText(["CRLF", "UTF-8"]);

    // Another editor saves it with LF endings and a BOM.
    await page.evaluate(
      async ([path, text]) => {
        const mock = (window as unknown as { __mock: DiskMock }).__mock;
        mock.writeText(path, text);
        await mock.changeFile(path, mock.files[path]);
      },
      [PETS, `﻿${pets("\n")}`],
    );
    await expect(fileFacts(page)).toHaveText(["LF", "UTF-8 BOM"]);
  });

  test("each fact's tooltip is reachable from the keyboard and says what HttpDesk keeps", async ({ page }) => {
    await openApp(page);
    await writeFileText(page, PETS, `﻿${pets("\r\n").replace("pets\r\n", "pets\n")}`);
    await page.reload();
    await openRequest(page, ["api", "pets.http"], "List pets");
    const endings = fileGroup(page).getByText("Mixed", { exact: true });
    const encoding = fileGroup(page).getByText("UTF-8 BOM", { exact: true });

    await tabTo(page, endings, 80);
    expect(await hasRing(endings)).toBe(true);
    await expect(page.getByRole("tooltip")).toHaveText(
      "Line endings: mixed CRLF and LF. HttpDesk keeps each line's own ending; a new line gets CRLF, the file's most common.",
    );
    await page.keyboard.press("Tab");
    await expect(encoding).toBeFocused();
    await expect(page.getByRole("tooltip")).toHaveText("Encoding: UTF-8, starting with a byte order mark (BOM). HttpDesk keeps the BOM on save.");
  });
});

// #232: in a File view, the file's facts also have the caret's "Ln l, Col c" (1-based,
// columns counting characters), after the line endings and encoding.
test.describe("the File view's caret", () => {
  const caret = (page: Page) => fileFacts(page).nth(0);
  /** The File view's editor line that reads `text`. */
  const line = (page: Page, text: string) => fileView(page).locator(".cm-line").filter({ hasText: text });
  /** Opens api/pets.http's File view from the explorer. */
  async function viewPets(page: Page) {
    if ((await treeItem(page, "api").getAttribute("aria-expanded")) !== "true") await treeItem(page, "api").click();
    await treeMenu(page, "pets.http", "View file as text");
    await expect(activeTab(page)).toContainText("pets.http");
  }

  test("follows the caret as it moves and as the user types", async ({ page }) => {
    await openApp(page);
    await writeFileText(page, PETS, pets("\n"));
    await page.reload();
    await viewPets(page);
    await expect(fileFacts(page)).toHaveText(["Ln 1, Col 1", "LF", "UTF-8"]);

    await line(page, "GET {{baseUrl}}/pets").first().click();
    await page.keyboard.press("End");
    await expect(caret(page)).toHaveText("Ln 2, Col 21");
    await page.keyboard.type("/1");
    await expect(caret(page)).toHaveText("Ln 2, Col 23");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Home");
    await expect(caret(page)).toHaveText("Ln 1, Col 1");
  });

  test("shows the line a Problems entry jumps to", async ({ page }) => {
    await openApp(page, "?problems=1");
    await problemsButton(page).click();
    await group(page, "problems/upload.http").getByRole("listitem").filter({ hasText: "Line 5" }).click();
    await expect(activeTab(page)).toContainText("upload.http");
    await expect(caret(page)).toHaveText("Ln 5, Col 1");

    await group(page, "problems/broken.http").getByRole("listitem").filter({ hasText: "Line 2" }).click();
    await expect(activeTab(page)).toContainText("broken.http");
    await expect(caret(page)).toHaveText("Ln 2, Col 1");
  });

  test("counts columns by characters, not UTF-16 units", async ({ page }) => {
    await openApp(page);
    // "😀" is two UTF-16 units: one character.
    await writeFileText(page, PETS, "### Smile 😀 é\nGET https://api.test/pets\n");
    await page.reload();
    await viewPets(page);
    await line(page, "### Smile").click();
    await page.keyboard.press("End");
    await expect(caret(page)).toHaveText("Ln 1, Col 14");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(caret(page)).toHaveText("Ln 1, Col 11");
  });

  test("a request tab shows no caret: switching from the File view to one removes it", async ({ page }) => {
    await openApp(page);
    await openRequest(page, ["api", "pets.http"], "List pets");
    await expect(fileFacts(page)).toHaveText(["LF", "UTF-8"]);
    await viewPets(page);
    await expect(fileFacts(page)).toHaveText(["Ln 1, Col 1", "LF", "UTF-8"]);
    await tab(page, "List pets").click();
    await expect(fileFacts(page)).toHaveText(["LF", "UTF-8"]);
  });

  test("a changing position doesn't move the line endings and encoding", async ({ page }) => {
    await openApp(page);
    await viewPets(page);
    await expect(caret(page)).toHaveText("Ln 1, Col 1");
    const endings = fileGroup(page).getByText("LF", { exact: true });
    const encoding = fileGroup(page).getByText("UTF-8", { exact: true });
    const before = [await box(endings), await box(encoding)];

    await line(page, "POST {{baseUrl}}/pets").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type("/many/more/characters");
    await expect(caret(page)).toHaveText(/^Ln \d\d, Col 43$/);
    expect([await box(endings), await box(encoding)]).toEqual(before);
  });

  test("its tooltip is reachable from the keyboard", async ({ page }) => {
    await openApp(page);
    await viewPets(page);
    await expect(caret(page)).toHaveText("Ln 1, Col 1");
    // The editor keeps Tab for itself until Escape.
    await fileView(page).locator(".cm-content").focus();
    await page.keyboard.press("Escape");
    await tabTo(page, caret(page), 20);
    expect(await hasRing(caret(page))).toBe(true);
    await expect(page.getByRole("tooltip")).toHaveText("The caret: line 1, column 1. Columns count characters.");
  });
});

/** The mock's files "on disk", and its way of changing one while the app runs (src/dev/mock.ts). */
interface DiskMock {
  files: Record<string, unknown>;
  writeText: (path: string, text: string) => void;
  changeFile: (path: string, file: unknown) => Promise<void>;
}

// #227, #235, #430: the Runner's slot: after its name, the current Run's result in compact
// text ("▶ 3/10", "✓ 10", "✓ 8 ✕ 2", "■ 2/5 ✕ 1"), over a 2 px progress line along the
// slot's bottom edge; only the name before any Run and once it's cleared. Its
// accessible name has the full sentence ("Run: 8 passed · 2 failed").
// `?download=slow` makes each send take 2 s; with `?trusted=1&status=404`,
// samples/jetbrains.http's second request ("Post with JSON body") fails its test.
test.describe("Runner slot", () => {
  const stop = (page: Page) => runnerPanel(page).getByRole("button", { name: "Stop", exact: true }).click();
  const width = async (l: Locator) => (await box(l)).width;
  const background = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);

  test("shows only its name before any Run; a Run adds its result, and nothing else in the bar moves", async ({ page }) => {
    await openApp(page);
    await expect(runnerButton(page)).toHaveText("Runner");
    await expect(progress(page)).toHaveCount(0);
    const all = async () => [...(await slotBoxes(page)).slice(0, -1), (await box(runnerButton(page))).x, ...(await Promise.all([portabilityButton(page), historyItem(page), scriptsItem(page)].map(box)))];
    const before = await all();

    await runFile(page, "api", "pets.http");
    await expect(runnerButton(page)).toHaveText("Runner ✓ 3");
    await expect(runnerButton(page)).toHaveAccessibleName("Runner: Run: 3 passed");
    expect(await all()).toEqual(before);
  });

  test("mid-run it reads ▶ n/m over a progress line along its bottom edge, the request being sent pulsing", async ({ page }) => {
    await openApp(page, "?download=slow");
    await runFile(page, "api", "pets.http");

    await expect(runnerButton(page)).toHaveText("Runner ▶ 0/3");
    await expect(runnerButton(page)).toHaveAccessibleName("Runner: Run 0/3");
    await expect(fill(page, "sending")).toBeVisible();
    expect(await fill(page, "sending").evaluate((e) => getComputedStyle(e).animationName)).not.toBe("none");
    await expect(runnerButton(page)).toHaveText("Runner ▶ 1/3", { timeout: 5000 });

    // The line spans the button's width, 2 px tall, flush with its bottom edge.
    const [button, line] = [await box(runnerButton(page)), await box(progress(page))];
    expect(line.width).toBe(button.width);
    expect(line.x).toBe(button.x);
    expect(line.height).toBe(2);
    expect(line.y + line.height).toBeCloseTo(button.y + button.height, 1);
    expect(await width(fill(page, "passed"))).toBeCloseTo(button.width / 3, 0);
    expect(await background(fill(page, "passed"))).toBe(await token(page, "--success"));
    await expect(runnerPanel(page)).toContainText("Run 1/3");
  });

  test("under reduced motion, nothing pulses", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openApp(page, "?download=slow");
    await runFile(page, "api", "pets.http");
    await expect(fill(page, "sending")).toBeVisible();
    expect(await fill(page, "sending").evaluate((e) => getComputedStyle(e).animationName)).toBe("none");
  });

  test("a failure mid-run shows as the failed share of the line in the warning colour; stopped, it reads ■ n/m ✕ k", async ({ page }) => {
    await openApp(page, "?trusted=1&status=404&download=slow");
    await runFile(page, "samples", "jetbrains.http");

    await expect(runnerButton(page)).toHaveAccessibleName("Runner: Run 2/5 · 1 failed", { timeout: 8000 });
    await expect(runnerButton(page)).toHaveText("Runner ▶ 2/5");
    const warning = await token(page, "--warning");
    expect(await background(fill(page, "failed"))).toBe(warning);
    expect(await width(fill(page, "failed"))).toBeCloseTo((await width(runnerButton(page))) / 5, 0);
    await expect(runnerPanel(page)).toContainText("Run 2/5 · 1 failed");

    await stop(page);
    await expect(runnerButton(page)).toHaveText("Runner ■ 2/5 ✕ 1");
    await expect(runnerButton(page)).toHaveAccessibleName("Runner: Run stopped: 2/5 · 1 failed");
    expect(await colour(runnerButton(page).getByText("✕ 1"))).toBe(warning);
    // Ended, the line stays, still: what finished, nothing pulsing.
    await expect(fill(page, "sending")).toHaveCSS("width", "0px");
    await expect(runnerPanel(page)).toContainText("Run stopped: 2/5 · 1 failed");
  });

  test("a finished Run reads ✓ passed ✕ failed, the ✕ part warning-toned; the panel keeps its sentence", async ({ page }) => {
    await openApp(page, "?trusted=1&status=404");
    await runFile(page, "samples", "jetbrains.http");

    await expect(runnerButton(page)).toHaveText("Runner ✓ 4 ✕ 1");
    await expect(runnerButton(page)).toHaveAccessibleName("Runner: Run: 4 passed · 1 failed");
    expect(await colour(runnerButton(page).getByText("✕ 1"))).toBe(await token(page, "--warning"));
    expect(await colour(runnerButton(page))).not.toBe(await token(page, "--warning"));
    const w = await width(runnerButton(page));
    expect(await width(fill(page, "passed"))).toBeCloseTo((w * 4) / 5, 0);
    expect(await width(fill(page, "failed"))).toBeCloseTo(w / 5, 0);
    await expect(runnerPanel(page)).toContainText("Run: 4 passed · 1 failed");
  });

  test("a Run stopped before any request finished reads ■ 0/m", async ({ page }) => {
    await openApp(page, "?download=slow");
    await runFile(page, "api", "pets.http");
    await expect(runnerButton(page)).toHaveText("Runner ▶ 0/3");
    await stop(page);
    await expect(runnerButton(page)).toHaveText("Runner ■ 0/3");
    await expect(runnerButton(page)).toHaveAccessibleName("Runner: Run stopped: 0/3");
    await expect(runnerPanel(page)).toContainText("Run stopped: 0/3");
  });

  test("clicking it opens and closes the Runner panel, wherever focus is, and aria-pressed follows", async ({ page }) => {
    await openApp(page);
    await openRequest(page, ["api", "pets.http"], "List pets");
    await runFile(page, "api", "pets.http");
    await expect(runnerButton(page)).toHaveText("Runner ✓ 3");
    await expect(runnerButton(page)).toHaveAttribute("aria-pressed", "true");

    await urlBar(page).click();
    await runnerButton(page).click();
    await expect(runnerPanel(page)).toHaveCount(0);
    await expect(runnerButton(page)).toHaveAttribute("aria-pressed", "false");

    await runnerButton(page).click();
    await expect(runnerPanel(page)).toBeVisible();
    await expect(runnerButton(page)).toHaveAttribute("aria-pressed", "true");
  });

  test("its name says what the Run is, and pointing at it shows the Run's preview", async ({ page }) => {
    await openApp(page);
    await runFile(page, "api", "pets.http");
    await expect(runnerButton(page)).toHaveText("Runner ✓ 3");
    // The Run opened the panel, which has no preview while open.
    await runnerButton(page).click();
    await expect(runnerPanel(page)).toBeHidden();
    await page.mouse.move(0, 300);
    await runnerButton(page).hover();
    await expect(runnerButton(page)).toHaveAccessibleName("Runner: Run: 3 passed");
    await expect(page.getByRole("group", { name: "Runner preview" })).toContainText("✓ 3");
  });

  test("an ended Run turns muted, its line dimmed, once the Runner panel has been shown, until the next Run", async ({ page }) => {
    await openApp(page, "?download=slow");
    const [text, quiet, muted] = [await token(page, "--text"), await token(page, "--text-2"), await token(page, "--muted")];
    /** The colours of the slot's name and of the Run's result after it. */
    const colours = async () => [await colour(runnerButton(page)), await colour(runnerButton(page).getByText(/^[▶✓]/))];
    const lineOpacity = () => progress(page).evaluate((e) => Number(getComputedStyle(e).opacity));
    await runFile(page, "api", "pets.http");
    await expect(runnerButton(page)).toHaveText("Runner ▶ 0/3");
    // Closed before it ends: its results haven't been seen.
    await runnerButton(page).click();
    await expect(runnerPanel(page)).toHaveCount(0);
    await page.mouse.move(0, 300);
    await expect(runnerButton(page)).toHaveText("Runner ✓ 3", { timeout: 10000 });
    expect(await colours()).toEqual([text, text]);
    expect(await lineOpacity()).toBe(1);

    await runnerButton(page).click();
    await expect(runnerPanel(page)).toBeVisible();
    // Its results are seen now. While the panel is open the slot is marked like any other's;
    // closed, it's as quiet as the other slots, its result muted.
    await page.mouse.move(0, 300);
    await expect.poll(lineOpacity).toBeLessThan(1);
    await expect.poll(colours).toEqual([text, text]);
    await runnerButton(page).click();
    await page.mouse.move(0, 300);
    await expect.poll(colours).toEqual([quiet, muted]);
    expect(await lineOpacity()).toBeLessThan(1);

    await runFile(page, "api", "pets.http");
    await expect(runnerButton(page)).toHaveText("Runner ▶ 0/3");
    await runnerButton(page).click();
    await expect(runnerPanel(page)).toHaveCount(0);
    await page.mouse.move(0, 300);
    await expect.poll(colours).toEqual([text, text]);
    expect(await lineOpacity()).toBe(1);
  });

  test("Clear in the Runner panel lets go of the ended Run, and the slot shows only its name again", async ({ page }) => {
    await openApp(page);
    await runFile(page, "api", "pets.http");
    await expect(runnerButton(page)).toHaveText("Runner ✓ 3");
    // A Run opens the Runner panel.
    await runnerPanel(page).getByRole("button", { name: "Clear", exact: true }).click();

    await expect(runnerButton(page)).toHaveText("Runner");
    await expect(runnerButton(page)).toHaveAccessibleName("Runner: no run yet");
    await expect(runnerPanel(page)).toContainText("Run a file or folder");
    await expect(runnerPanel(page).getByRole("button", { name: "Clear", exact: true })).toHaveCount(0);
  });

  test("there's no Clear while a Run is going: Stop first", async ({ page }) => {
    await openApp(page, "?download=slow");
    await runFile(page, "api", "pets.http");
    await expect(runnerButton(page)).toHaveText("Runner ▶ 0/3");
    await expect(runnerPanel(page).getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await expect(runnerPanel(page).getByRole("button", { name: "Clear", exact: true })).toHaveCount(0);
  });

  test("lasts until another workspace opens", async ({ page }) => {
    await openApp(page, "?recent=/work/api");
    await runFile(page, "api", "pets.http");
    await expect(runnerButton(page)).toHaveText("Runner ✓ 3");

    // The mock opens the demo workspace again for any recent path it doesn't know.
    await menuClick(page, "open-recent:/work/api");
    await expect(runnerButton(page)).toHaveText("Runner");
    await expect(runnerButton(page)).toHaveAccessibleName("Runner: no run yet");
  });
});

// #228, #235: the Scripts slot, always shown: a muted "Scripts trusted" or "Scripts ask", and "Scripts skipped",
// warning-toned, while the user's "Send without scripts" is in force for the open,
// untrusted workspace. Clicking it then asks again: "Trust this workspace" (stored like
// "Trust and run") clears it; "Keep skipping" or Cancel leave it. Reopening the
// workspace ends the skip. Otherwise (trusted, or not asked yet) it opens Settings at
// Trusted workspaces.
test.describe("Scripts skipped", () => {
  const trustSection = (page: Page) => settingsPage(page, "Trusted workspaces");
  const askAgain = (page: Page) => dialog(page, "Trust this workspace?");

  test("a muted Scripts ask before the user is asked, then Scripts skipped warning-toned after Send without scripts", async ({ page }) => {
    await openApp(page);
    await openHandler(page);
    await expect(scriptsItem(page)).toHaveText("Scripts ask");
    await expect.poll(() => colour(scriptsItem(page))).toBe(await token(page, "--muted"));

    await send(page);
    await trustPrompt(page).getByRole("button", { name: "Send without scripts" }).click();
    await expect(scriptsSkipped(page)).toHaveText("Scripts skipped");
    await expect.poll(() => colour(scriptsSkipped(page))).toBe(await token(page, "--warning"));

    await scriptsSkipped(page).hover();
    await expect(page.getByRole("tooltip")).toContainText("sends in this workspace skip their scripts");
    await expect(page.getByRole("tooltip")).toContainText("trust");
  });

  test("sits at the right end of the bar", async ({ page }) => {
    await openApp(page);
    const [item, bar] = [await box(scriptsItem(page)), await box(bottomBar(page))];
    expect(bar.x + bar.width - (item.x + item.width)).toBeLessThan(16);
  });

  test("a muted Scripts trusted in a trusted workspace", async ({ page }) => {
    await openApp(page, "?trusted=1");
    await openHandler(page);
    await send(page);
    await expect.poll(() => mockState(page, "sentSkipScripts")).toEqual([false]);
    await expect(scriptsItem(page)).toHaveText("Scripts trusted");
    await expect.poll(() => colour(scriptsItem(page))).toBe(await token(page, "--muted"));
  });

  for (const [state, query] of [
    ["trusted", "?trusted=1"],
    ["not asked yet", ""],
  ] as const) {
    test(`${state}, clicking it opens Settings with Trusted workspaces in view`, async ({ page }) => {
      await page.setViewportSize({ width: 1000, height: 400 });
      await openApp(page, query);
      await scriptsItem(page).hover();
      await expect(page.getByRole("tooltip")).toContainText("Trusted workspaces");
      await scriptsItem(page).click();
      await expect(trustSection(page)).toBeInViewport();
      if (query) await expect(trustSection(page).getByTestId("trusted-workspace")).toContainText("/demo");
      else await expect(trustSection(page)).toContainText("No workspace is trusted yet.");
    });
  }

  test("clicking it asks again; Keep skipping and Cancel leave it", async ({ page }) => {
    await openApp(page);
    await skipScripts(page);

    await scriptsSkipped(page).click();
    const prompt = askAgain(page);
    await expect(prompt).toContainText("/demo");
    for (const name of ["Cancel", "Keep skipping", "Trust this workspace"]) {
      await expect(prompt.getByRole("button", { name, exact: true })).toBeVisible();
    }
    await expect(prompt.getByRole("button", { name: "Keep skipping" })).toBeFocused();
    await prompt.getByRole("button", { name: "Keep skipping" }).click();
    await expect(prompt).toBeHidden();
    await expect(scriptsSkipped(page)).toBeVisible();

    await scriptsSkipped(page).click();
    await askAgain(page).getByRole("button", { name: "Cancel" }).click();
    await expect(askAgain(page)).toBeHidden();
    await expect(scriptsSkipped(page)).toBeVisible();
    expect((await mockState(page, "settings")).trustedWorkspaces).toEqual([]);
  });

  test("Trust this workspace removes it, lists the workspace in Settings, and the next send runs its script", async ({ page }) => {
    await openApp(page);
    await skipScripts(page);

    await scriptsSkipped(page).click();
    await askAgain(page).getByRole("button", { name: "Trust this workspace" }).click();
    await expect(askAgain(page)).toBeHidden();
    await expect(scriptsSkipped(page)).toHaveCount(0);
    await expect(scriptsItem(page)).toHaveText("Scripts trusted");
    expect((await mockState(page, "settings")).trustedWorkspaces).toEqual(["/demo"]);

    await openSettings(page);
    await showSettingsPage(page, "Trusted workspaces");
    await expect(dialog(page, "Settings").getByTestId("trusted-workspace")).toContainText("/demo");
    await dialog(page, "Settings").getByRole("button", { name: "Done" }).click();

    await send(page);
    await expect.poll(() => mockState(page, "sentSkipScripts")).toEqual([true, false]);
    await expect(trustPrompt(page)).toBeHidden();
  });

  test("reopening the workspace clears it", async ({ page }) => {
    await openApp(page, "?recent=/work/api");
    await skipScripts(page);
    await expect(scriptsSkipped(page)).toBeVisible();

    // The mock opens the demo workspace again for any recent path it doesn't know.
    await menuClick(page, "open-recent:/work/api");
    await expect(scriptsSkipped(page)).toHaveCount(0);
    await expect(scriptsItem(page)).toHaveText("Scripts ask");
    expect(await sentRequests(page)).toHaveLength(1);
  });
});

// #230: Portability, always shown at the left end of the right group, names the editors
// turned on in Settings → Portability, or "HttpDesk only" with both off. It opens Settings there.
const portabilityButton = (page: Page) => bottomBar(page).getByRole("button", { name: /^Portability/ });
const portabilitySection = (page: Page) => settingsPage(page, "Portability");

test.describe("Portability", () => {
  for (const [query, label] of [
    ["", "HttpDesk only"],
    ["?portability=vscode", "VS Code"],
    ["?portability=rider", "Rider"],
    ["?portability=vscode,rider", "VS Code · Rider"],
  ] as const) {
    test(`reads "${label}" for those editors`, async ({ page }) => {
      await openApp(page, query);
      await expect(portabilityButton(page)).toHaveText(label);
    });
  }

  test("follows Settings at once", async ({ page }) => {
    await openApp(page);
    await expect(portabilityButton(page)).toHaveText("HttpDesk only");
    await page.keyboard.press("Meta+Comma");
    await showSettingsPage(page, "Portability");
    const settings = dialog(page, "Settings");
    await settings.getByRole("switch", { name: "Rider" }).click();
    await expect(portabilityButton(page)).toHaveText("Rider");
    await settings.getByRole("switch", { name: "VS Code" }).click();
    await expect(portabilityButton(page)).toHaveText("VS Code · Rider");
    await settings.getByRole("switch", { name: "Rider" }).click();
    await expect(portabilityButton(page)).toHaveText("VS Code");
    await settings.getByRole("switch", { name: "VS Code" }).click();
    await expect(portabilityButton(page)).toHaveText("HttpDesk only");
  });

  test("clicking it opens Settings with the Portability section in view", async ({ page }) => {
    // Short enough that Settings must scroll to show the whole section, down to its last switch.
    await page.setViewportSize({ width: 1000, height: 360 });
    await openApp(page);
    await portabilityButton(page).click();
    await expect(portabilitySection(page)).toBeInViewport();
    await expect(portabilitySection(page).getByRole("switch", { name: "Show portability notes as warnings" })).toBeInViewport({ ratio: 1 });
  });

  test("is reachable by Tab, with a focus ring and its tooltip", async ({ page }) => {
    await openApp(page, "?portability=vscode");
    await tabTo(page, portabilityButton(page), 80);
    expect(await hasRing(portabilityButton(page))).toBe(true);
    await expect(page.getByRole("tooltip")).toContainText("Portability notes show for VS Code");
    await page.keyboard.press("Enter");
    await expect(portabilitySection(page)).toBeInViewport();
  });

  test("with both editors off, the tooltip says Portability notes are off", async ({ page }) => {
    await openApp(page);
    await portabilityButton(page).hover();
    await expect(page.getByRole("tooltip")).toContainText("Portability notes are off");
  });

  test("sits left of Scripts, and a longer label doesn't move or resize it", async ({ page }) => {
    await openApp(page);
    const scripts = await box(scriptsItem(page));
    const portability = await box(portabilityButton(page));
    expect(portability.x + portability.width).toBeLessThanOrEqual(scripts.x);

    await page.keyboard.press("Meta+Comma");
    await showSettingsPage(page, "Portability");
    await dialog(page, "Settings").getByRole("switch", { name: "VS Code" }).click();
    await dialog(page, "Settings").getByRole("switch", { name: "Rider" }).click();
    await expect(portabilityButton(page)).toHaveText("VS Code · Rider");
    expect(await box(scriptsItem(page))).toEqual(scripts);
    expect(await box(portabilityButton(page))).toEqual(portability);
  });

  test("stays the left end of the right group, left of History", async ({ page }) => {
    await openApp(page);
    const history = await box(historyItem(page));
    const portability = await box(portabilityButton(page));
    expect(portability.x + portability.width).toBeLessThanOrEqual(history.x);
  });
});

// #229, #235: the History slot, always shown: a muted "History on" while the History switch
// is on, "History off" in the text colour (a deliberate choice, not a warning) while
// it's off. It opens Settings at the History section.
test.describe("History off", () => {
  test("reads a muted History while the switch is on, History off while it's off", async ({ page }) => {
    await openApp(page);
    const [text, muted] = [await token(page, "--text"), await token(page, "--muted")];
    await expect(historyItem(page)).toHaveText("History on");
    await expect(historyOff(page)).toHaveCount(0);
    await expect.poll(() => colour(historyItem(page))).toBe(muted);

    await flipHistory(page);
    await expect(historyOff(page)).toHaveText("History off");
    await page.mouse.move(0, 300);
    await expect.poll(() => colour(historyOff(page))).toBe(text);

    await flipHistory(page);
    await expect(historyItem(page)).toHaveText("History on");
    await expect(historyOff(page)).toHaveCount(0);
  });

  test("with the switch on, clicking it opens Settings with the History section in view", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 500 });
    await openApp(page);
    await historyItem(page).click();
    await expect(historySwitch(page)).toBeInViewport();
    await expect(historySwitch(page)).toHaveAttribute("aria-checked", "true");
  });

  test("clicking it opens Settings with the History section in view", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 500 });
    await openApp(page);
    await flipHistory(page);

    await historyOff(page).click();
    await expect(historySwitch(page)).toBeInViewport();
    await expect(historySwitch(page)).toHaveAttribute("aria-checked", "false");
  });

  test("keyboard: reachable by Tab, with a focus ring and its tooltip", async ({ page }) => {
    await openApp(page);
    await flipHistory(page);

    await tabTo(page, historyOff(page), 80);
    expect(await hasRing(historyOff(page))).toBe(true);
    await expect(page.getByRole("tooltip")).toContainText("sends aren't recorded in History");
    await expect(page.getByRole("tooltip")).toContainText("open the setting");
    await page.keyboard.press("Enter");
    await expect(historySwitch(page)).toBeInViewport();
  });

  test("sits left of Scripts, and neither moves when the switch goes off", async ({ page }) => {
    await openApp(page);
    const before = { history: await box(historyItem(page)), scripts: await box(scriptsItem(page)) };
    expect(before.history.x + before.history.width).toBeLessThanOrEqual(before.scripts.x);

    await flipHistory(page);
    expect(await box(historyOff(page))).toEqual(before.history);
    expect(await box(scriptsItem(page))).toEqual(before.scripts);
  });
});

// #225, #235, #430: left to right, the panels' slots, then at the right end the file's
// facts, Portability, History and Scripts.
test("the items sit in the agreed order", async ({ page }) => {
  await openApp(page);
  await flipHistory(page);
  await skipScripts(page);
  await expect(fileFacts(page)).toHaveText(["LF", "UTF-8"]);

  const items = [...PANELS.map((panel) => slot(page, panel)), fileFacts(page).nth(0), fileFacts(page).nth(1), portabilityButton(page), historyOff(page), scriptsSkipped(page)];
  const boxes = await Promise.all(items.map(box));
  for (let i = 1; i < boxes.length; i++) expect(boxes[i - 1].x + boxes[i - 1].width).toBeLessThanOrEqual(boxes[i].x);
});

// #235, #430: Portability, History and Scripts have a permanent place of fixed width, and
// no slot but the Runner's own, the last, changes for a Run.
test("no item moves or resizes as the Run, History, Scripts and Portability change", async ({ page }) => {
  await openApp(page, "?status=404&download=slow");
  const items = [...PANELS.slice(0, -1).map((panel) => slot(page, panel)), portabilityButton(page), historyItem(page), scriptsItem(page)];
  const boxes = async () => [...(await Promise.all(items.map(box))), (await box(runnerButton(page))).x];
  await expect(scriptsItem(page)).toHaveText("Scripts ask");
  const before = await boxes();
  const unmoved = async (when: string) => expect(await boxes(), when).toEqual(before);

  await flipHistory(page);
  await expect(historyItem(page)).toHaveText("History off");
  await unmoved("History off");
  await flipHistory(page);
  await expect(historyItem(page)).toHaveText("History on");
  await unmoved("History on");

  await skipScripts(page);
  await expect(scriptsItem(page)).toHaveText("Scripts skipped");
  await unmoved("Scripts skipped");
  await scriptsItem(page).click();
  await dialog(page, "Trust this workspace?").getByRole("button", { name: "Trust this workspace" }).click();
  await expect(scriptsItem(page)).toHaveText("Scripts trusted");
  await unmoved("Scripts trusted");

  await page.keyboard.press("Meta+Comma");
  await showSettingsPage(page, "Portability");
  await dialog(page, "Settings").getByRole("switch", { name: "VS Code" }).click();
  await expect(portabilityButton(page)).toHaveText("VS Code");
  await dialog(page, "Settings").getByRole("switch", { name: "Rider" }).click();
  await expect(portabilityButton(page)).toHaveText("VS Code · Rider");
  await dialog(page, "Settings").getByRole("button", { name: "Done" }).click();
  await unmoved("Portability VS Code · Rider");

  await runFile(page, "api", "pets.http");
  await expect(runnerButton(page)).toHaveText("Runner ▶ 0/3");
  await unmoved("running");
  await expect(runnerButton(page)).toHaveText("Runner ✓ 3", { timeout: 10000 });
  await unmoved("ended");

  await runFile(page, "samples", "jetbrains.http");
  await expect(runnerButton(page)).toHaveAccessibleName("Runner: Run 2/5 · 1 failed", { timeout: 8000 });
  await runnerPanel(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(runnerButton(page)).toHaveText("Runner ■ 2/5 ✕ 1");
  await unmoved("stopped with failures");
});

test("where the content area is narrow the file's facts give way first, then the right end, and no slot does", async ({ page }) => {
  await openApp(page, "?problems=1");
  await page.setViewportSize({ width: 960, height: 600 });
  // The longest facts a file can have.
  await writeFileText(page, PETS, `\uFEFF${pets("\r\n").replace("pets\r\n", "pets\n")}`);
  await page.reload();
  await treeItem(page, "api").click();
  await treeMenu(page, "pets.http", "View file as text");
  await expect(fileFacts(page)).toHaveText(["Ln 1, Col 1", "Mixed", "UTF-8 BOM"]);

  const barAt = async () => (await box(bottomBar(page))).x;
  const places = async () => {
    const x = await barAt();
    return (await slotBoxes(page)).map((b) => ({ x: b.x - x, width: b.width }));
  };
  const slotsEnd = async () => {
    const { x, width } = await box(runnerButton(page));
    return x + width;
  };
  const before = await places();
  const facts = await box(fileGroup(page));
  expect(facts.x).toBeGreaterThanOrEqual(await slotsEnd());
  expect(facts.x + facts.width).toBeLessThanOrEqual((await box(portabilityButton(page))).x);

  // The widest sidebar in the smallest window.
  await page.getByRole("separator", { name: "Resize sidebar" }).focus();
  await page.keyboard.press("End");
  await expect.poll(barAt).toBeGreaterThan(500);
  expect(await places()).toEqual(before);
  // The right end is cut off from its left: Scripts stays, inside the window.
  expect((await box(bottomBar(page).locator(".workspace"))).x).toBeGreaterThanOrEqual(await slotsEnd());
  const scripts = await box(scriptsItem(page));
  expect(scripts.x + scripts.width).toBeLessThanOrEqual(960);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(960);
});

test("before any Run, View → Show Runner opens the panel, and its slot follows", async ({ page }) => {
  await openApp(page);
  await menuClick(page, "toggle-runner");
  await expect(runnerPanel(page)).toBeVisible();
  await expect(runnerButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(runnerButton(page)).toHaveText("Runner");
});

test("the Runner slot shows its whole text, in tabular numerals", async ({ page }) => {
  await openApp(page);
  await runFile(page, "api", "pets.http");
  await expect(runnerButton(page)).toHaveText("Runner ✓ 3");
  expect(await runnerButton(page).evaluate((e) => getComputedStyle(e).fontVariantNumeric)).toBe("tabular-nums");
  expect(await runnerButton(page).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
});

// Each of the right group's labels sits centred in its button, so its hover box is even on both sides.
test("each of the right group's labels is centred in its button", async ({ page }) => {
  await openApp(page);
  const items = [
    bottomBar(page).getByRole("button", { name: /^Portability/ }),
    historyItem(page),
    scriptsItem(page),
  ];
  for (const item of items) {
    const [text, outer] = await item.evaluate((el) => {
      const shown = el.querySelector(".shown")!;
      const range = document.createRange();
      range.selectNodeContents(shown);
      const t = range.getBoundingClientRect();
      const o = el.querySelector(".slot")?.getBoundingClientRect() ?? el.getBoundingClientRect();
      return [t.left + t.width / 2, o.left + o.width / 2];
    });
    expect(Math.abs(text - outer)).toBeLessThanOrEqual(1);
  }
});

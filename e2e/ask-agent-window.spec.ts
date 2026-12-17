// #372 (ADR-0018): the Ask agent prompt adapts to the window. With Terminal access off or
// unavailable the agent can't run `httpdesk response`, so the popover says so, links to the
// setting, and the prompt points at the file instead. In a workspace whose AGENTS.md doesn't
// hold the Agent instructions block, the prompt starts with the Agent instructions text.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, menuClick, openApp, openRequest, showSettingsPage, treeItem, treeMenu, urlBar, userSends } from "./helpers";
import { tabs as terminalTabs } from "./terminalTabs";
import { AGENT_INSTRUCTIONS, agentStarts, ask, askAgent, askAgentAboutResponse, askAgentButton, hasAgentInstructions, told } from "./askAgent";

const ACCESS = "Let programs in Terminals use HttpDesk";

/** List pets, sent, with the mock's 500. */
async function sent(page: Page): Promise<void> {
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);
  await expect(page.locator(".statusbar")).toContainText("500");
}

/** Turns "Let programs in Terminals use HttpDesk" off in Settings → General. */
async function turnAccessOff(page: Page): Promise<void> {
  await page.keyboard.press("Meta+,");
  const general = await showSettingsPage(page, "General");
  await general.getByRole("switch", { name: ACCESS }).click();
  await expect(general.getByRole("switch", { name: ACCESS })).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog(page, "Settings")).toHaveCount(0);
}

/** The shell couldn't open its socket for Terminals, though the switch is on. */
function accessUnavailable(page: Page): Promise<void> {
  return page.evaluate(() => {
    (window as unknown as { __mock: { terminalAccessProblem: string | null } }).__mock.terminalAccessProblem = "the socket's path is too long";
  });
}

const FILE_ONLY = "In HttpDesk, `api/pets.http#List pets` got `500 Internal Server Error` with environment `local`. Read it in `api/pets.http`.";

const warning = (page: Page) => askAgent(page).getByRole("status").filter({ hasText: "can read files but not responses" });

for (const [why, setUp] of [
  ["off", turnAccessOff],
  ["unavailable", accessUnavailable],
] as const) {
  test(`with Terminal access ${why}, the popover says the agent can't read responses, links to the setting, and the prompt points at the file`, async ({ page }) => {
    await openApp(page, "?status=500");
    await hasAgentInstructions(page);
    await setUp(page);
    await sent(page);

    await askAgentAboutResponse(page);

    await expect(warning(page)).toBeVisible();
    await expect(await told(page)).toHaveText(FILE_ONLY);
    await page.keyboard.press("Enter");
    await expect(terminalTabs(page)).toHaveCount(1);
    const [{ prompt }] = await agentStarts(page);
    expect(prompt).toBe(`${FILE_ONLY} Find out why and suggest a fix.`);
    expect(prompt).not.toContain("httpdesk response");
  });
}

test("the warning's link opens Settings → General at Terminal access", async ({ page }) => {
  await openApp(page, "?status=500");
  await turnAccessOff(page);
  await sent(page);
  await askAgentAboutResponse(page);

  await warning(page).getByRole("button", { name: ACCESS }).click();

  await expect(askAgent(page)).toHaveCount(0);
  const general = dialog(page, "Settings").getByRole("tabpanel", { name: "General" });
  await expect(general.getByRole("switch", { name: ACCESS })).not.toBeChecked();
  expect(await agentStarts(page)).toEqual([]);
});

test("with Terminal access on, there's no warning and the prompt names `httpdesk response`", async ({ page }) => {
  await openApp(page, "?status=500");
  await hasAgentInstructions(page);
  await sent(page);
  await askAgentAboutResponse(page);

  await expect(warning(page)).toHaveCount(0);
  await expect(await told(page)).toContainText("Run `httpdesk response 'api/pets.http#List pets'` to see the exchange.");
});

/** Each place Ask agent is offered: opens the app there and the popover about it. */
const PLACES: [string, (page: Page, before?: (page: Page) => Promise<void>) => Promise<void>][] = [
  [
    "a response",
    async (page, before) => {
      await openApp(page, "?status=500");
      await before?.(page);
      await sent(page);
      await askAgentAboutResponse(page);
    },
  ],
  [
    "a failed send",
    async (page, before) => {
      await openApp(page, "?sendError=refused");
      await before?.(page);
      await openRequest(page, ["api", "pets.http"], "List pets");
      await userSends(page);
      await askAgentButton(page).click();
      await expect(askAgent(page)).toBeVisible();
    },
  ],
  [
    "a response with a failed test",
    async (page, before) => {
      await openApp(page, "?trusted=1");
      await before?.(page);
      await openRequest(page, ["samples", "jetbrains.http"], "Post with JSON body");
      await userSends(page);
      await askAgentButton(page).click();
      await expect(askAgent(page)).toBeVisible();
    },
  ],
  [
    "a problem",
    async (page, before) => {
      await openApp(page, "?problems=1");
      await before?.(page);
      await menuClick(page, "toggle-problems");
      await askAgentAboutProblem(page, problem(page, "problems/upload.http", "Line 5"));
    },
  ],
  [
    "a request",
    async (page, before) => {
      await openApp(page);
      await before?.(page);
      await treeItem(page, "api").click();
      await treeItem(page, "pets.http").click();
      await treeMenu(page, "List pets", "Ask agent about this request…");
      await expect(askAgent(page)).toBeVisible();
    },
  ],
];

/** The PLACES entry named `name`: opens the app there and the popover about it. */
const askAboutPlace = (name: string) => PLACES.find(([place]) => place === name)![1];

const problem = (page: Page, file: string, text: string) =>
  page.getByRole("region", { name: "Problems" }).getByRole("group", { name: file }).getByRole("listitem").filter({ hasText: text });

async function askAgentAboutProblem(page: Page, entry: Locator): Promise<void> {
  await entry.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ask agent…" }).click();
  await expect(askAgent(page)).toBeVisible();
}

test("with Terminal access off, a problem in a file with unsaved edits is pointed at `httpdesk check`, as `problems` needs the window, and the file left alone", async ({ page }) => {
  await openApp(page);
  await hasAgentInstructions(page);
  await turnAccessOff(page);
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("/{{nowhere}}");
  await menuClick(page, "toggle-problems");
  const entry = problem(page, "api/pets.http", "{{nowhere}} is undefined");
  await expect(entry).toContainText("Line 15");

  await askAgentAboutProblem(page, entry);

  await expect(warning(page)).toBeVisible();
  await expect(await told(page)).toHaveText(
    "In HttpDesk, `api/pets.http` line 15 has a problem, `undefined-variable`. Run `httpdesk check 'api/pets.http'` to see it. The user has unsaved edits to this file in HttpDesk; don't edit it until they save.",
  );
});

test("with Terminal access off, a problem in a saved file is still pointed at `httpdesk check`", async ({ page }) => {
  await askAboutPlace("a problem")(page, async (page) => {
    await hasAgentInstructions(page);
    await turnAccessOff(page);
  });

  await expect(warning(page)).toBeVisible();
  await expect(await told(page)).toHaveText("In HttpDesk, `problems/upload.http` line 5 has a problem, `missing-file`. Run `httpdesk check 'problems/upload.http'` to see it.");
});

test("with Terminal access off, a request is asked about as with it on: its prompt needs nothing of the window", async ({ page }) => {
  await askAboutPlace("a request")(page, async (page) => {
    await hasAgentInstructions(page);
    await turnAccessOff(page);
  });

  await expect(await told(page)).toHaveText("In HttpDesk, I'm looking at `api/pets.http#List pets` with environment `local`.");
});

for (const [place, askAbout] of PLACES) {
  test(`asked about ${place} in a workspace without the Agent instructions block, the prompt starts with the Agent instructions text`, async ({ page }) => {
    await askAbout(page);

    const context = await (await told(page)).textContent();
    // Folded away at first, inside what it's told: they're the same text every time.
    const fold = askAgent(page).getByRole("button", { name: /Agent instructions/ });
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await expect(askAgent(page).getByRole("group", { name: "Agent instructions" })).toHaveCount(0);
    await fold.click();
    await expect(askAgent(page).getByRole("group", { name: "Agent instructions" })).toHaveText(AGENT_INSTRUCTIONS);
    const theAsk = await ask(page).inputValue();
    await ask(page).press("Enter");

    await expect(terminalTabs(page)).toHaveCount(1);
    const [{ prompt }] = await agentStarts(page);
    expect(prompt).toBe([AGENT_INSTRUCTIONS, context, theAsk].filter(Boolean).join(" "));
  });

  test(`asked about ${place} in a workspace with the block, the Agent instructions are left out`, async ({ page }) => {
    await askAbout(page, hasAgentInstructions);

    await told(page);
    await expect(askAgent(page).getByRole("button", { name: /Agent instructions/ })).toHaveCount(0);
    await page.keyboard.press("Enter");

    await expect(terminalTabs(page)).toHaveCount(1);
    const [{ prompt }] = await agentStarts(page);
    expect(prompt?.startsWith("In HttpDesk, ")).toBe(true);
    expect(prompt).not.toContain("httpdesk guide");
  });
}

test("the prompt about a response in a workspace without the block, as typed", async ({ page }) => {
  await askAboutPlace("a response")(page);
  await page.keyboard.press("Enter");

  await expect(terminalTabs(page)).toHaveCount(1);
  const [{ prompt }] = await agentStarts(page);
  expect(prompt).toBe(
    `${AGENT_INSTRUCTIONS} In HttpDesk, \`api/pets.http#List pets\` got \`500 Internal Server Error\` with environment \`local\`. Run \`httpdesk response 'api/pets.http#List pets'\` to see the exchange. Find out why and suggest a fix.`,
  );
});

test("with Terminal access off, a failed send points the agent at the file, without the error", async ({ page }) => {
  await askAboutPlace("a failed send")(page, async (page) => {
    await hasAgentInstructions(page);
    await turnAccessOff(page);
  });

  await expect(warning(page)).toBeVisible();
  await expect(await told(page)).toHaveText("In HttpDesk, sending `api/pets.http#List pets` failed with environment `local`. Read it in `api/pets.http`.");
});

test("with Terminal access off, failed tests are still counted", async ({ page }) => {
  await askAboutPlace("a response with a failed test")(page, async (page) => {
    await hasAgentInstructions(page);
    await turnAccessOff(page);
  });

  await expect(await told(page)).toHaveText(
    "In HttpDesk, `samples/jetbrains.http#Post with JSON body` got `201 Created` with environment `local` and 1 of 1 tests failed. Read it in `samples/jetbrains.http`.",
  );
});

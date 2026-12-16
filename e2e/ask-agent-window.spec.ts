// #372 (ADR-0018): the Ask agent prompt adapts to the window. With Terminal access off or
// unavailable the agent can't run `httpdesk response`, so the popover says so, links to the
// setting, and the prompt points at the file instead. In a workspace whose AGENTS.md doesn't
// hold the Agent instructions block, the prompt starts with the Agent instructions text.
import { expect, test, type Page } from "@playwright/test";
import { dialog, openApp, openRequest, showSettingsPage, userSends } from "./helpers";
import { tabs as terminalTabs } from "./terminalTabs";
import { AGENT_INSTRUCTIONS, agentStarts, askAgent, askAgentAboutResponse, hasAgentInstructions, told } from "./askAgent";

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
    await expect(told(page)).toHaveText(FILE_ONLY);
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
  await expect(told(page)).toContainText("Run `httpdesk response 'api/pets.http#List pets'` to see the exchange.");
});

test("in a workspace without the Agent instructions block, the prompt starts with the Agent instructions text", async ({ page }) => {
  await openApp(page, "?status=500");
  await sent(page);
  await askAgentAboutResponse(page);

  await expect(askAgent(page).getByRole("group", { name: "Agent instructions" })).toHaveText(AGENT_INSTRUCTIONS);
  await page.keyboard.press("Enter");

  await expect(terminalTabs(page)).toHaveCount(1);
  const [{ prompt }] = await agentStarts(page);
  expect(prompt).toBe(
    `${AGENT_INSTRUCTIONS} In HttpDesk, \`api/pets.http#List pets\` got \`500 Internal Server Error\` with environment \`local\`. Run \`httpdesk response 'api/pets.http#List pets'\` to see the exchange. Find out why and suggest a fix.`,
  );
});

test("in a workspace with the block, the Agent instructions are left out", async ({ page }) => {
  await openApp(page, "?status=500");
  await hasAgentInstructions(page);
  await sent(page);
  await askAgentAboutResponse(page);

  await expect(askAgent(page).getByRole("group", { name: "Agent instructions" })).toHaveCount(0);
  await page.keyboard.press("Enter");

  await expect(terminalTabs(page)).toHaveCount(1);
  const [{ prompt }] = await agentStarts(page);
  expect(prompt.startsWith("In HttpDesk, ")).toBe(true);
  expect(prompt).not.toContain("httpdesk guide");
});

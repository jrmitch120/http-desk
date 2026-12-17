// Shared helpers for the Ask agent tests (ADR-0018; ask-agent.spec.ts and the specs of
// each place Ask agent is offered). The mock backend (src/dev/mock.ts) records every
// Terminal it was asked to start for an agent: `agentStarts`.
import { expect, type Locator, type Page } from "@playwright/test";
import { dialog, mockState } from "./helpers";

/** What Ask agent tells the agent about List pets' response under `?status=500`, in the demo workspace's `local` environment. */
export const PETS_RESPONSE_500 =
  "In HttpDesk, `api/pets.http#List pets` got `500 Internal Server Error` with environment `local`. Run `httpdesk response 'api/pets.http#List pets'` to see the exchange.";

/** The mock's query for a user who has chosen Claude Code as their Agent command (`openApp(page, CLAUDE_CHOSEN)`). */
export const CLAUDE_CHOSEN = `?agent=${encodeURIComponent("claude {prompt}")}`;

/** The Ask agent popover. */
export function askAgent(page: Page): Locator {
  return dialog(page, "Ask agent");
}

/** What the popover says the agent will be told, read-only: shown first with "See what it's told". */
export async function told(page: Page): Promise<Locator> {
  const see = askAgent(page).getByRole("button", { name: "See what it's told" });
  if (await see.isVisible()) await see.click();
  return askAgent(page).getByRole("group", { name: "What the agent is told" });
}

/** The popover's primary button, named for the agent it starts ("Ask Claude Code"; "Ask agent" for a Custom one). */
export function startButton(page: Page): Locator {
  return askAgent(page).getByRole("button", { name: /^Ask (agent|Claude Code|Codex|Gemini CLI|GitHub Copilot CLI)$/ });
}

/** Picks `item` ("Codex", "Custom…", "Agent settings…") in the menu of the popover's ▾. */
export async function pickInAgentMenu(page: Page, item: string): Promise<void> {
  await askAgent(page).getByRole("button", { name: "Choose the agent" }).click();
  await page.getByRole("menu", { name: "Agent" }).getByRole("menuitem", { name: item }).or(page.getByRole("menu", { name: "Agent" }).getByRole("menuitemradio", { name: item })).click();
}

/** The popover's editable ask. */
export function ask(page: Page): Locator {
  return askAgent(page).getByRole("textbox", { name: "What do you want done?" });
}

/** Each Terminal the shell was asked to start for an agent (`terminal_start_agent`), in order: where, the Agent command and the prompt. */
export function agentStarts(page: Page): Promise<{ cwd: string; command: string; prompt: string | null }[]> {
  return mockState(page, "agentStarts");
}

/** The response view's Ask agent button. */
export const askAgentButton = (page: Page) => page.locator(".statusbar").getByRole("button", { name: "Ask agent" });

/** Clicks the Ask agent button of the response the active tab shows, and waits for the popover. */
export async function askAgentAboutResponse(page: Page): Promise<void> {
  await askAgentButton(page).click();
  await expect(askAgent(page)).toBeVisible();
}

/** The Agent instructions text (`agent_instructions::TEXT`): what a prompt starts with in a workspace without the block. */
export const AGENT_INSTRUCTIONS =
  "This folder is an HttpDesk collection. Before editing `.http`, `.rest` or `http-client*.env.json` files, run `httpdesk guide` and follow it; run `httpdesk check` before you finish. `httpdesk` is on PATH in HttpDesk's Terminals; elsewhere, ask the user where HttpDesk's `httpdesk` program is.";

/** The workspace folder's AGENTS.md holds the Agent instructions block from now on (the mock's plan has nothing to write). */
export function hasAgentInstructions(page: Page): Promise<void> {
  return page.evaluate(() => {
    (window as unknown as { __mock: { agentInstructionsPlan: unknown } }).__mock.agentInstructionsPlan = { files: [] };
  });
}

/** Selects environment `env` in the toolbar's picker. */
export async function selectEnvironment(page: Page, env: string): Promise<void> {
  await page.getByRole("combobox", { name: "Active environment" }).click();
  await page
    .getByRole("listbox", { name: "Active environment" })
    .getByRole("option")
    .filter({ hasText: new RegExp(`^${env}`) })
    .click();
}

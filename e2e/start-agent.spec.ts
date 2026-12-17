// Start Agent (ADR-0018): the user's agent in a new Terminal with no prompt — from the View
// menu, ⌘⇧A (Ctrl+Shift+A on Windows and Linux) and the Terminal's right-click menu. The
// shell types the Agent command with its {prompt} left out. The mock records what it started.
import { expect, test } from "@playwright/test";
import { menuClick, mockState, openApp } from "./helpers";
import { input as terminalInput, panel as terminalPanel, tabs as terminalTabs } from "./terminalTabs";
import { agentStarts, CLAUDE_CHOSEN } from "./askAgent";

test("⌘⇧A opens a new Terminal, focused, with the chosen agent started and asked nothing", async ({ page }) => {
  await openApp(page, CLAUDE_CHOSEN);

  await page.keyboard.press("Meta+Shift+A");

  await expect(terminalTabs(page)).toHaveCount(1);
  await expect(terminalInput(page)).toBeFocused();
  expect(await agentStarts(page)).toEqual([{ cwd: "/demo", command: "claude {prompt}", prompt: "" }]);
});

test("View → Start Agent starts another beside the Terminals already open", async ({ page }) => {
  await openApp(page, CLAUDE_CHOSEN);
  await page.keyboard.press("Control+`");
  await expect(terminalTabs(page)).toHaveCount(1);

  await menuClick(page, "start-agent");

  await expect(terminalTabs(page)).toHaveCount(2);
  await expect(terminalTabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  expect(await agentStarts(page)).toEqual([{ cwd: "/demo", command: "claude {prompt}", prompt: "" }]);
});

test("the Terminal's right-click menu starts the agent by its name", async ({ page }) => {
  await openApp(page, CLAUDE_CHOSEN);
  await page.keyboard.press("Control+`");
  await expect(terminalTabs(page)).toHaveCount(1);

  await terminalPanel(page).locator(".xterm-screen").click({ button: "right", position: { x: 120, y: 30 } });
  await page.getByRole("menu").getByRole("menuitem", { name: "Start Claude Code" }).click();

  await expect(terminalTabs(page)).toHaveCount(2);
  expect(await agentStarts(page)).toHaveLength(1);
});

test("with no agent chosen, Start Agent opens Settings at the Agent command and starts nothing", async ({ page }) => {
  await openApp(page);

  await page.keyboard.press("Meta+Shift+A");

  await expect(page.getByRole("combobox", { name: "Agent command" })).toBeFocused();
  expect(await agentStarts(page)).toEqual([]);
  expect(await mockState(page, "terminals")).toEqual([]);
});

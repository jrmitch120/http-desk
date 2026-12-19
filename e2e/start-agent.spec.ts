// Start Agent (ADR-0018): the user's agent in a new Terminal with no prompt — from the View
// menu, ⌘⇧A (Ctrl+Shift+A on Windows and Linux) and the Terminal's right-click menu. The
// shell types the Agent command without its prompt (`withoutPrompt`). The mock records what
// it was asked to start, and shows the line it would type.
import { expect, test } from "@playwright/test";
import { menuClick, mockState, openApp, terminalText } from "./helpers";
import { input as terminalInput, panel as terminalPanel, tabs as terminalTabs } from "./terminalTabs";
import { agentStarts, CLAUDE_CHOSEN } from "./askAgent";

const chosen = (command: string) => `agent=${encodeURIComponent(command)}`;

test("⌘⇧A opens a new Terminal, focused, with the chosen agent started and asked nothing", async ({ page }) => {
  await openApp(page, CLAUDE_CHOSEN);

  await page.keyboard.press("Meta+Shift+A");

  await expect(terminalTabs(page)).toHaveCount(1);
  await expect(terminalInput(page)).toBeFocused();
  expect(await agentStarts(page)).toEqual([{ cwd: "/demo", command: "claude {prompt}", prompt: null }]);
  await expect.poll(() => terminalText(page)).toContain("$ claude");
});

for (const platform of ["windows", "linux"]) {
  test(`on ${platform}, Ctrl+Shift+A starts the agent, also with focus in a Terminal`, async ({ page }) => {
    await openApp(page, `?platform=${platform}&${chosen("gemini -i {prompt}")}`);

    await page.keyboard.press("Control+Shift+A");
    await expect(terminalTabs(page)).toHaveCount(1);
    await expect(terminalInput(page)).toBeFocused();
    // The option that takes the prompt goes with it: `gemini -i` alone would want a value.
    await expect.poll(() => terminalText(page)).toContain("$ gemini");
    await expect.poll(() => terminalText(page)).not.toContain("-i");

    // Ctrl+Shift combos are the app's in a focused Terminal, so the shell gets nothing.
    await page.keyboard.press("Control+Shift+A");
    await expect(terminalTabs(page)).toHaveCount(2);
    expect(await agentStarts(page)).toHaveLength(2);
  });
}

test("on macOS, ⌘⇧A in a focused Terminal starts another", async ({ page }) => {
  await openApp(page, CLAUDE_CHOSEN);
  await page.keyboard.press("Control+`");
  await expect(terminalInput(page)).toBeFocused();

  await page.keyboard.press("Meta+Shift+A");

  await expect(terminalTabs(page)).toHaveCount(2);
  expect(await agentStarts(page)).toHaveLength(1);
});

test("View → Start Agent starts another beside the Terminals already open", async ({ page }) => {
  await openApp(page, CLAUDE_CHOSEN);
  await page.keyboard.press("Control+`");
  await expect(terminalTabs(page)).toHaveCount(1);

  await menuClick(page, "start-agent");

  await expect(terminalTabs(page)).toHaveCount(2);
  await expect(terminalTabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  expect(await agentStarts(page)).toEqual([{ cwd: "/demo", command: "claude {prompt}", prompt: null }]);
});

test("the Terminal's right-click menu has Start Agent", async ({ page }) => {
  await openApp(page, CLAUDE_CHOSEN);
  await page.keyboard.press("Control+`");
  await expect(terminalTabs(page)).toHaveCount(1);

  await terminalPanel(page).locator(".xterm-screen").click({ button: "right", position: { x: 120, y: 30 } });
  await page.getByRole("menu").getByRole("menuitem", { name: "Start Agent" }).click();

  await expect(terminalTabs(page)).toHaveCount(2);
  expect(await agentStarts(page)).toHaveLength(1);
});

test("a Custom command's option that takes the prompt is left out with it", async ({ page }) => {
  await openApp(page, `?${chosen("aider --message {prompt} --yes")}`);

  await page.keyboard.press("Meta+Shift+A");

  await expect.poll(() => terminalText(page)).toContain("$ aider --yes");
});

test("with no agent chosen, Start Agent starts Claude Code and keeps it as the Agent command", async ({ page }) => {
  await openApp(page);

  await page.keyboard.press("Meta+Shift+A");

  await expect(terminalTabs(page)).toHaveCount(1);
  await expect(terminalInput(page)).toBeFocused();
  expect(await agentStarts(page)).toEqual([{ cwd: "/demo", command: "claude {prompt}", prompt: null }]);
  await expect.poll(() => terminalText(page)).toContain("$ claude");
  await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
  await expect.poll(async () => (await mockState(page, "settings")).agentCommand).toBe("claude {prompt}");
});

test("with no agent chosen, View → Start Agent starts Claude Code too", async ({ page }) => {
  await openApp(page, "?platform=linux");

  await menuClick(page, "start-agent");

  await expect(terminalTabs(page)).toHaveCount(1);
  expect(await agentStarts(page)).toEqual([{ cwd: "/demo", command: "claude {prompt}", prompt: null }]);
});

// The Ask agent popover keeps still while the user works in it (docs/controls.md "Stable
// layout"): picking another agent renames the primary button without moving Cancel, the
// Custom field opens under the ask, and "show" unfolds the Agent instructions under itself.
import { expect, test, type Locator } from "@playwright/test";
import { dialogSettled, openApp, openRequest, userSends } from "./helpers";
import { ask, askAgent, askAgentAboutResponse, CLAUDE_CHOSEN, pickInAgentMenu, startButton, told } from "./askAgent";

const box = async (l: Locator) => (await l.boundingBox())!;

test.beforeEach(async ({ page }) => {
  await openApp(page, CLAUDE_CHOSEN);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);
  await expect(page.locator(".statusbar")).toContainText("200");
  await askAgentAboutResponse(page);
  await dialogSettled(askAgent(page));
});

test("picking another agent renames the button but moves nothing beside it", async ({ page }) => {
  const cancel = askAgent(page).getByRole("button", { name: "Cancel" });
  const chevron = askAgent(page).getByRole("button", { name: "Choose the agent" });
  const before = [await box(cancel), await box(startButton(page)), await box(chevron)];

  for (const [item, label] of [["Codex", "Ask Codex"], ["GitHub Copilot CLI", "Ask GitHub Copilot CLI"]]) {
    await pickInAgentMenu(page, item);
    await expect(startButton(page)).toHaveAccessibleName(label);
    expect([await box(cancel), await box(startButton(page)), await box(chevron)]).toEqual(before);
  }
  // A Custom command of the user's own: "Ask agent". Its field pushes the footer down (a
  // top-anchored dialog may grow downward), but nothing in the footer moves sideways.
  await pickInAgentMenu(page, "Custom…");
  await askAgent(page).getByRole("textbox", { name: "Custom Agent command" }).fill("my-agent {prompt}");
  await expect(startButton(page)).toHaveAccessibleName("Ask agent");
  const across = (b: { x: number; width: number }) => [b.x, b.width];
  expect([across(await box(cancel)), across(await box(startButton(page))), across(await box(chevron))]).toEqual(before.map(across));
});

test("the Custom field opens under the ask, which stays where it was", async ({ page }) => {
  const before = await box(ask(page));

  await pickInAgentMenu(page, "Custom…");

  const custom = askAgent(page).getByRole("textbox", { name: "Custom Agent command" });
  await expect(custom).toBeFocused();
  expect(await box(ask(page))).toEqual(before);
  expect((await box(custom)).y).toBeGreaterThan(before.y + before.height);
});

test("the Agent instructions unfold under the link that shows them, which stays put", async ({ page }) => {
  await told(page);
  const show = askAgent(page).getByRole("button", { name: "Show the Agent instructions" });
  const before = await box(show);

  await show.click();

  // "hide" is narrower than "show"; it starts where "show" did.
  const hide = askAgent(page).getByRole("button", { name: "Hide the Agent instructions" });
  const after = await box(hide);
  expect([after.x, after.y]).toEqual([before.x, before.y]);
  const instructions = askAgent(page).getByRole("group", { name: "Agent instructions" });
  await expect(instructions).toBeVisible();
  expect((await box(instructions)).y).toBeGreaterThan(before.y);
});

// #370 (ADR-0018): Ask agent from a problem's menu in the Problems panel. The prompt names
// the file, the line and the problem's code, and the `httpdesk` command that shows it:
// `check <file>` when the file is as saved, `problems` when it has unsaved edits (only the
// window has that text). The problem's message is never in it.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { menuClick, openApp, openRequest, urlBar } from "./helpers";
import { agentStarts, ask, askAgent, hasAgentInstructions, told } from "./askAgent";
import { tabs as terminalTabs } from "./terminalTabs";

const panel = (page: Page) => page.getByRole("region", { name: "Problems" });
const entry = (page: Page, file: string, text: string) => panel(page).getByRole("group", { name: file }).getByRole("listitem").filter({ hasText: text });

/** Opens `problem`'s menu and picks Ask agent…, then waits for the popover. */
async function askAgentAboutProblem(page: Page, problem: Locator): Promise<void> {
  await problem.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ask agent…" }).click();
  await expect(askAgent(page)).toBeVisible();
}

test("Ask agent in a problem's menu names the file, line and code and `httpdesk check`, not the message", async ({ page }) => {
  await openApp(page, "?problems=1");
  await hasAgentInstructions(page);
  await menuClick(page, "toggle-problems");
  const missing = entry(page, "problems/upload.http", "Line 5");
  await expect(missing).toContainText("./missing.json");

  await askAgentAboutProblem(page, missing);

  await expect(await told(page)).toHaveText("In HttpDesk, `problems/upload.http` line 5 has a problem, `missing-file`. Run `httpdesk check 'problems/upload.http'` to see it.");
  await expect(ask(page)).toHaveValue("Fix this.");
  await page.keyboard.press("Enter");

  await expect(terminalTabs(page)).toHaveCount(1);
  const [{ prompt }] = await agentStarts(page);
  expect(prompt).toBe("In HttpDesk, `problems/upload.http` line 5 has a problem, `missing-file`. Run `httpdesk check 'problems/upload.http'` to see it. Fix this.");
  expect(prompt).not.toContain("missing.json");
});

test("with unsaved edits in the file, the prompt names `httpdesk problems`, which reads the window's text, and tells the agent not to edit the file until they are saved", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("/{{nowhere}}");
  await menuClick(page, "toggle-problems");
  const undefinedVariable = entry(page, "api/pets.http", "{{nowhere}} is undefined");
  await expect(undefinedVariable).toContainText("Line 15");

  await askAgentAboutProblem(page, undefinedVariable);

  await expect(await told(page)).toHaveText(
    "In HttpDesk, `api/pets.http` line 15 has a problem, `undefined-variable`. Run `httpdesk problems` to see it. The user has unsaved edits to this file in HttpDesk; don't edit it until they save.",
  );
  await expect(await told(page)).not.toContainText("nowhere");
  await expect(askAgent(page).getByRole("status")).toHaveText("api/pets.http has unsaved edits. Save it first so the agent sees them.");
});

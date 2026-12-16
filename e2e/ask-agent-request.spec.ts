// #371 (ADR-0018): Ask agent about a request, from its menu in the Explorer and on its
// tab, and from Request → Ask Agent… (a menu command), which asks about the tab's
// response when it has one. The prompt names the request and the environment; with
// unsaved edits it also tells the agent to leave the file alone until they are saved.
import { expect, test } from "@playwright/test";
import { activeTab, menuClick, menuItem, openApp, openRequest, treeItem, treeMenu, urlBar, userSends } from "./helpers";
import { agentStarts, ask, askAgent, hasAgentInstructions, PETS_RESPONSE_500, selectEnvironment, told } from "./askAgent";

/** What Ask agent tells the agent about List pets, in the demo workspace's `local` environment. */
const PETS_REQUEST = "In HttpDesk, I'm looking at `api/pets.http#List pets` with environment `local`.";

test("Ask agent about this request… in the Explorer's request menu tells the agent the request and environment, with an empty ask", async ({ page }) => {
  await openApp(page);
  await hasAgentInstructions(page);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();

  await treeMenu(page, "List pets", "Ask agent about this request…");

  await expect(askAgent(page)).toBeVisible();
  await expect(await told(page)).toHaveText(PETS_REQUEST);
  await expect(ask(page)).toHaveValue("");
  await page.keyboard.press("Enter");
  await expect.poll(() => agentStarts(page)).toEqual([{ cwd: "/demo", command: "claude {prompt}", prompt: PETS_REQUEST }]);
});

test("Ask agent about this request… in the tab's menu asks about the tab's request", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");

  await activeTab(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ask agent about this request…" }).click();

  await expect(await told(page)).toHaveText(PETS_REQUEST);
  await expect(askAgent(page).getByText(/unsaved/i)).toHaveCount(0);
});

test("with unsaved edits, the popover suggests saving first and the agent is told not to edit the file until then", async ({ page }) => {
  await openApp(page);
  await hasAgentInstructions(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("&page=2");
  await expect(activeTab(page).locator(".dot")).toBeVisible();

  await activeTab(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ask agent about this request…" }).click();

  const toldUnsaved = `${PETS_REQUEST} The user has unsaved edits to this file in HttpDesk; don't edit it until they save.`;
  await expect(await told(page)).toHaveText(toldUnsaved);
  await expect(askAgent(page).getByRole("status")).toHaveText("api/pets.http has unsaved edits. Save it first so the agent sees them.");
  await ask(page).fill("Add pagination params.");
  await page.keyboard.press("Enter");
  await expect.poll(() => agentStarts(page)).toEqual([{ cwd: "/demo", command: "claude {prompt}", prompt: `${toldUnsaved} Add pagination params.` }]);
});

test("Request → Ask Agent… is greyed out with no tab, and asks about the active tab's request while it has no response", async ({ page }) => {
  await openApp(page);
  await expect.poll(() => menuItem(page, "ask-agent")).toMatchObject({ label: "Ask Agent…", enabled: false });

  await openRequest(page, ["api", "pets.http"], "List pets");
  await expect.poll(() => menuItem(page, "ask-agent")).toMatchObject({ enabled: true });
  await menuClick(page, "ask-agent");

  await expect(await told(page)).toHaveText(PETS_REQUEST);
  await expect(ask(page)).toHaveValue("");
});

test("Request → Ask Agent… asks about the tab's response once it has one", async ({ page }) => {
  await openApp(page, "?status=500");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);
  await expect(page.locator(".statusbar")).toContainText("500");

  await menuClick(page, "ask-agent");

  await expect(await told(page)).toHaveText(PETS_RESPONSE_500);
  await expect(ask(page)).toHaveValue("Find out why and suggest a fix.");
});

test("a request in a folder that doesn't define the selected environment is asked about with no environment, as it is sent", async ({ page }) => {
  // `?folderEnvs=1`: only api/ defines qa; samples/ gets the root's local and staging.
  await openApp(page, "?folderEnvs=1");
  await hasAgentInstructions(page);
  await openRequest(page, ["samples", "jetbrains.http"], "Get request with a header");
  await selectEnvironment(page, "qa");

  await activeTab(page).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ask agent about this request…" }).click();

  await expect(await told(page)).toHaveText("In HttpDesk, I'm looking at `samples/jetbrains.http#Get request with a header` with no environment.");
});

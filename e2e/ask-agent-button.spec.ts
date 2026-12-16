// #369 (ADR-0018): the response view's Ask agent button, shown when something went wrong:
// a 4xx or 5xx status, a send that failed, or a failed test. It opens the same popover as
// the response menu's Ask agent…, told what went wrong and asked to find out why.
import { expect, test, type Page } from "@playwright/test";
import { menuClick, openApp, openRequest, userSends } from "./helpers";
import { agentStarts, ask, askAgent, askAgentAboutResponse, hasAgentInstructions, PETS_RESPONSE_500, told } from "./askAgent";

/** The response view's Ask agent button. */
const askButton = (page: Page) => page.locator(".statusbar").getByRole("button", { name: "Ask agent" });

/** Opens `path`'s `request` in the demo workspace under `query`, sends it and waits for the send to end. */
async function sent(page: Page, query: string, path = ["api", "pets.http"], request = "List pets"): Promise<void> {
  await openApp(page, query);
  await hasAgentInstructions(page);
  await openRequest(page, path, request);
  await userSends(page);
  await expect(page.getByRole("button", { name: "Response actions" })).toBeVisible();
}

test("a 5xx response has an Ask agent button that opens the popover the menu does", async ({ page }) => {
  await sent(page, "?status=500");

  await askButton(page).click();

  await expect(askAgent(page)).toBeVisible();
  await expect(told(page)).toHaveText(PETS_RESPONSE_500);
  await expect(ask(page)).toHaveValue("Find out why and suggest a fix.");
});

test("a 4xx response has the button too", async ({ page }) => {
  await sent(page, "?status=422");

  await expect(askButton(page)).toBeVisible();
});

test("a 2xx response whose tests all pass has no button, only the menu", async ({ page }) => {
  await sent(page, "?trusted=1&scriptFiles=1&status=200");
  await expect(page.getByRole("radio", { name: /^Tests\b/ })).toBeVisible();

  await expect(askButton(page)).toHaveCount(0);
});

test("a 2xx response with a failed test has the button, and the agent is told how many tests failed", async ({ page }) => {
  // The mock answers this POST with 201; its handler tests for 200.
  await sent(page, "?trusted=1", ["samples", "jetbrains.http"], "Post with JSON body");

  await askButton(page).click();

  const sentence =
    "In HttpDesk, `samples/jetbrains.http#Post with JSON body` got `201 Created` with environment `local` and 1 of 1 tests failed. Run `httpdesk response 'samples/jetbrains.http#Post with JSON body'` to see the exchange.";
  await expect(told(page)).toHaveText(sentence);
  await expect(ask(page)).toHaveValue("Find out why and suggest a fix.");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await agentStarts(page)).map((s) => s.prompt)).toEqual([`${sentence} Find out why and suggest a fix.`]);
});

test("a send that failed has the button; the agent is told it failed and how to see why, not the error", async ({ page }) => {
  await sent(page, "?sendError=refused");
  await expect(page.getByText("Connection refused").first()).toBeVisible();

  await askButton(page).click();

  const sentence =
    "In HttpDesk, sending `api/pets.http#List pets` failed with environment `local`. Run `httpdesk response 'api/pets.http#List pets'` to see why.";
  await expect(told(page)).toHaveText(sentence);
  await expect(ask(page)).toHaveValue("Find out why and suggest a fix.");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await agentStarts(page)).length).toBe(1);
  const [{ prompt }] = await agentStarts(page);
  expect(prompt).toBe(`${sentence} Find out why and suggest a fix.`);
  // The error text holds the resolved URL.
  for (const value of ["refused", "127.0.0.1", "8765", "error sending request"]) expect(prompt).not.toContain(value);
});

test("a failed send's menu offers Ask agent… too, about the same", async ({ page }) => {
  await sent(page, "?sendError=refused");

  await askAgentAboutResponse(page);

  await expect(told(page)).toHaveText(
    "In HttpDesk, sending `api/pets.http#List pets` failed with environment `local`. Run `httpdesk response 'api/pets.http#List pets'` to see why.",
  );
});

test("Request → Ask Agent… asks about a failed send, as the button does", async ({ page }) => {
  await sent(page, "?sendError=refused");

  await menuClick(page, "ask-agent");

  await expect(told(page)).toHaveText(
    "In HttpDesk, sending `api/pets.http#List pets` failed with environment `local`. Run `httpdesk response 'api/pets.http#List pets'` to see why.",
  );
  await expect(ask(page)).toHaveValue("Find out why and suggest a fix.");
});

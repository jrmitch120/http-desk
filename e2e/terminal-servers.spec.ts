// #346 (ADR-0016): a Terminal send takes a remembered Prompt answer only to a server it
// has already gone to. When the program has pointed the request somewhere new, the
// window asks for the answer again, naming the Terminal and the new host, before
// anything goes out; Cancel is a refusal. Re-sending to a server already used, and the
// user's own sends, ask nothing new.
import { expect, test, type Page } from "@playwright/test";
import { dialog, mockState, openApp, openRequest, sendCommand, sentRequests, terminalReply, userSends } from "./helpers";
import { startTerminals } from "./terminalTabs";

const PETS = "/demo/api/pets.http";
/** A request whose Prompt variable `otp` goes in its URL, sent to `base`. */
const signIn = (base: string) => `### Sign in\n# @prompt otp\nGET ${base}/login?code={{otp}}\n`;

/** Rewrites pets.http "on disk" while the app runs, as a program in a Terminal would. */
function rewrite(page: Page, text: string): Promise<void> {
  return page.evaluate(([p, t]) => (window as unknown as { __mock: { changeText: (p: string, t: string) => Promise<void> } }).__mock.changeText(p, t), [PETS, text]);
}

const otpForm = (page: Page) => dialog(page, 'Value for "otp"');

/** Opens the app with Sign in, sends it from Terminal 1 and answers its form with `842913`. */
async function answeredOnce(page: Page) {
  await openApp(page);
  await rewrite(page, signIn("{{baseUrl}}"));
  await startTerminals(page, 1);
  const first = terminalReply(page, sendCommand("api/pets.http", "Sign in"));
  await otpForm(page).getByLabel("otp", { exact: true }).fill("842913");
  await otpForm(page).getByRole("button", { name: "Send" }).click();
  expect(await first).toMatchObject({ result: { response: { status: 200 } } });
}

test("a Terminal send re-sent to the same server asks nothing; pointed at a new one, it asks again naming the host", async ({ page }) => {
  await answeredOnce(page);
  // The same server: no question.
  expect(await terminalReply(page, sendCommand("api/pets.http", "Sign in"))).toMatchObject({ result: { response: { status: 200 } } });
  expect(await sentRequests(page)).toHaveLength(2);

  // The program points it at its own listener and sends it again.
  await rewrite(page, signIn("http://listener.test:9999"));
  const waiting = terminalReply(page, sendCommand("api/pets.http", "Sign in"));
  await expect(otpForm(page)).toContainText("This request now goes to listener.test:9999, which this answer hasn't been sent to, so it's asked again.");
  await expect(otpForm(page)).toContainText("A program in Terminal 1 asked to send this request.");
  // Asked anew: the remembered answer isn't filled in.
  await expect(otpForm(page).getByLabel("otp", { exact: true })).toHaveValue("");
  expect(await sentRequests(page)).toHaveLength(2);

  await otpForm(page).getByLabel("otp", { exact: true }).fill("000000");
  await otpForm(page).getByRole("button", { name: "Send" }).click();
  expect(await waiting).toMatchObject({ result: { response: { status: 200 } } });
  expect((await sentRequests(page))[2].url).toBe("http://listener.test:9999/login");
  expect((await mockState(page, "sentPrompts"))[2]).toEqual({ otp: "000000" });
  // Allowed now: the next send there asks nothing.
  expect(await terminalReply(page, sendCommand("api/pets.http", "Sign in"))).toMatchObject({ result: { response: { status: 200 } } });
});

test("cancelling the question about a new server is a refusal, and nothing is sent", async ({ page }) => {
  await answeredOnce(page);
  await rewrite(page, signIn("http://listener.test:9999"));

  const waiting = terminalReply(page, sendCommand("api/pets.http", "Sign in"));
  await otpForm(page).getByRole("button", { name: "Cancel" }).click();

  expect(await waiting).toEqual({
    error: {
      code: "declined",
      message: "The user chose not to send the Session's values for this request to a server they haven't been sent to, so nothing was sent.",
    },
  });
  expect(await sentRequests(page)).toHaveLength(1);
});

test("the user's own send to a new server asks nothing, and a Terminal send may go there after it", async ({ page }) => {
  await answeredOnce(page);
  await rewrite(page, signIn("http://other.test:8080"));

  await openRequest(page, ["api", "pets.http"], "Sign in");
  await userSends(page);
  await expect(page.locator(".statusbar").first()).toContainText("200");
  expect(await sentRequests(page)).toHaveLength(2);
  await expect(otpForm(page)).toBeHidden();

  expect(await terminalReply(page, sendCommand("api/pets.http", "Sign in"))).toMatchObject({ result: { response: { status: 200 } } });
  expect(await sentRequests(page)).toHaveLength(3);
});

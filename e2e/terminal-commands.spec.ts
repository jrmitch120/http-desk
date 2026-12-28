// #330 (ADR-0016): commands programs in Terminals run reach the page as the
// `terminal-command` event the shell forwards, and the page replies to the shell.
// The mock delivers the message and hands back the reply (`terminalCommand`). The
// sample messages and replies are the ones the shell's and the CLI's suites read
// (crates/httpdesk-core/tests/fixtures/forwarded-commands.json, see its `about`).
import { expect, test, type Page } from "@playwright/test";
import shared from "../crates/httpdesk-core/tests/fixtures/forwarded-commands.json" with { type: "json" };
import { dialog, letGoOfTerminalCommand, menuClick, mockState, openApp, openRequest, terminalCommand, userSends, type ForwardedCommand, markProtected } from "./helpers";

interface Case {
  name: string;
  /**
   * How the window is when the command arrives: `query` is the mock's (`?problems=1`), `open` a request to open (folders,
   * file, request); `send`, the user then sends it, pressing the button it names next (the form's or the send's Cancel);
   * `sending`, the user sends it and the command arrives while it is going out.
   */
  window: { query?: string; open?: string[]; send?: boolean | string; sending?: boolean };
  message: ForwardedCommand;
  reply: unknown;
  /** The shell lets go of the command (its wait runs out) once the window shows the dialog titled `dialog`, or the send going out. */
  letGo?: { dialog?: string; sending?: boolean };
}

/** The user sends the active tab's request, then presses the button `answer` names, if it does, and waits for the send to end. */
async function userSendsAndAnswers(page: Page, answer: boolean | string) {
  await userSends(page);
  if (typeof answer === "string") await page.getByRole("button", { name: answer }).first().click();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible({ timeout: 15_000 });
}

const status: ForwardedCommand = { id: 40, terminal: { id: 1 }, command: "status", args: {} };
const result = async (page: Page, message: ForwardedCommand) => ((await terminalCommand(page, message)) as { result: Record<string, unknown> }).result;
const errorCode = async (page: Page, message: ForwardedCommand) => ((await terminalCommand(page, message)) as { error: { code: string; message: string } }).error.code;

for (const c of shared.cases as Case[]) {
  test(`the page answers the sample command: ${c.name}`, async ({ page }) => {
    // A result says when its send went out (`sentAt`): the time in the samples.
    await page.clock.setFixedTime("2026-11-04T07:00:00Z");
    await openApp(page, c.window.query);
    if (c.window.open) await openRequest(page, c.window.open.slice(0, -1), c.window.open.at(-1)!);
    if (c.window.send) await userSendsAndAnswers(page, c.window.send);
    if (c.window.sending) {
      await userSends(page);
      await expect(page.locator("button.send.cancel")).toBeVisible();
    }

    const answer = terminalCommand(page, c.message);
    if (c.letGo) {
      if (c.letGo.dialog) await expect(dialog(page, c.letGo.dialog)).toBeVisible();
      else await expect(page.locator("button.send.cancel")).toBeVisible();
      await letGoOfTerminalCommand(page, c.message.id);
    }
    expect(await answer).toEqual(c.reply);
    // The shell was told the command was taken, so it waits for the reply however long it takes.
    expect(await mockState(page, "terminalCommandsAccepted")).toEqual([c.message.id]);
  });
}

test("status says a Protected environment is one, that a trusted workspace is, and names a file view by its file alone", async ({ page }) => {
  await openApp(page, "?trusted=1");
  await page.getByRole("button", { name: "Manage environments" }).click();
  await markProtected(dialog(page, "Environments"));
  await dialog(page, "Environments").getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page, "Environments")).toBeHidden();
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.getByRole("button", { name: "View file as text" }).click();
  await expect(page.locator(".file-view .file-code")).toBeVisible();

  expect(await result(page, status)).toEqual({
    workspace: "/demo",
    environment: "local",
    production: true,
    tab: { file: "/demo/api/pets.http", request: null },
    trusted: true,
  });
});

test("a command that arrives while the window shows a modal of its own fails as not ready", async ({ page }) => {
  await openApp(page);
  await menuClick(page, "settings");
  await expect(dialog(page, "Settings")).toBeVisible();

  expect(await terminalCommand(page, status)).toEqual({
    error: { code: "not-ready", message: "HttpDesk isn't ready: its window is showing a dialog. Try again once it's closed." },
  });

  await page.keyboard.press("Escape");
  await expect(dialog(page, "Settings")).toHaveCount(0);
  expect(await result(page, { ...status, id: 41 })).toMatchObject({ workspace: "/demo" });
});

test("a command the page doesn't know is refused by name", async ({ page }) => {
  await openApp(page);

  expect(await terminalCommand(page, { ...status, command: "selfdestruct" })).toEqual({
    error: { code: "unknown-command", message: "HttpDesk has no command selfdestruct." },
  });
  expect(await errorCode(page, { ...status, id: 41, command: "toString" })).toBe("unknown-command");
});

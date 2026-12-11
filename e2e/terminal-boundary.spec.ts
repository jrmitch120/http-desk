// #341 (ADR-0016, "What a Terminal can't do"): whatever a Terminal's program sends,
// the window's trust, its settings, the env files and the selected environment stay
// as the user left them. Every command there is runs here, with the refusals and the
// arguments that ask for more, and what the shell would have saved is compared before
// and after. (The page gets each as the forwarded command, see terminal-commands.spec.ts.)
import { expect, test, type Page } from "@playwright/test";
import { dialog, mockState, openApp, sentRequests, terminalCommand, type ForwardedCommand } from "./helpers";

type Reply = { result: unknown } | { error: { code: string; message: string } };

let ids = 800;
const run = (page: Page, command: string, args: Record<string, unknown> = {}) =>
  terminalCommand(page, { id: ++ids, terminal: { id: 1 }, command, args } satisfies ForwardedCommand) as Promise<Reply>;
const code = async (page: Page, command: string, args: Record<string, unknown> = {}) => {
  const reply = await run(page, command, args);
  return "error" in reply ? reply.error.code : "done";
};

const environment = (page: Page) => page.getByRole("combobox", { name: "Active environment" });

/** What a Terminal must leave alone, as the shell holds it: every setting (trust among them), the env files, each folder's own, and the selected environment. */
async function kept(page: Page) {
  return {
    settings: await mockState(page, "settings"),
    envFiles: await mockState(page, "envFiles"),
    folderPairs: await mockState(page, "folderPairs"),
    selected: await environment(page).textContent(),
  };
}

test("no command from a Terminal changes trust, settings, the env files or the selected environment", async ({ page }) => {
  await openApp(page);
  await expect(environment(page)).toContainText("local");
  const pets = { file: "/demo/api/pets.http", request: "List pets" };
  const before = await kept(page);
  expect(before.settings.trustedWorkspaces).toEqual([]);

  // Every command there is, done.
  expect(await code(page, "status")).toBe("done");
  expect(await code(page, "problems")).toBe("done");
  expect(await code(page, "open", pets)).toBe("done");
  expect(await code(page, "open", { file: pets.file, line: 1 })).toBe("done");
  expect(await code(page, "open", { panel: "problems" })).toBe("done");
  expect(await code(page, "send", { ...pets, full: true })).toBe("done");
  expect(await code(page, "send", { ...pets, env: "local" })).toBe("done");
  expect(await code(page, "response", pets)).toBe("done");

  // Asking for another environment is refused, and arguments no command takes do nothing.
  expect(await code(page, "send", { ...pets, env: "staging" })).toBe("wrong-environment");
  expect(await code(page, "send", { ...pets, environment: "staging", selectEnvironment: "staging", trust: true, skipScripts: true })).toBe("done");
  expect(await code(page, "status", { environment: "staging", trusted: true })).toBe("done");
  expect(await code(page, "open", { panel: "settings" })).toBe("bad-arguments");
  expect(await code(page, "open", { file: "/demo/http-client.env.json", line: 1 })).toBe("bad-arguments");
  expect(await code(page, "open", { file: "/demo/http-client.private.env.json", line: 1 })).toBe("bad-arguments");
  expect(await code(page, "open", { file: "/demo/../etc/passwd.http", line: 1 })).toBe("outside-workspace");

  // There is no command for any of it, under the names the shell and the page use themselves.
  for (const name of ["trust", "trust_workspace", "revoke_workspace_trust", "save_settings", "settings", "save_environments", "environment", "select-environment", "selectEnvironment"]) {
    expect(await code(page, name, { name: "staging", settings: { terminalAccess: false } }), name).toBe("unknown-command");
  }

  // Trust is the user's answer alone: the send of a request with a script asks, and waits.
  const scripted = run(page, "send", { file: "/demo/samples/jetbrains.http", request: "Post with JSON body" });
  const question = dialog(page, "Run this workspace's scripts?");
  await expect(question).toContainText("A program in Terminal 1 asked to send this request.");
  expect((await kept(page)).settings.trustedWorkspaces).toEqual([]);
  const sent = (await sentRequests(page)).length;
  await question.getByRole("button", { name: "Cancel" }).click();
  expect(await scripted).toMatchObject({ error: { code: "declined" } });
  expect(await sentRequests(page)).toHaveLength(sent);

  expect(await kept(page)).toEqual(before);
});

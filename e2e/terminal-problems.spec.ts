// #334: `httpdesk problems` lists what the Problems panel shows, in its order, open
// documents read with their unsaved edits, each problem in `check`'s shape (absolute
// paths: the CLI shows them from where it runs). The shared samples
// (forwarded-commands.json) cover the reply's exact shape; these cover the panel and
// unsaved edits.
import { expect, test, type Page } from "@playwright/test";
import { menuClick, openApp, openRequest, terminalCommand, urlBar, type ForwardedCommand } from "./helpers";

interface Problem {
  file: string;
  line: number;
  column: number;
  severity: string;
  code: string;
  editor?: string;
  message: string;
}

const problems: ForwardedCommand = { id: 50, terminal: { id: 1 }, command: "problems", args: {} };
const listed = async (page: Page) => ((await terminalCommand(page, problems)) as { result: Problem[] }).result;
const panel = (page: Page) => page.getByRole("region", { name: "Problems" });
const fileView = (page: Page) => page.locator(".file-view .file-code");

test("problems lists the panel's entries in the panel's order, Portability notes with their editor", async ({ page }) => {
  await openApp(page, "?problems=1&portability=vscode");
  await menuClick(page, "toggle-problems");
  await expect(panel(page).getByRole("group", { name: "samples/jetbrains.http" })).toBeVisible();

  const reply = await listed(page);

  // Each of the panel's entries, file by file, as `file:line`.
  const shown: string[] = [];
  for (const group of await panel(page).getByRole("group").all()) {
    const file = await group.getAttribute("aria-label");
    for (const text of await group.getByRole("listitem").allTextContents()) shown.push(`/demo/${file}:${/Line (\d+)/.exec(text)![1]}`);
  }
  expect(reply.map((p) => `${p.file}:${p.line}`)).toEqual(shown);
  expect(reply.find((p) => p.file === "/demo/problems/upload.http")).toMatchObject({ line: 5, severity: "error", code: "missing-file" });
  const note = reply.find((p) => p.file === "/demo/samples/jetbrains.http")!;
  expect(note).toMatchObject({ severity: "note", editor: "vscode", column: 1 });
  expect(note.code).toMatch(/^[a-z-]+$/);
});

test("a problem only in a tab's unsaved edits is listed, and one fixed only in unsaved edits isn't, without waiting for the panel", async ({ page }) => {
  await openApp(page, "?problems=1");
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("/{{nowhere}}");

  expect(await listed(page)).toContainEqual({
    file: "/demo/api/pets.http",
    line: 15,
    column: 23,
    severity: "warning",
    code: "undefined-variable",
    message: "{{nowhere}} is undefined",
  });

  // Fixing problems/broken.http's request line in its file view, unsaved.
  await menuClick(page, "toggle-problems");
  await panel(page).getByRole("group", { name: "problems/broken.http" }).getByRole("listitem").filter({ hasText: "Line 2" }).click();
  await expect(fileView(page).locator(".cm-activeLine")).toContainText("search for pets");
  await page.keyboard.press("Shift+End");
  await page.keyboard.type("GET {{baseUrl}}/search");

  const files = (await listed(page)).map((p) => p.file);
  expect(files).not.toContain("/demo/problems/broken.http");
  expect(files).toContain("/demo/problems/upload.http");
});

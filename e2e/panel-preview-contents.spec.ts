// #431 (#429, GLOSSARY "Panel preview"): what each panel's preview lists, kept up to date
// while it shows. When a preview shows and closes is in panel-preview.spec.ts.
import { expect, test, type Page } from "@playwright/test";
import { openApp, openRequest, treeItem, treeMenu, writeFileText } from "./helpers";
import { away, card, panelRegion, preview, slot } from "./panelPreviews";
import { program, rename, running, startTerminals, tabs } from "./terminalTabs";

const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true }).click();

async function runFile(page: Page, folder: string, file: string) {
  if ((await treeItem(page, folder).getAttribute("aria-expanded")) !== "true") await treeItem(page, folder).click();
  await treeMenu(page, file, "Run file");
}
/** Hides the Runner panel, which a Run started from the Explorer shows. */
const hideRunner = async (page: Page) => {
  await slot(page, "Runner").click();
  await expect(panelRegion(page, "Runner")).toHaveCount(0);
  await away(page);
};
const output = (page: Page, id: number, text: string) =>
  page.evaluate(([id, text]) => (window as unknown as { __mock: { terminalOutput(id: number, bytes: Uint8Array): void } }).__mock.terminalOutput(id as number, new TextEncoder().encode(text as string)), [id, text]);

test("an empty panel's preview says so in a sentence", async ({ page }) => {
  await openApp(page);
  await expect(await preview(page, "Session")).toContainText("Variables, cookies and tokens your requests pick up are kept here.");
  await expect(await preview(page, "Runner")).toContainText("Send a whole file or folder in order, and see what passed.");
  await expect(await preview(page, "Terminal")).toContainText("Open a shell in this workspace’s folder.");
  await expect(await preview(page, "Problems")).toContainText("No problems in this workspace.");
  for (const panel of ["Session", "Runner", "Terminal", "Problems"] as const) {
    await expect((await preview(page, panel)).getByRole("listitem")).toHaveCount(0);
  }
});

test.describe("Session", () => {
  const variables = (page: Page) => card(page, "Session").getByRole("list", { name: "Global variables" }).getByRole("listitem");
  const exchanges = (page: Page) => card(page, "Session").getByRole("list", { name: "Named exchanges" }).getByRole("listitem");

  test("lists Global variables by name and never their values, then named exchanges with their status", async ({ page }) => {
    await openApp(page, "?globals=1&chain=1&trusted=1");
    await openRequest(page, ["api", "pets.http"], "Create pet");
    await send(page);
    await openRequest(page, ["api", "pets.http"], "List pets");
    await send(page);
    await preview(page, "Session");
    await expect(variables(page)).toHaveText(["loginToken Copy value"]);
    await expect(exchanges(page)).toHaveText(["createPet 201"]);
    const [variable, exchange] = [(await variables(page).boundingBox())!, (await exchanges(page).boundingBox())!];
    expect(variable.y).toBeLessThan(exchange.y);
    // The value is nowhere in the page, attributes included.
    expect(await page.evaluate(() => document.documentElement.outerHTML)).not.toContain("abc123");
  });

  test("a value a send stores shows up while the preview is open", async ({ page }) => {
    await openApp(page, "?globals=1&trusted=1");
    await openRequest(page, ["api", "pets.http"], "List pets");
    const session = await preview(page, "Session");
    await expect(session).toContainText("are kept here");
    await page.keyboard.press("Meta+Enter");
    await expect(variables(page)).toHaveText(["loginToken Copy value"]);
    await expect(session).not.toContainText("are kept here");
  });
});

test.describe("Runner", () => {
  const rows = (page: Page) => card(page, "Runner").getByRole("list", { name: "Requests" }).getByRole("listitem");

  test("lists the Run's requests with their method, name and state", async ({ page }) => {
    await openApp(page, "?trusted=1&status=404");
    await runFile(page, "samples", "jetbrains.http");
    await expect(slot(page, "Runner")).toContainText("✕ 1");
    await hideRunner(page);
    const runner = await preview(page, "Runner");
    await expect(rows(page).nth(1)).toHaveText("POST Post with JSON body ✕");
    await expect(rows(page).nth(1).getByRole("img", { name: "Failed" })).toBeVisible();
    await expect(rows(page).first().getByRole("img", { name: "Passed" })).toBeVisible();
    // Its state, as the slot has it.
    await expect(runner).toContainText(/✓ \d ✕ 1/);
  });

  test("follows a Run while it goes", async ({ page }) => {
    await openApp(page, "?download=slow");
    await runFile(page, "api", "pets.http");
    await hideRunner(page);
    await preview(page, "Runner");
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).first().getByRole("img", { name: "Sending…" })).toBeVisible();
    await expect(rows(page).last().getByRole("img", { name: "Waiting" })).toBeAttached();
    await expect(rows(page).first().getByRole("img", { name: "Passed" })).toBeVisible({ timeout: 5000 });
    await expect(rows(page).nth(1).getByRole("img", { name: "Sending…" })).toBeVisible();
    await expect(card(page, "Runner")).toContainText("▶ 1/3");
  });

  test("of more than six requests, the failed and the one being sent come first", async ({ page }) => {
    await openApp(page, "?download=slow&trusted=1");
    // The second fails its test: the mock answers a POST with 201.
    const failing = '\n> {%\n    client.test("Is 200", function () {\n        client.assert(response.status === 200, "Response status is not 200");\n    });\n%}\n';
    const requests = Array.from({ length: 9 }, (_, i) => `### Request ${i + 1}\n${i === 1 ? "POST" : "GET"} https://api.test/${i + 1}\n${i === 1 ? failing : ""}`);
    await writeFileText(page, "/demo/api/pets.http", requests.join("\n"));
    await page.reload();
    await runFile(page, "api", "pets.http");
    await expect(slot(page, "Runner")).toContainText("▶");
    await hideRunner(page);
    await preview(page, "Runner");
    await expect(rows(page)).toHaveCount(6);
    // While the fourth is sent, it and the failed second are before the rest, each group in the Run's order.
    await expect(rows(page)).toHaveText(["POST Request 2 ✕", "GET Request 4 …", "GET Request 1 ✓", "GET Request 3 ✓", "GET Request 5", "GET Request 6"], { timeout: 12_000 });
  });

  test("once six have failed, the one being sent is still among the six", async ({ page }) => {
    // Six sends of 2 s.
    test.slow();
    await openApp(page, "?download=slow&trusted=1");
    // Each fails its test: the mock answers a POST with 201.
    const failing = '> {%\n    client.test("Is 200", function () {\n        client.assert(response.status === 200, "Response status is not 200");\n    });\n%}\n';
    await writeFileText(page, "/demo/api/pets.http", Array.from({ length: 9 }, (_, i) => `### Request ${i + 1}\nPOST https://api.test/${i + 1}\n\n${failing}`).join("\n"));
    await page.reload();
    await runFile(page, "api", "pets.http");
    await expect(slot(page, "Runner")).toContainText("▶");
    await hideRunner(page);
    await preview(page, "Runner");
    await expect(card(page, "Runner")).toContainText("▶ 6/9", { timeout: 25_000 });
    await expect(rows(page)).toHaveText(["POST Request 1 ✕", "POST Request 2 ✕", "POST Request 3 ✕", "POST Request 4 ✕", "POST Request 5 ✕", "POST Request 7 …"]);
  });
});

test.describe("Terminal", () => {
  const rows = (page: Page) => card(page, "Terminal").getByRole("list", { name: "Terminals" }).getByRole("listitem");

  test("lists each Terminal's number, tab text and Running or Ready, then the active one's last six lines, live", async ({ page }) => {
    await openApp(page);
    await startTerminals(page, 2);
    const ids = await running(page);
    await rename(page, 0, "api server");
    await program(page, ids[0], "node");
    await tabs(page).nth(1).click();
    await output(page, ids[0], "\r\nnot this one\r\n");
    await output(page, ids[1], Array.from({ length: 60 }, (_, i) => `\r\nline ${i + 1}`).join("") + "\r\n\r\n");
    await page.keyboard.press("Control+`");
    await expect(panelRegion(page, "Terminal")).toHaveCount(0);

    const terminal = await preview(page, "Terminal");
    await expect(rows(page)).toHaveText(["1 api server Running", "2 zsh Ready"]);
    await expect(terminal).toContainText("2 · node running");
    const last = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`).join("\n");
    await expect.poll(async () => (await terminal.locator("pre").innerText()).trim()).toBe(last(55, 60));

    // It follows the output, and a program that starts.
    await output(page, ids[1], "line 61\r\nline 62");
    await expect.poll(async () => (await terminal.locator("pre").innerText()).trim()).toMatch(/line 61\nline 62$/);
    await program(page, ids[1], "claude");
    await expect(rows(page).nth(1)).toHaveText("2 claude Running");
  });

  test("the last lines are the last whatever the Terminal is scrolled to", async ({ page }) => {
    await openApp(page);
    await startTerminals(page, 1);
    const [id] = await running(page);
    await output(page, id, Array.from({ length: 80 }, (_, i) => `\r\nline ${i + 1}`).join(""));
    await panelRegion(page, "Terminal").hover();
    await page.mouse.wheel(0, -600);
    await page.keyboard.press("Control+`");
    const terminal = await preview(page, "Terminal");
    await expect.poll(async () => (await terminal.locator("pre").innerText()).trim()).toMatch(/^line 75\n[^]*line 80$/);
  });
});

test.describe("Problems", () => {
  const rows = (page: Page) => card(page, "Problems").getByRole("list", { name: "Problems" }).getByRole("listitem");

  test("lists the first five with their file and line, and says how many there are", async ({ page }) => {
    await openApp(page);
    await writeFileText(page, "/demo/api/pets.http", Array.from({ length: 8 }, (_, i) => `### Broken ${i}\nnot a request line\n`).join("\n"));
    await page.reload();
    await expect(slot(page, "Problems")).toHaveText("Problems 8");
    const problems = await preview(page, "Problems");
    await expect(rows(page)).toHaveCount(5);
    await expect(rows(page).first()).toContainText("pets.http, line 2");
    await expect(rows(page).nth(1)).toContainText("pets.http, line 5");
    await expect(problems.getByText("8", { exact: true })).toBeVisible();
  });

  test("leaves Portability notes out, and follows the workspace", async ({ page }) => {
    await openApp(page, "?problems=1&portability=vscode");
    await preview(page, "Problems");
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).first()).toContainText("broken.http, line 2");
    await expect(rows(page).last()).toContainText("upload.http, line 5");

    await page.evaluate(async () => {
      const m = (window as unknown as { __mock: { files: Record<string, unknown>; writeText(p: string, t: string): void; changeFile(p: string, f: unknown): Promise<void> } }).__mock;
      m.writeText("/demo/problems/broken.http", "### Search\nGET {{baseUrl}}/search\n");
      await m.changeFile("/demo/problems/broken.http", m.files["/demo/problems/broken.http"]);
    });
    await expect(rows(page)).toHaveCount(1);
    await expect(card(page, "Problems")).toBeVisible();
  });
});

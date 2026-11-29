// #259: "Open in Terminal" in the Explorer's context menu, on a folder and on a
// file. The mock's fake Terminals (src/dev/mock.ts) report the folder each was
// started in (`__mock.terminals[].cwd`). `?platform=` forces the OS.
import { expect, test, type Page } from "@playwright/test";
import { openApp, treeItem, treeMenu } from "./helpers";

type FakeTerminal = { id: number; cwd: string };

/** The Terminals running, each with the folder it was started in. */
const terminals = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mock: { terminals: FakeTerminal[] } }).__mock.terminals.map(({ id, cwd }) => ({ id, cwd })));

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
const input = (page: Page) => panel(page).getByRole("textbox", { name: "Terminal input" });
const tabs = (page: Page) => page.getByRole("tablist", { name: "Terminals" }).getByRole("tab");

test("Open in Terminal on a folder starts a Terminal in that folder, and shows the Terminal panel with focus in it", async ({ page }) => {
  await openApp(page);
  await expect(panel(page)).toHaveCount(0);

  await treeMenu(page, "api", "Open in Terminal");

  await expect(panel(page)).toBeVisible();
  await expect(tabs(page)).toHaveCount(1);
  await expect(input(page)).toBeFocused();
  await expect.poll(() => terminals(page)).toEqual([{ id: 1, cwd: "/demo/api" }]);
});

test("Open in Terminal on a file starts a Terminal in the file's folder", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();

  await treeMenu(page, "pets.http", "Open in Terminal");

  await expect(input(page)).toBeFocused();
  await expect.poll(() => terminals(page)).toEqual([{ id: 1, cwd: "/demo/api" }]);
});

test("with Terminals already open, Open in Terminal adds one in a tab of its own, the active one, and focuses it", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Control+`");
  await expect(input(page)).toBeFocused();
  await expect.poll(() => terminals(page)).toEqual([{ id: 1, cwd: "/demo" }]);
  // Another panel in the Terminal panel's place: the Terminal keeps running, hidden.
  await page.keyboard.press("Meta+j");
  await expect(panel(page)).toHaveCount(0);

  await treeMenu(page, "samples", "Open in Terminal");

  await expect(tabs(page)).toHaveCount(2);
  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(input(page)).toBeFocused();
  await expect.poll(() => terminals(page)).toEqual([
    { id: 1, cwd: "/demo" },
    { id: 2, cwd: "/demo/samples" },
  ]);
});

for (const os of ["mac", "windows", "linux"]) {
  test(`on ${os}, a folder's and a file's context menus have Open in Terminal right after the item that shows it in the file manager`, async ({ page }) => {
    await openApp(page, `?platform=${os}`);
    await treeItem(page, "api").click();

    for (const row of ["api", "pets.http"]) {
      await treeItem(page, row).click({ button: "right" });
      const items = await page.getByRole("menu").getByRole("menuitem").allTextContents();
      const at = items.map((label) => label.trim()).indexOf("Open in Terminal");
      expect(at, `${row}: ${items.join(" | ")}`).toBeGreaterThan(0);
      expect(items[at - 1].trim()).toMatch(/Finder|File Explorer|Containing Folder/);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
    }
  });
}

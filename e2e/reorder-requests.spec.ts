import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, fileText, mockState, openApp, treeItem, treeMenu, writeFileText } from "./helpers";

// #420: requests are reordered within their Request file by dragging their rows in the
// Explorer, a line showing where they will drop, or with Alt+↑ / Alt+↓.

const FILE = "/demo/api/pets.http";
const block = (name: string) => `### ${name}\nGET https://x/${name.toLowerCase()}\n`;
const TEXT = ["One", "Two", "Three", "Four"].map(block).join("\n");

/** The Explorer with pets.http (One, Two, Three, Four) and api/v2/orders.http expanded. */
async function openPets(page: Page) {
  await openApp(page, "?subfolder=1");
  await writeFileText(page, FILE, TEXT);
  for (const label of ["api", "v2", "orders.http", "pets.http"]) if ((await treeItem(page, label).getAttribute("aria-expanded")) !== "true") await treeItem(page, label).click();
  await expect(names(page)).toHaveText(["One", "Two", "Three", "Four"]);
  await expect(treeItem(page, "List orders")).toBeVisible();
}

const rows = (page: Page) => page.locator(`.sidebar [data-file="${FILE}"]`);
const names = (page: Page) => rows(page).locator(".label");
const marks = (page: Page) => page.locator(".sidebar").locator(".drop-before, .drop-after, .dropping, .tree.drop");
const lineAt = (row: Locator, where: "before" | "after") => expect(row).toHaveClass(new RegExp(`\\bdrop-${where}\\b`));

/** Drags over the upper or lower part of `row`. */
async function over(row: Locator, where: "before" | "after") {
  const box = (await row.boundingBox())!;
  // Twice: the first move onto a row only enters it.
  for (const x of [box.width / 2, box.width / 2 + 4]) await row.hover({ position: { x, y: where === "before" ? 3 : box.height - 3 } });
}

test("a dragged request lands where the line shows, and the file is saved", async ({ page }) => {
  await openPets(page);
  await expect(marks(page)).toHaveCount(0);

  await treeItem(page, "Four").hover();
  await page.mouse.down();
  await over(treeItem(page, "Two"), "after");
  await lineAt(treeItem(page, "Two"), "after");
  await over(treeItem(page, "Two"), "before");
  await lineAt(treeItem(page, "Two"), "before");
  await expect(marks(page)).toHaveCount(1);
  await page.mouse.up();

  await expect(names(page)).toHaveText(["One", "Four", "Two", "Three"]);
  await expect(marks(page)).toHaveCount(0);
  await expect.poll(() => fileText(page, FILE)).toBe([block("One"), block("Four"), block("Two"), block("Three")].join("\n") + "\n");
  // Dragging opens nothing.
  await expect(page.getByRole("tab", { name: "Four" })).toHaveCount(0);
});

test("no line shows where dropping would change nothing, and nothing is saved there", async ({ page }) => {
  await openPets(page);
  await treeItem(page, "Two").hover();
  await page.mouse.down();
  await over(treeItem(page, "Four"), "after");
  await expect(marks(page)).toHaveCount(1);
  for (const [name, where] of [["Two", "before"], ["Two", "after"], ["Three", "before"], ["One", "after"]] as const) {
    await over(treeItem(page, name), where);
    await expect(marks(page)).toHaveCount(0);
  }
  await page.mouse.up();
  await expect(names(page)).toHaveText(["One", "Two", "Three", "Four"]);
  expect(await mockState(page, "savedPaths")).toEqual([]);
});

test("dragging a selected request moves the selected requests of its file, and nothing else", async ({ page }) => {
  await openPets(page);
  for (const label of ["Three", "One", "List orders", "samples"]) await treeItem(page, label).click({ modifiers: ["Meta"] });

  const box = (await treeItem(page, "Four").boundingBox())!;
  await treeItem(page, "Three").dragTo(treeItem(page, "Four"), { targetPosition: { x: box.width / 2, y: box.height - 3 } });

  await expect(names(page)).toHaveText(["Two", "Four", "One", "Three"]);
  await expect(page.locator('.sidebar [data-path="/demo/samples"]')).toBeVisible();
  for (const label of ["Three", "One", "List orders", "samples"]) await expect(treeItem(page, label)).toHaveAttribute("aria-selected", "true");
});

test("a request dropped on a folder, a file, another file's request or the empty space does nothing, and marks nothing", async ({ page }) => {
  await openPets(page);
  const tree = page.getByRole("tree", { name: "Explorer" });
  const box = (await tree.boundingBox())!;
  const treeEnd = { x: box.width / 2, y: box.height - 4 };
  for (const [target, position] of [
    [treeItem(page, "api"), undefined],
    [treeItem(page, "pets.http"), undefined],
    [treeItem(page, "orders.http"), undefined],
    [treeItem(page, "List orders"), undefined],
    [tree, treeEnd],
  ] as const) {
    await treeItem(page, "Two").hover();
    await page.mouse.down();
    await target.hover({ position });
    await target.hover({ position });
    await expect(marks(page)).toHaveCount(0);
    await page.mouse.up();
  }
  await expect(names(page)).toHaveText(["One", "Two", "Three", "Four"]);
  await expect(page.locator('.sidebar [data-path="/demo/api/pets.http"]')).toBeVisible();
  expect(await mockState(page, "savedPaths")).toEqual([]);
});

test("a folder or file still drags onto folders, and shows no line among requests", async ({ page }) => {
  await openPets(page);
  await treeItem(page, "pets.http").hover();
  await page.mouse.down();
  await over(treeItem(page, "Two"), "before");
  await expect(marks(page)).toHaveCount(0);
  await over(treeItem(page, "samples"), "after");
  await expect(treeItem(page, "samples")).toHaveClass(/\bdropping\b/);
  await page.mouse.up();
  await treeItem(page, "samples").click();
  await expect(page.locator('.sidebar [data-path="/demo/samples/pets.http"]')).toBeVisible();
});

test("Alt+↑ / Alt+↓ move the focused request, which keeps focus, and stop at either end", async ({ page }) => {
  await openPets(page);
  await treeItem(page, "Two").focus();

  await page.keyboard.press("Alt+ArrowDown");
  await expect(names(page)).toHaveText(["One", "Three", "Two", "Four"]);
  await expect(treeItem(page, "Two")).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(names(page)).toHaveText(["One", "Three", "Four", "Two"]);
  await expect(treeItem(page, "Two")).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(treeItem(page, "Two")).toBeFocused();

  // Without waiting between presses.
  for (let i = 0; i < 4; i++) await page.keyboard.press("Alt+ArrowUp");
  await expect(names(page)).toHaveText(["Two", "One", "Three", "Four"]);
  await expect(treeItem(page, "Two")).toBeFocused();
  await expect.poll(() => fileText(page, FILE)).toMatch(/^### Two\n/);
  // A file with nothing left unsaved shows no dot.
  await expect(page.locator(".sidebar .dot")).toHaveCount(0);
});

test("the page takes Alt+↑ / Alt+↓ on a request row; on a file row they move focus as before", async ({ page }) => {
  await openPets(page);
  const taken = () =>
    page.evaluate(() => {
      const e = new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(e);
      return e.defaultPrevented;
    });
  await treeItem(page, "One").focus();
  expect(await taken()).toBe(true);
  await expect(treeItem(page, "One")).toBeFocused();

  await treeItem(page, "pets.http").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(treeItem(page, "One")).toBeFocused();
  await expect(names(page)).toHaveText(["One", "Two", "Three", "Four"]);
});

test("Alt+↓ on a selected request moves the selected ones of its file together", async ({ page }) => {
  await openPets(page);
  for (const label of ["One", "Two"]) await treeItem(page, label).click({ modifiers: ["Meta"] });
  await treeItem(page, "Two").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(names(page)).toHaveText(["Three", "One", "Two", "Four"]);
  await expect(treeItem(page, "Two")).toBeFocused();
});

test("moving, duplicating, renaming, deleting, undoing that, adding a request and setting a header in a saved file never flash the unsaved dot", async ({ page }) => {
  await openPets(page);
  await page.evaluate(() => {
    const w = window as unknown as { dots: number };
    w.dots = 0;
    new MutationObserver(() => (w.dots += document.querySelectorAll(".sidebar .dot").length)).observe(document.body, { childList: true, subtree: true });
  });
  const noDots = async () => expect(await page.evaluate(() => (window as unknown as { dots: number }).dots)).toBe(0);

  await treeItem(page, "Two").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(names(page)).toHaveText(["One", "Three", "Two", "Four"]);
  await treeItem(page, "Four").dragTo(treeItem(page, "One"), { targetPosition: { x: 60, y: 3 } });
  await expect(names(page)).toHaveText(["Four", "One", "Three", "Two"]);
  await noDots();

  await treeMenu(page, "One", "Duplicate");
  await expect(names(page)).toHaveText(["Four", "One", "One copy", "Three", "Two"]);
  await noDots();

  await treeMenu(page, "Three", "Rename…");
  await dialog(page, "Rename request").getByRole("textbox").fill("Third");
  await page.keyboard.press("Enter");
  await expect(names(page)).toHaveText(["Four", "One", "One copy", "Third", "Two"]);
  await noDots();

  await treeMenu(page, "One copy", "Delete");
  await dialog(page, "Delete request").getByRole("button", { name: "Delete" }).click();
  await expect(names(page)).toHaveText(["Four", "One", "Third", "Two"]);
  await expect.poll(() => fileText(page, FILE)).not.toContain("One copy");
  await noDots();

  await expect(treeItem(page, "Third")).toBeFocused();
  await page.keyboard.press("Meta+z");
  await expect(names(page)).toHaveText(["Four", "One", "One copy", "Third", "Two"]);
  await expect.poll(() => fileText(page, FILE)).toContain("One copy");
  await noDots();

  await treeMenu(page, "pets.http", "New request");
  await expect(names(page)).toHaveText(["Four", "One", "One copy", "Third", "Two", "New request"]);
  await expect.poll(() => fileText(page, FILE)).toContain("### New request");
  await noDots();

  await treeMenu(page, "pets.http", "Set header…");
  const form = dialog(page, "Set header");
  await form.getByLabel("Header name", { exact: true }).fill("X-Trace");
  await form.getByRole("textbox", { name: "Header value" }).click();
  await page.keyboard.type("on");
  await form.locator("footer .btn.primary").click();
  await expect(page.locator(".toast")).toContainText("Set X-Trace on 6 requests in pets.http.");
  expect((await fileText(page, FILE)).match(/X-Trace: on/g)).toHaveLength(6);
  await noDots();
});

// #421: a menu opened on a row of a selection of several rows (a row in the Explorer
// selection while it holds more than one row) leaves out the actions that act on that
// row alone. Menus opened on a row outside the selection, or on the only selected row,
// are unchanged. The mock workspace has api/ (check-status.js, deploy.sh, pets.http:
// List pets, Create pet, Get pet image) and samples/ at its root, with `.env` beside them
// under Show all files.
import { expect, test, type Page } from "@playwright/test";
import {
  openApp,
  openRequest,
  showAllFiles,
  treeItem,
  urlBar,
} from "./helpers";

/** The menu `label`'s row opens, as labels, with "---" for each separator. Closes it again. */
async function menuOf(page: Page, label: string): Promise<string[]> {
  await treeItem(page, label).click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const entries = await menu
    .locator(":scope > *")
    .evaluateAll((els) =>
      els.map((el) =>
        el.getAttribute("role") === "separator"
          ? "---"
          : (el.textContent ?? "").trim(),
      ),
    );
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  return entries;
}

const COPY = ["Copy path", "Copy relative path"];
const SET = ["Set authorization…", "Set header…"];

/** Each row kind's menu outside a selection of several rows: as before #421. */
const single = {
  folder: [
    "New .http file",
    "New folder",
    "Run folder",
    "---",
    ...SET,
    "---",
    "Rename…",
    "Reveal in Finder",
    "Open in Terminal",
    "---",
    ...COPY,
    "---",
    "Move to Trash",
  ],
  requestFile: [
    "New request",
    "Run file",
    "View file as text",
    "Save",
    "---",
    ...SET,
    "---",
    "Rename…",
    "Reveal in Finder",
    "Open in Terminal",
    "---",
    ...COPY,
    "---",
    "Move to Trash",
  ],
  request: [
    "Open",
    "Rename…",
    "Duplicate",
    "Ask agent about this request…",
    "---",
    ...SET,
    "---",
    ...COPY,
    "---",
    "Delete",
  ],
  environmentFile: [
    "Open in default app",
    "Rename…",
    "Reveal in Finder",
    "---",
    ...COPY,
    "---",
    "Move to Trash",
  ],
  otherFile: [
    "Open in default app",
    "Rename…",
    "Reveal in Finder",
    "---",
    ...COPY,
    "---",
    "Move to Trash",
  ],
};

/** Each row kind's menu on a row of a selection of several rows. */
const several = {
  folder: [
    "Run selection",
    "Save",
    "---",
    ...SET,
    "---",
    ...COPY,
    "---",
    "Move to Trash",
  ],
  requestFile: [
    "Run selection",
    "Save",
    "---",
    ...SET,
    "---",
    ...COPY,
    "---",
    "Move to Trash",
  ],
  request: [
    "Run selection",
    "Save",
    "Duplicate",
    "---",
    ...SET,
    "---",
    ...COPY,
    "---",
    "Delete",
  ],
  environmentFile: [...COPY, "---", "Move to Trash"],
  otherFile: [...COPY, "---", "Move to Trash"],
};

const rows = {
  folder: "samples",
  requestFile: "pets.http",
  request: "Create pet",
  environmentFile: ".env",
  otherFile: "check-status.js",
} as const;

async function setUp(page: Page) {
  await openApp(page);
  await showAllFiles(page);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();
  await expect(treeItem(page, "Create pet")).toBeVisible();
}

test("menus on rows outside the selection, or on the only selected row, are unchanged for every row kind", async ({
  page,
}) => {
  await setUp(page);
  for (const kind of Object.keys(rows) as (keyof typeof rows)[])
    expect(await menuOf(page, rows[kind]), kind).toEqual(single[kind]);

  // A selection of several rows elsewhere leaves menus on rows outside it as they are.
  await treeItem(page, "List pets").click();
  await treeItem(page, "Get pet image").click({ modifiers: ["Meta"] });
  await expect(page.getByRole("treeitem", { selected: true })).toHaveCount(2);
  for (const kind of Object.keys(rows) as (keyof typeof rows)[])
    expect(await menuOf(page, rows[kind]), kind).toEqual(single[kind]);

  // The only selected row keeps its menu (a request in it could already run the selection).
  await treeItem(page, "Create pet").click();
  expect(await menuOf(page, "Create pet")).toEqual([
    "Open",
    "Run selection",
    ...single.request.slice(1),
  ]);
  await treeItem(page, ".env").click();
  expect(await menuOf(page, ".env")).toEqual(single.environmentFile);
});

test("menus on rows of a selection of several rows leave out the single-row actions, for every row kind", async ({
  page,
}) => {
  await setUp(page);
  for (const label of Object.values(rows))
    await treeItem(page, label).click({ modifiers: ["Meta"] });
  await expect(page.getByRole("treeitem", { selected: true })).toHaveCount(5);

  for (const kind of Object.keys(rows) as (keyof typeof rows)[])
    expect(await menuOf(page, rows[kind]), kind).toEqual(several[kind]);
});

test("the danger group stays last with Discard changes, and Update import… is left out of a selection of several rows", async ({
  page,
}) => {
  await openApp(page, "?openapiImport=1");
  // An unsaved edit in pets.http.
  await openRequest(page, ["api", "pets.http"], "List pets");
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("?x=1");
  await expect(treeItem(page, "pets.http").locator(".dot")).toBeVisible();

  expect(await menuOf(page, "swagger-petstore")).toContain("Update import…");
  await treeItem(page, "swagger-petstore").click({ modifiers: ["Meta"] });
  await treeItem(page, "pets.http").click({ modifiers: ["Meta"] });

  // Discard changes acts on the selection, which holds the unsaved pets.http.
  expect(await menuOf(page, "swagger-petstore")).toEqual([
    ...several.folder.slice(0, -1),
    "Discard changes",
    "Move to Trash",
  ]);
  expect(await menuOf(page, "pets.http")).toEqual([
    "Run selection",
    "Save",
    "---",
    ...SET,
    "---",
    ...COPY,
    "---",
    "Discard changes",
    "Move to Trash",
  ]);
});

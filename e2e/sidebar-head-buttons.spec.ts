// The sidebar header holds only the view switch and Collapse sidebar, on the tab bar's
// centre line, so the two rows read as one (docs/controls.md "Explorer"). The Explorer's
// own controls sit beside its search box (New) and under its tree (Collapse all, Show all
// files). Every icon sits a whole pixel in from its button's edges; half a pixel in, it's
// drawn a pixel off-centre.
import { expect, test } from "@playwright/test";
import { newButton, openApp, showAllFilesButton } from "./helpers";

test("the sidebar header holds the view switch and Collapse sidebar alone, centred on the tab bar's line", async ({ page }) => {
  await openApp(page);
  const buttons = await page.locator(".sidebar .head button.icon-btn").evaluateAll((bs) =>
    bs.map((b) => {
      const r = b.getBoundingClientRect();
      const s = b.querySelector("svg")!.getBoundingClientRect();
      return { label: b.getAttribute("aria-label")!, inset: [s.x - r.x, r.right - s.right, s.y - r.y, r.bottom - s.bottom] };
    }),
  );
  expect(buttons.map((b) => b.label)).toEqual(["Collapse sidebar"]);
  for (const b of buttons) {
    const [l, r, t, btm] = b.inset;
    expect([l, t], b.label).toEqual([r, btm]);
    expect(Number.isInteger(l) && Number.isInteger(t), `${b.label}: icon inset ${l}, ${t}`).toBe(true);
  }

  const middle = async (l: import("@playwright/test").Locator) => {
    const b = (await l.boundingBox())!;
    return b.y + b.height / 2;
  };
  const line = await middle(page.getByRole("button", { name: "New request", exact: true }));
  expect(await middle(page.locator(".sidebar .head").getByRole("button", { name: "Collapse sidebar" }))).toBe(line);
  expect(await middle(page.locator(".sidebar .views"))).toBe(line);
  // The header ends where the tab bar does, divider and all.
  const head = (await page.locator(".sidebar .head").boundingBox())!;
  const tabs = (await page.locator(".tabbar").boundingBox())!;
  expect(head.y + head.height).toBe(tabs.y + tabs.height);
});

test("New sits at the search box's end and Collapse all and Show all files under the tree", async ({ page }) => {
  await openApp(page);
  const search = (await page.locator(".sidebar .search").boundingBox())!;
  const plus = (await newButton(page).boundingBox())!;
  expect(plus.x).toBeGreaterThan(search.x + search.width);
  expect(plus.y + plus.height / 2).toBe(search.y + search.height / 2);
  expect(plus.x + plus.width).toBeLessThanOrEqual(280);

  const tree = (await page.getByRole("tree", { name: "Explorer" }).boundingBox())!;
  for (const control of [page.locator(".sidebar .foot").getByRole("button", { name: "Collapse all" }), showAllFilesButton(page)]) {
    const box = (await control.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(tree.y + tree.height);
  }
});

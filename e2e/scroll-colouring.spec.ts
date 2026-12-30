// Text stays coloured while a long response is scrolled steadily
// (src/lib/codemirror/parseAhead.ts), rather than showing plain until
// CodeMirror's background parse catches up with it.
import { expect, test } from "@playwright/test";
import { openApp, openRequest } from "./helpers";

test("scrolling through a long response never shows uncoloured text", async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => (window as unknown as { __mock: { preparePerf(jsonBytes: number): void } }).__mock.preparePerf(300_000));
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.keyboard.press("Meta+Enter");
  await expect(page.locator(".body .cm-content")).toContainText('"items": [');

  // Well past the 100,000 characters CodeMirror parses ahead by itself (about 105,000 px).
  const { plain, top } = await page.evaluate(async () => {
    const s = document.querySelector<HTMLElement>(".body .cm-scroller")!;
    const plain: number[] = [];
    for (let frame = 0; frame < 120; frame++) {
      s.scrollTop += 1500;
      // The timeout runs once the frame is painted: what it finds is what showed.
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
      const box = s.getBoundingClientRect();
      const uncoloured = [...s.querySelectorAll(".cm-line")].some((line) => {
        const r = line.getBoundingClientRect();
        return r.bottom > box.top && r.top < box.bottom && !!line.textContent?.trim() && !line.querySelector("span[class]");
      });
      if (uncoloured) plain.push(frame);
    }
    return { plain, top: s.scrollTop };
  });
  expect(top).toBeGreaterThan(150_000);
  expect(plain, "frames with uncoloured text").toEqual([]);
});

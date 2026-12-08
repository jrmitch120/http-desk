// Shared helpers for the Terminal tab tests (terminal-name.spec.ts, terminal-title.spec.ts).
// The mock's fake Terminals (src/dev/mock.ts) run `zsh`; `window.__mock` lets a
// test read them, tell one which program is in its foreground, make one print or
// make its shell exit.
import { expect, type Locator, type Page } from "@playwright/test";

/** A fake Terminal, as `__mock.terminals` lists it. */
export type FakeTerminal = { id: number; written: string };

/** The part of `window.__mock` the Terminal tab tests use. */
export type TerminalMock = {
  terminals: FakeTerminal[];
  terminalForegroundAsked: number[];
  terminalExit: (id: number, code: number | null) => void;
  terminalOutput: (id: number, bytes: Uint8Array) => void;
  terminalProgram: (id: number, program: string | null) => void;
};

/** Reads `window.__mock` in the page with `read`, which runs there (so it can use nothing from the test). */
export function mock<T>(page: Page, read: (m: TerminalMock) => T): Promise<T> {
  return page.evaluate(`(${read})(window.__mock)`) as Promise<T>;
}

/** The ids of the fake Terminals running now. */
export function running(page: Page): Promise<number[]> {
  return mock(page, (m) => m.terminals.map((t) => t.id));
}

/** Terminal `id` has `name` running in its foreground; null: only its shell again. */
export async function program(page: Page, id: number, name: string | null): Promise<void> {
  await page.evaluate(([i, n]) => (window as unknown as { __mock: TerminalMock }).__mock.terminalProgram(i as number, n as string | null), [id, name]);
}

/** The Terminal panel. */
export function panel(page: Page): Locator {
  return page.getByRole("region", { name: "Terminal" });
}

/** The showing Terminal's input (xterm.js's own text field). */
export function input(page: Page): Locator {
  return panel(page).getByRole("textbox", { name: "Terminal input" });
}

/** The showing Terminal's screen, as drawn. */
export function screen(page: Page): Locator {
  return panel(page).locator(".xterm-rows");
}

/** The Terminal panel's tab strip. */
export function strip(page: Page): Locator {
  return page.getByRole("tablist", { name: "Terminals" });
}

/** The Terminals' tabs, in order. */
export function tabs(page: Page): Locator {
  return strip(page).getByRole("tab");
}

/** The field a tab shows while its Terminal is being renamed. */
export function field(page: Page): Locator {
  return strip(page).getByRole("textbox", { name: "Terminal name" });
}

/** Shows the Terminal panel and starts `count` Terminals, each typed into with its number; the last is the active one. */
export async function startTerminals(page: Page, count: number): Promise<void> {
  await page.keyboard.press("Control+`");
  for (let n = 1; n <= count; n++) {
    if (n > 1) await page.keyboard.press("Control+Shift+Backquote");
    await expect(tabs(page)).toHaveCount(n);
    await expect(input(page)).toBeFocused();
    await expect.poll(() => running(page)).toHaveLength(n);
    await page.keyboard.type(`terminal ${n}`);
    await expect(screen(page)).toContainText(`terminal ${n}`);
  }
  await expect(tabs(page)).toHaveText(Array(count).fill("zsh"));
}

/** Gives the `n`th Terminal (from 0) the name `name` by double-clicking its tab. */
export async function rename(page: Page, n: number, name: string): Promise<void> {
  await tabs(page).nth(n).dblclick();
  await field(page).fill(name);
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveCount(0);
}

/** Expects the tooltip of the `n`th tab (from 0) to come to say `text`, hovering it afresh until it does. */
export async function expectTooltip(page: Page, n: number, text: string): Promise<void> {
  await expect(async () => {
    await page.mouse.move(0, 0);
    await tabs(page).nth(n).locator(".name").hover();
    await expect(page.getByRole("tooltip")).toHaveText(text, { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
}

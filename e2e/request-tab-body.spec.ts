// The Request tab's body (#352): what the request echoes (`SentRequest.bodyEcho`, #351),
// so a file that isn't text, whole or as a multipart part, is one line naming it and its
// size, never its bytes; text is as sent. An opened History entry's request shows it
// the same way, masked; one recorded before the echo was kept shows its body as before.
// `?uploads=1` adds uploads/upload.http, whose requests read ./credit-card-agreement.pdf
// (227589 bytes, not text) and ./note.txt; `?asSent=1` makes the response carry the
// request as it went out.
import { expect, test, type Page } from "@playwright/test";
import { openApp, openRequest } from "./helpers";

const PDF_LINE = "< ./credit-card-agreement.pdf (227589 bytes)";
const status = (page: Page) => page.locator(".statusbar").first();
const historyButton = (page: Page) => page.getByRole("radiogroup", { name: "Response pane" }).getByRole("radio", { name: "History" });

async function send(page: Page) {
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(status(page).locator(".metric", { hasText: "Size" })).toBeVisible({ timeout: 5000 });
}

/** The latest History entry of the open request, opened on its Request tab. */
async function entryRequestTab(page: Page) {
  await historyButton(page).click();
  await page.locator(".viewer").getByRole("list", { name: "History entries" }).getByRole("listitem").first().click();
  const entry = page.getByRole("region", { name: "History entry" });
  await entry.getByRole("radio", { name: /^Request/ }).click();
  return entry;
}

test("a binary body shows as one line naming its file and size, under the size sent", async ({ page }) => {
  await openApp(page, "?uploads=1&asSent=1");
  await openRequest(page, ["uploads", "upload.http"], "Upload agreement");
  await send(page);

  await page.getByRole("radio", { name: "Request" }).click();

  await expect(page.locator(".sent-body")).toHaveText(PDF_LINE);
  await expect(page.locator(".sent-body-title").first()).toHaveText("Body · 222.3 KB");
});

test("a multipart body shows its text parts as sent and a binary file part as one line", async ({ page }) => {
  await openApp(page, "?uploads=1&asSent=1");
  await openRequest(page, ["uploads", "upload.http"], "Upload agreement with a note");
  await send(page);

  await page.getByRole("radio", { name: "Request" }).click();

  const body = page.locator(".sent-body");
  await expect(body).toContainText('{"token":"dev-token-123"}');
  await expect(body).toContainText("Signed by Jo");
  await expect(body).toContainText(PDF_LINE);
  await expect(body).not.toContainText("%PDF");
});

test("an opened History entry shows the echo, its Secret masked", async ({ page }) => {
  await openApp(page, "?uploads=1&asSent=1");
  await openRequest(page, ["uploads", "upload.http"], "Upload agreement with a note");
  await send(page);

  const entry = await entryRequestTab(page);

  const body = entry.locator(".sent-body");
  await expect(body).toContainText('{"token":"••••••••"}');
  await expect(body).toContainText("Signed by Jo");
  await expect(body).toContainText(PDF_LINE);
  await expect(body).not.toContainText("%PDF");
});

test("a History entry recorded before the echo was kept shows its body as before", async ({ page }) => {
  await openApp(page, "?uploads=1&asSent=1");
  await openRequest(page, ["uploads", "upload.http"], "Upload agreement with a note");
  await send(page);
  // As an entry recorded before #351: its request has no echo, and keeps its body's
  // bytes made text (History keeps a binary body as its echo alone since #353).
  await page.evaluate((pdfLine) => {
    const entries = JSON.parse(sessionStorage.getItem("httpdesk-mock-history")!);
    for (const e of entries)
      for (const r of [e.request, e.response?.request])
        if (r) {
          r.bodyPreview = r.bodyEcho.replace(pdfLine, "%PDF-1.7\n%\ufffd\ufffd\ufffd\ufffd");
          delete r.bodyEcho;
        }
    sessionStorage.setItem("httpdesk-mock-history", JSON.stringify(entries));
  }, PDF_LINE);
  await page.reload();
  await openRequest(page, ["uploads", "upload.http"], "Upload agreement with a note");

  const entry = await entryRequestTab(page);

  const body = entry.locator(".sent-body");
  await expect(body).toContainText('{"token":"••••••••"}');
  await expect(body).toContainText("%PDF");
  await expect(body).not.toContainText(PDF_LINE);
});

test("a text body over 64 KB is cut as before, saying how many bytes were sent", async ({ page }) => {
  await openApp(page, "?asSent=1");
  // Create pet's body made 70000 bytes, as another editor would.
  await page.evaluate(() => {
    const mock = (window as unknown as { __mock: { files: Record<string, { requests: { body: { text: string } }[] }>; writeFile: (p: string, f: unknown) => void } }).__mock;
    const file = mock.files["/demo/api/pets.http"];
    file.requests[1].body.text = `{"name": "${"x".repeat(70_000 - 12)}"}`;
    mock.writeFile("/demo/api/pets.http", file);
  });
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await send(page);

  await page.getByRole("radio", { name: "Request" }).click();

  await expect(page.locator(".sent-body")).toContainText("… (70000 bytes total)");
  expect((await page.locator(".sent-body").textContent())?.length).toBeLessThan(66_000);
});

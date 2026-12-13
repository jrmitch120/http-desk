// #349 (ADR-0016): on Windows, a command from a Terminal that names a file in another
// letter case than the workspace has it on disk finds that file, as Windows would; a
// file that isn't there is `not-found`, and one outside the workspace is still refused.
// macOS and Linux compare paths as written. The OS is forced with `?platform=`, and
// the mock's workspace is /demo. (How paths compare is workspacePath.test.ts's.)
import { expect, test, type Page } from "@playwright/test";
import { activeTab, answered, forwarded, openApp, refusal, requestTabs as tabs, sentRequests, terminalCommand } from "./helpers";

const open = (page: Page, args: Record<string, unknown>) => terminalCommand(page, forwarded("open", args));
const send = (page: Page, file: string, request: string) => forwarded("send", { file, request, full: false });
const response = (page: Page, file: string, request: string) => forwarded("response", { file, request, full: false });

test("on Windows, open finds a request and a file named in another letter case, answering as the workspace spells them", async ({ page }) => {
  await openApp(page, "?platform=windows");

  expect(await open(page, { file: "/DEMO/Api/Pets.HTTP", request: "Create pet" })).toEqual({ result: { file: "/demo/api/pets.http", request: "Create pet" } });
  await expect(activeTab(page)).toContainText("Create pet");

  expect(await open(page, { file: "/Demo/API/pets.http", line: 1 })).toEqual({ result: { file: "/demo/api/pets.http", line: 1 } });
  await expect(tabs(page)).toHaveCount(1);
});

test("on Windows, send and response find a request named in another letter case, as one request", async ({ page }) => {
  await openApp(page, "?platform=windows");

  const sent = await answered(page, send(page, "/DEMO/API/PETS.HTTP", "List pets"));
  expect(sent.response.status).toBe(200);
  expect(await sentRequests(page)).toHaveLength(1);

  const held = await answered(page, response(page, "/demo/api/pets.http", "List pets"));
  expect(held.response.status).toBe(200);
  const again = await answered(page, response(page, "/Demo/Api/Pets.http", "List pets"));
  expect(again.response.status).toBe(200);
  await expect(tabs(page)).toHaveCount(1);
});

test("on Windows, a missing file named in another case is not found, and a file outside the workspace is still refused", async ({ page }) => {
  await openApp(page, "?platform=windows");

  expect(await open(page, { file: "/DEMO/api/Orders.http", request: "List orders" })).toEqual({
    error: { code: "not-found", message: "There's no file api/Orders.http in the workspace." },
  });
  expect((await refusal(page, send(page, "/DEMO/API/nothing.http", "List pets"))).code).toBe("not-found");
  expect((await open(page, { file: "/Elsewhere/pets.http", request: "List pets" }) as { error: { code: string } }).error.code).toBe("outside-workspace");
  expect((await open(page, { file: "/DEMO/api/../../elsewhere/pets.http", line: 1 }) as { error: { code: string } }).error.code).toBe("outside-workspace");
  expect((await refusal(page, send(page, "/DEMOS/api/pets.http", "List pets"))).code).toBe("outside-workspace");

  await expect(tabs(page)).toHaveCount(0);
  expect(await sentRequests(page)).toEqual([]);
});

for (const os of ["mac", "linux"]) {
  test(`on ${os}, a file named in another letter case is outside the workspace, as before`, async ({ page }) => {
    await openApp(page, `?platform=${os}`);

    expect(await open(page, { file: "/DEMO/api/pets.http", request: "Create pet" })).toEqual({
      error: { code: "outside-workspace", message: "/DEMO/api/pets.http isn't in the workspace." },
    });
    expect((await refusal(page, send(page, "/demo/API/pets.http", "List pets"))).code).toBe("not-found");
    expect((await refusal(page, response(page, "/demo/api/Pets.http", "List pets"))).code).toBe("not-found");
    await expect(tabs(page)).toHaveCount(0);
  });
}

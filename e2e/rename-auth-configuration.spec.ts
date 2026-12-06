// Renaming an Auth configuration (#305): Rename in the Environments modal's Auth
// configurations opens a form modelled on Rename variable. It renames the configuration
// in every environment of the folder's env file that has it, saved at once, and with
// "Update references" (on by default) rewrites each `$auth.token("name")` and
// `$auth.idToken("name")` in the Request files that get the configuration from that env
// file (ADR 0004). Files without unsaved edits are saved at once; one with unsaved edits
// gets the rename in memory and stays unsaved. The mocked `local` environment has Auth
// configuration `api`; the tests write references to it into pets.http and jetbrains.http.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, dialogSettled, fileText, LOCAL_SECURITY, mockState, openApp, openRequest, tab, treeItem, urlBar, writeFileText } from "./helpers";

const PETS = "/demo/api/pets.http";
const JETBRAINS = "/demo/samples/jetbrains.http";
const ref = (name: string) => `{{$auth.token("${name}")}}`;
const idRef = (name: string) => `{{$auth.idToken("${name}")}}`;

const modal = (page: Page) => dialog(page, "Environments");
const names = (page: Page) => modal(page).getByRole("listbox", { name: "Auth configurations" }).getByRole("option");
const files = (form: Locator) => form.getByRole("list", { name: "Files to update" });

/**
 * Writes references to `name` "on disk": List pets sends it as its Bearer token and
 * Create pet sends its ID token in a header (pets.http); Post with JSON body sends it
 * as its Bearer token (jetbrains.http). The texts written, by path.
 */
async function writeReferences(page: Page, name = "api"): Promise<Record<string, string>> {
  const pets = (await fileText(page, PETS))
    .replace("Bearer {{token}}", `Bearer ${ref(name)}`)
    .replace("Content-Type: application/json\n", `Content-Type: application/json\nX-Id: ${idRef(name)}\n`);
  const jetbrains = (await fileText(page, JETBRAINS)).replace("Bearer {{token}}", `Bearer ${ref(name)}`);
  await writeFileText(page, PETS, pets);
  await writeFileText(page, JETBRAINS, jetbrains);
  return { [PETS]: pets, [JETBRAINS]: jetbrains };
}

/** Opens the Environments modal on `environment`'s Auth configurations (of `folder`, if given) and clicks Rename on the one shown. */
async function startRename(page: Page, environment = "local", folder?: string): Promise<Locator> {
  await page.getByRole("button", { name: "Manage environments" }).click();
  if (folder) {
    await modal(page).getByRole("combobox", { name: "Folder" }).click();
    await page.getByRole("option", { name: folder, exact: true }).click();
  }
  await modal(page).locator("aside .env", { hasText: environment }).click();
  await modal(page).getByRole("radio", { name: /^Auth configurations/ }).click();
  await modal(page).getByRole("button", { name: "Rename Auth configuration" }).click();
  const form = dialog(page, "Rename Auth configuration");
  await expect(form).toBeVisible();
  return form;
}

/** `Security.Auth` of `environment` in the root's shared env file as last saved. */
async function savedAuth(page: Page, environment: string): Promise<Record<string, unknown> | undefined> {
  const env = await mockState(page, "envFiles");
  return (env.shared[environment]?.Security as { Auth?: Record<string, unknown> } | undefined)?.Auth;
}

test("Rename lists the files to update, and renames the configuration and both kinds of reference, in files that aren't open too", async ({ page }) => {
  await openApp(page);
  const before = await writeReferences(page);
  const form = await startRename(page);
  const name = form.getByLabel("New name");
  await expect(name).toHaveValue("api");
  await expect(name).toBeFocused();
  await expect(form.getByRole("checkbox", { name: "Update references" })).toBeChecked();
  await expect(form.locator("footer")).toContainText("Saves immediately · no undo");
  // Nothing to preview until a new name is given: the button says so.
  await expect(form.getByRole("region", { name: "References to update" })).toHaveCount(0);
  await expect(form.locator("footer .btn.primary")).toBeDisabled();
  await expect(form.locator("footer .btn.primary")).toHaveAccessibleName("Enter a new name");
  await dialogSettled(form);
  const width = (await form.locator("footer .btn.primary").boundingBox())!.width;

  await name.fill("pets");
  await expect(form.locator("footer .btn.primary")).toHaveAccessibleName("Rename");
  // The label is sized for both, so the buttons beside it don't move.
  expect((await form.locator("footer .btn.primary").boundingBox())!.width).toBe(width);
  await expect(files(form).getByRole("listitem")).toHaveText([/api\/pets\.http\s*2 requests/, /samples\/jetbrains\.http\s*1 request/]);
  await expect(form.getByRole("region", { name: "References to update" }).getByRole("status")).toHaveText('Every $auth.token("api") and $auth.idToken("api") is updated in 2 files.');
  await form.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByText("Renamed Auth configuration api to pets in the workspace root and 2 files.")).toBeVisible();

  // The env file is saved at once, and only the references changed in the files, both saved.
  expect(await savedAuth(page, "local")).toEqual({ pets: LOCAL_SECURITY.Security.Auth.api });
  for (const path of [PETS, JETBRAINS]) expect(await fileText(page, path)).toBe(before[path].replaceAll('("api")', '("pets")'));
  // The modal shows the renamed configuration, saved.
  await expect(names(page).locator(".config-name")).toHaveText(["pets"]);
  await expect(modal(page)).toContainText(`Used in a request as ${ref("pets")}`);
  await expect(modal(page).getByRole("button", { name: "Save", exact: true })).toBeDisabled();
});

test("a file with unsaved edits gets the rename and stays unsaved; the other is saved", async ({ page }) => {
  await openApp(page);
  const before = await writeReferences(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("?limit=5");
  await expect(tab(page, "List pets").locator(".dot")).toBeVisible();

  const form = await startRename(page);
  await form.getByLabel("New name").fill("pets");
  // Said before, where it matters.
  await expect(form.getByRole("region", { name: "References to update" }).getByRole("list", { name: "Notes" })).toHaveText("pets.http has unsaved edits: it gets the change and stays unsaved.");
  await form.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByText("Renamed Auth configuration api to pets in the workspace root and 2 files. pets.http had unsaved edits, so it was left unsaved.")).toBeVisible();

  expect(await fileText(page, JETBRAINS)).toBe(before[JETBRAINS].replaceAll('("api")', '("pets")'));
  expect(await fileText(page, PETS)).toBe(before[PETS]);
  await page.keyboard.press("Escape");
  await expect(modal(page)).toHaveCount(0);
  await expect(tab(page, "List pets").locator(".dot")).toBeVisible();
  await page.locator(".subtab", { hasText: "Auth" }).click();
  // A whole reference shows as OAuth 2.0 (#301), which has no Token field: read the line as written.
  await expect(page.locator(".auth .preview code")).toHaveText(`Authorization: Bearer ${ref("pets")}`);
});

test("without Update references only the configuration is renamed; an existing name is refused", async ({ page }) => {
  await openApp(page, "?handWrittenAuth=1");
  const before = await writeReferences(page);
  const form = await startRename(page);
  const name = form.getByLabel("New name");
  // The error takes the help line's place: nothing below it moves (stable layout).
  const below = async () => (await form.getByRole("checkbox", { name: "Update references" }).boundingBox())!.y - (await name.boundingBox())!.y;
  await dialogSettled(form);
  const before_ = await below();
  await name.fill("legacy");
  await expect(form.getByRole("alert")).toHaveText('This environment already has an Auth configuration named "legacy".');
  await expect(form.getByRole("button", { name: "Rename", exact: true })).toBeDisabled();
  expect(await below()).toBe(before_);
  await name.fill('pets "v2"');
  await expect(form.getByRole("alert")).toContainText("A name can't contain quotes, commas, brackets or braces");
  expect(await below()).toBe(before_);

  await name.fill("pets");
  await expect(form.getByRole("alert")).toHaveText("");
  expect(await below()).toBe(before_);
  await form.getByRole("checkbox", { name: "Update references" }).click();
  await expect(files(form)).toHaveCount(0);
  await form.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(form).toHaveCount(0);

  expect(Object.keys((await savedAuth(page, "local")) ?? {})).toEqual(["pets", "legacy", "password", "fixed"]);
  for (const path of [PETS, JETBRAINS]) expect(await fileText(page, path)).toBe(before[path]);
  await expect(page.getByText("Renamed Auth configuration api to pets in the workspace root.")).toBeVisible();
});

test("only files that get the configuration from the renamed one's env file change; a nearer folder's same-named one is left alone", async ({ page }) => {
  // api/ has env files of its own whose `local` has another `api`: pets.http gets that one.
  await openApp(page, "?folderEnvs=1&folderAuth=1");
  const before = await writeReferences(page);

  let form = await startRename(page);
  await form.getByLabel("New name").fill("root-api");
  await expect(files(form).getByRole("listitem")).toHaveText([/samples\/jetbrains\.http\s*1 request/]);
  await form.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(form).toHaveCount(0);
  expect(await fileText(page, JETBRAINS)).toBe(before[JETBRAINS].replaceAll('("api")', '("root-api")'));
  expect(await fileText(page, PETS)).toBe(before[PETS]);
  await page.keyboard.press("Escape");

  // Renaming api/'s own `api` changes pets.http only.
  form = await startRename(page, "local", "api/");
  await expect(form).toContainText("every environment of api/");
  await form.getByLabel("New name").fill("pets-api");
  await expect(files(form).getByRole("listitem")).toHaveText([/api\/pets\.http\s*2 requests/]);
  await form.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(form).toHaveCount(0);
  expect(await fileText(page, PETS)).toBe(before[PETS].replaceAll('("api")', '("pets-api")'));
  expect(await fileText(page, JETBRAINS)).toBe(before[JETBRAINS].replaceAll('("api")', '("root-api")'));
  const local = (await mockState(page, "folderPairs")).api.environments.find((e) => e.name === "local") as { authConfigurations?: { name: string }[] };
  expect(local.authConfigurations?.map((c) => c.name)).toEqual(["pets-api"]);
  expect(Object.keys((await savedAuth(page, "local")) ?? {})).toEqual(["root-api"]);
});

test("the rename is refused, with nothing changed, while a file it would rewrite has text that doesn't parse", async ({ page }) => {
  await openApp(page);
  const before = await writeReferences(page);
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await page.getByRole("button", { name: "View file as text" }).click();
  const line = page.locator(".file-view .file-code .cm-line", { hasText: "POST {{baseUrl}}/pets" });
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and more");
  await expect(page.locator(".file-view .file-code .cm-underline-error")).toContainText(" and more");

  const form = await startRename(page);
  await form.getByLabel("New name").fill("pets");
  await form.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByText(/doesn't parse.*Fix the text, or save the file and choose what to keep\./)).toBeVisible();
  expect(await savedAuth(page, "local")).toEqual({ api: LOCAL_SECURITY.Security.Auth.api });
  expect(await fileText(page, JETBRAINS)).toBe(before[JETBRAINS]);
  await expect(names(page).locator(".config-name")).toHaveText(["api"]);
});

test("when the env file can't be saved, nothing else changes", async ({ page }) => {
  await openApp(page);
  const before = await writeReferences(page);
  const form = await startRename(page);
  await form.getByLabel("New name").fill("pets");
  await page.evaluate(() => ((window as unknown as { __mock: { envSaveFails: boolean } }).__mock.envSaveFails = true));
  await form.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByText(/Could not save environments: .*Permission denied/)).toBeVisible();
  for (const path of [PETS, JETBRAINS]) expect(await fileText(page, path)).toBe(before[path]);
  await expect(names(page).locator(".config-name")).toHaveText(["api"]);
});

test("unsaved environment changes are saved first, if the user agrees", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Manage environments" }).click();
  await modal(page).locator("aside .env", { hasText: "local" }).click();
  await modal(page).getByRole("radio", { name: /^Auth configurations/ }).click();
  await modal(page).getByRole("button", { name: "New Auth configuration" }).click();
  const ask = dialog(page, "New Auth configuration");
  await ask.getByRole("textbox", { name: "Name" }).fill("orders");
  await ask.getByRole("button", { name: "Create" }).click();
  await expect(names(page).locator(".config-name")).toHaveText(["api", "orders"]);
  // Complete, so Save takes it.
  const fields = modal(page).getByRole("group", { name: "Auth configuration orders", exact: true });
  for (const [label, text] of [["Token URL", "https://id.example.com/token"], ["Client ID", "orders"], ["Client Secret", "s3cr3t"]]) {
    await fields.getByRole("textbox", { name: label, exact: true }).click();
    await page.keyboard.type(text);
  }

  await modal(page).getByRole("button", { name: "Rename Auth configuration" }).click();
  await dialog(page, "Save changes first?").getByRole("button", { name: "Cancel" }).click();
  await expect(dialog(page, "Rename Auth configuration")).toHaveCount(0);

  await modal(page).getByRole("button", { name: "Rename Auth configuration" }).click();
  await dialog(page, "Save changes first?").getByRole("button", { name: "Save" }).click();
  const form = dialog(page, "Rename Auth configuration");
  await expect(form.getByLabel("New name")).toHaveValue("orders");
  expect(Object.keys((await savedAuth(page, "local")) ?? {})).toEqual(["api", "orders"]);
  await form.getByLabel("New name").fill("shop");
  await form.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(form).toHaveCount(0);
  // The renamed one stays shown.
  await expect(names(page).locator(".config-name")).toHaveText(["api", "shop"]);
  await expect(modal(page).locator(".list-row.current .config-name")).toHaveText("shop");
  expect(Object.keys((await savedAuth(page, "local")) ?? {})).toEqual(["api", "shop"]);
});

test("an Orphaned tab keeps its request as it was", async ({ page }) => {
  await openApp(page);
  await writeReferences(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  // Another editor removes List pets: its tab is left Orphaned, with the reference.
  await page.evaluate((path) => {
    type Mock = { files: Record<string, { requests: { name: string }[] }>; changeFile(path: string, file: unknown): Promise<void> };
    const mock = (window as unknown as { __mock: Mock }).__mock;
    const file = mock.files[path];
    return mock.changeFile(path, { ...file, requests: file.requests.filter((r) => r.name !== "List pets") });
  }, PETS);
  await expect(tab(page, "List pets")).toHaveClass(/\borphaned\b/);

  const form = await startRename(page);
  await form.getByLabel("New name").fill("pets");
  await expect(files(form).getByRole("listitem")).toHaveText([/api\/pets\.http\s*1 request/, /samples\/jetbrains\.http\s*1 request/]);
  await form.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(form).toHaveCount(0);
  await page.keyboard.press("Escape");
  await tab(page, "List pets").click();
  await page.locator(".subtab", { hasText: "Auth" }).click();
  // A whole reference shows as OAuth 2.0 (#301), which has no Token field: read the line as written.
  await expect(page.locator(".auth .preview code")).toHaveText(`Authorization: Bearer ${ref("api")}`);
  await expect(treeItem(page, "List pets")).toHaveCount(0);
});

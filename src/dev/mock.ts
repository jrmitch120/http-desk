// Dev-only: lets the UI run in a plain browser (`pnpm dev`, open localhost:1420)
// for visual testing. `.http` text is parsed and rendered by the real core, built
// to WASM (./textCore.ts), so the sample files are plain `.http` text. Never
// bundled in production builds (imported behind `import.meta.env.DEV`).
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { invokeCore } from "./textCore";
import petsText from "./pets.http?raw";
import jetbrainsText from "./jetbrains.http?raw";
import { displayName, hasScripts, promptMasked, requestPrompts, segments } from "../lib/http";
import { responseRedirects } from "../lib/scripts";
import { requestVariableReads } from "../lib/checks";
import { toSendError } from "../lib/sendError";
import { authReference } from "../lib/authReference";
import { acquiredToken, acquireForSend, heldReferences, acquireToken, authProblemForSend, clearAcquiredTokens, discardToken, heldTokens, lastTokenRequest, signInConfiguration, signInForAction, signInForSend, signInForTest, testConfiguration, tokenRequests, tokenStatus } from "./mockAuth";
import { environmentMissing, unreadSharedAuth, redirectNotRun, scriptFileMissing, scriptFileOutside, sentWithoutScripts, UNTRUSTED_MESSAGE, unsentMessage } from "./coreMessages";
import { bmpImage, largeHttpFile, largeJson, toBase64 } from "./perfFixtures";
import type { BodyFetchView } from "../lib/api";
import { currentOS, forceOS } from "../lib/platform";
import capabilities from "../../src-tauri/capabilities/default.json";
import { envVariables, isDynamic, makeVarProvider, MASK, requestVariable, SECRET_CLOSE, SECRET_OPEN } from "../lib/vars";
import type { AgentInstructionsPlan, AuthPart, Environment, EnvironmentSet, ExchangeShape, FileProblems, OpenText, PortabilityMark, RequestProblems, HistoryBodyKept, HistoryEntry, HistoryEntryLink, HistoryQuery, HistorySummary, HttpFile, HttpResponse, JsonShape, MessageShape, Request, ResponseCookie, ResponseKind, RunRequestReport, SendError, SendErrorKind, SendOrigin, SentRequest, StoredCookie, ServerUrlChange, UpdateConflict } from "../lib/types";
import type { ForwardedCommand } from "../lib/terminalCommands.svelte";
import { withoutPrompt } from "../lib/askAgent";
import { terminalAt } from "../lib/terminals.svelte";

/** What the shell rejects with for a response id whose body has been released. */
const RESPONSE_GONE = "Response is no longer available";

/** The sample files, read as the shell reads them from disk. */
const pets = invokeCore<HttpFile>("parse_file", { text: petsText });
const jetbrains = invokeCore<HttpFile>("parse_file", { text: jetbrainsText });

const ROOT = "/demo";
const files: Record<string, unknown> = {
  [`${ROOT}/api/pets.http`]: pets,
  [`${ROOT}/samples/jetbrains.http`]: jetbrains,
};
// `?platform=mac|windows|linux` makes the app behave as on that OS (shortcut keys and hints),
// whatever the browser runs on.
forceOS(new URLSearchParams(location.search).get("platform"));
// `?prompts=otp One-time code;password` declares Prompt variables (`# @prompt …`) on pets.http's first request.
const promptsParam = new URLSearchParams(location.search).get("prompts");
if (promptsParam) {
  const withPrompts = structuredClone(pets);
  (withPrompts.requests[0] as { directives: unknown[] }).directives = promptsParam.split(";").map((value) => ({ name: "prompt", value }));
  files[`${ROOT}/api/pets.http`] = withPrompts;
}
// `?requestVars=1` declares File variables inside requests: List pets' own `@page = 2` and
// `@size = 10`, and Create pet's `@kind = cat`.
if (new URLSearchParams(location.search).get("requestVars") === "1") {
  const withVars = structuredClone(files[`${ROOT}/api/pets.http`] as typeof pets);
  (withVars.requests[0] as { variables: unknown[] }).variables = [
    { name: "page", value: "2" },
    { name: "size", value: "10" },
  ];
  (withVars.requests[1] as { variables: unknown[] }).variables = [{ name: "kind", value: "cat" }];
  files[`${ROOT}/api/pets.http`] = withVars;
}
// `?preScript=sign|fail` gives List pets a pre-request script: one that sets
// `signature`, or one that throws at its line 3 (the send then fails, see `send_request`).
const preScriptParam = new URLSearchParams(location.search).get("preScript");
if (preScriptParam) {
  const withScript = structuredClone(files[`${ROOT}/api/pets.http`] as typeof pets);
  const body =
    preScriptParam === "fail"
      ? '  request.variables.set("signature", "x");\n  throw new Error("no token");'
      : '  request.variables.set("signature", request.environment.get("token"));';
  (withScript.requests[0] as { preScript: string | null }).preScript = `< {%\n${body}\n%}`;
  (withScript.requests[0] as { raw: string | null }).raw = null;
  files[`${ROOT}/api/pets.http`] = withScript;
}
// `?chain=1`: Create pet is `# @name createPet`, and Get pet image reads the new pet's id
// from its latest exchange (`{{createPet.response.body.$.id}}`, a Request variable; the
// canned response has no `id`, so it matches nothing), and its first item's name in an
// X-Pet-Name header. `?chain=dup` also names Get pet image `createPet`, a duplicate.
const chainMode = new URLSearchParams(location.search).get("chain");
if (chainMode === "1" || chainMode === "dup") {
  const chained = structuredClone(files[`${ROOT}/api/pets.http`] as typeof pets);
  (chained.requests[1] as { directives: unknown[] }).directives = [{ name: "name", value: "createPet" }];
  chained.requests[2].url = "{{baseUrl}}/png/{{createPet.response.body.$.id}}";
  (chained.requests[2].headers.items as unknown[]).push({ enabled: true, name: "X-Pet-Name", value: "{{createPet.response.body.$.items[0].name}}" });
  if (chainMode === "dup") (chained.requests[2] as { directives: unknown[] }).directives = [{ name: "name", value: "createPet" }];
  files[`${ROOT}/api/pets.http`] = chained;
}
// `?globals=1`: List pets' response handler stores the Global variable `loginToken`
// (`client.global.set("loginToken", "abc123")`), and samples/jetbrains.http's "Get request
// with a header", in another file, sends it as `{{loginToken}}` in its URL.
if (new URLSearchParams(location.search).get("globals") === "1") {
  const withHandler = structuredClone(files[`${ROOT}/api/pets.http`] as typeof pets);
  const list = withHandler.requests[0] as { responseHandler: string | null; raw: unknown };
  list.responseHandler = '> {%\n    client.global.set("loginToken", "abc123");\n%}';
  list.raw = null;
  files[`${ROOT}/api/pets.http`] = withHandler;
  const withToken = structuredClone(jetbrains);
  const get = withToken.requests[0] as { url: string; raw: unknown };
  get.url = "{{host}}/get/{{loginToken}}";
  get.raw = null;
  files[`${ROOT}/samples/jetbrains.http`] = withToken;
}
// `?handlerLogs=1` has samples/jetbrains.http's response handler (Post with JSON body)
// log "Checking the status" before its test and "Done" after it.
if (new URLSearchParams(location.search).get("handlerLogs") === "1") {
  const withLogs = structuredClone(jetbrains);
  const req = withLogs.requests.find((r) => r.responseHandler?.startsWith("> {%")) as { responseHandler: string; raw: unknown };
  req.responseHandler = req.responseHandler
    .replace("> {%\n", '> {%\n    client.log("Checking the status");\n')
    .replace(/\n%\}$/, '\n    client.log("Done");\n%}');
  req.raw = null;
  files[`${ROOT}/samples/jetbrains.http`] = withLogs;
}
// `?scriptFiles=1`: List pets runs the handler file `./check-status.js` (in `scriptFiles`
// below), and Create pet references a pre-request script file that doesn't exist and a
// handler file outside the workspace.
if (new URLSearchParams(location.search).get("scriptFiles") === "1") {
  const withFiles = structuredClone(files[`${ROOT}/api/pets.http`] as typeof pets);
  const [list, create] = withFiles.requests as { preScript: string | null; responseHandler: string | null; raw: unknown }[];
  list.responseHandler = "> ./check-status.js";
  create.preScript = "< ./missing.js";
  create.responseHandler = "> ../../outside.js";
  list.raw = create.raw = null;
  files[`${ROOT}/api/pets.http`] = withFiles;
}
/** The workspace's script files (`> check.js`), by path. */
const scriptFiles: Record<string, string> = {
  [`${ROOT}/api/check-status.js`]: 'client.test("Status is 200", function () {\n  client.assert(response.status === 200, "Response status is not 200");\n});\n',
};
/** The workspace's files a request body reads (`< path`), besides its `.http` and script files. */
const bodyFiles = new Set([`${ROOT}/samples/request-form-data.json`]);
/**
 * The contents of the body files a send reads (`?uploads=1`), by path: `text` is what
 * goes out (for a binary file, one character per byte), `binary` whether it isn't text.
 */
const uploadFiles: Record<string, { binary: boolean; text: string }> = {};
/** `size` bytes that start like a PDF and aren't text, one character per byte. */
const pdfLike = (size: number) => "%PDF-1.7\n%âãÏÓ\n".padEnd(size, "\u0000\u0081ÿ\u0007");
/** `path` as a send finds it (`exec::body_file_path`): relative to the folder of the `.http` file at `filePath`, unless absolute. */
function resolveFrom(filePath: string, path: string): string {
  if (path.startsWith("/")) return path;
  const parts = filePath.slice(0, filePath.lastIndexOf("/")).split("/");
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  return parts.join("/");
}
/** The shell's `body_file_exists`, answered from the mock's own files. */
function bodyFileExists(filePath: string, path: string): boolean {
  const resolved = resolveFrom(filePath, path.trim());
  return bodyFiles.has(resolved) || Object.hasOwn(scriptFiles, resolved) || fileAt(resolved) !== undefined;
}
/** An open document's text, as the shell reads it for the Problems panel. */
const openTextOf = (doc: OpenText) => ("text" in doc ? doc.text : invokeCore<string>("file_text", { file: doc.file }));
/** Lets the page's other tasks run: the shell does this work off the page's thread, the mock on it. */
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve));
/** Like the shell's `workspace::file_problems`: the real core reads the text, and each body
 *  file (one without `{{variables}}`) is looked for among the mock's own files. A task per
 *  read, so a large file's don't hold the page's thread as one long task. */
async function fileProblemsOf(path: string, text: string): Promise<FileProblems> {
  const read = invokeCore<RequestProblems>("text_problems", { text });
  const missing = read.files.filter((f) => !f.path.includes("{{") && !bodyFileExists(path, f.path)).map((f) => f.missing);
  const problems = [...read.problems, ...missing].sort((a, b) => a.line - b.line || a.column - b.column);
  await nextTask();
  const portability = invokeCore<PortabilityMark[]>("portability_text", { text }).filter((m) => m.support === "jetbrains-only" || m.support === "vscode-only");
  // What the text reads as, for the page to find its Undefined variables and shared names in.
  const refers = text.includes("{{") || text.includes("@name");
  if (!refers) return { path, problems, portability };
  await nextTask();
  return { path, problems, portability, file: invokeCore<HttpFile>("parse_file", { text }) };
}
/** Like the core's `ScriptFiles::locate`: the script file `path` names, relative to the
 *  `.http` file at `filePath`, or (thrown) why it can't be used. */
function locateScriptFile(filePath: string | null, path: string): string {
  const parts = (filePath ? filePath.slice(0, filePath.lastIndexOf("/")) : ROOT).split("/");
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  const resolved = path.startsWith("/") ? path : parts.join("/");
  if (!resolved.startsWith(`${ROOT}/`)) throw scriptFileOutside(path);
  if (!Object.hasOwn(scriptFiles, resolved)) throw scriptFileMissing(path);
  return resolved;
}
/** The file references (`< path` / `> path`) in a pre-request script or handler. */
const fileReferences = (text: string | null, sigil: "<" | ">") =>
  (text ?? "").split("\n").flatMap((line) => {
    const rest = line.trim().startsWith(sigil) && !line.startsWith(">>") ? line.trim().slice(1).trim() : "";
    return rest && !rest.startsWith("{%") ? [rest] : [];
  });
/** The core's note on a request with `>> file` redirects (`exec::redirect_not_run`). */
const redirectNotes = (r: Request) =>
  responseRedirects(r).map((line) => {
    const [, bang, path] = /^>>(!?)\s*(.*)$/.exec(line)!;
    return redirectNotRun(bang, path.trim());
  });
// Every file "on disk", Request files and others alike (as the core's tree does, other
// files come after folders, by name). `openTree` lists the other files only while Show all
// files is on.
const tree = {
  name: "demo",
  path: ROOT,
  kind: "dir",
  children: [
    {
      name: "api",
      path: `${ROOT}/api`,
      kind: "dir",
      children: [
        { name: "check-status.js", path: `${ROOT}/api/check-status.js`, kind: "file" },
        { name: "deploy.sh", path: `${ROOT}/api/deploy.sh`, kind: "file" },
        { name: "pets.http", path: `${ROOT}/api/pets.http`, kind: "file" },
      ],
    },
    {
      name: "samples",
      path: `${ROOT}/samples`,
      kind: "dir",
      children: [
        { name: "jetbrains.http", path: `${ROOT}/samples/jetbrains.http`, kind: "file" },
        { name: "request-form-data.json", path: `${ROOT}/samples/request-form-data.json`, kind: "file" },
      ],
    },
    { name: ".env", path: `${ROOT}/.env`, kind: "file" },
    { name: "http-client.env.json", path: `${ROOT}/http-client.env.json`, kind: "file" },
    { name: "http-client.private.env.json", path: `${ROOT}/http-client.private.env.json`, kind: "file" },
  ],
};
// `?subfolder=1` adds api/v2/orders.http (List orders, Create order: pets.http's first
// two requests renamed), which the tree shows above api/pets.http, as folders go first.
if (new URLSearchParams(location.search).get("subfolder") === "1") {
  const orders = structuredClone(pets);
  const requests = orders.requests.slice(0, 2).map((r, i) => ({ ...r, name: ["List orders", "Create order"][i], url: "{{baseUrl}}/orders", raw: null }));
  files[`${ROOT}/api/v2/orders.http`] = { ...orders, requests };
  tree.children[0].children!.unshift({ name: "v2", path: `${ROOT}/api/v2`, kind: "dir", children: [{ name: "orders.http", path: `${ROOT}/api/v2/orders.http`, kind: "file" }] } as never);
}
// `?problems=1` adds problems/broken.http (a request line with a space in its URL) and
// problems/upload.http (a body read from ./missing.json, which isn't there), for the
// Problems panel.
if (new URLSearchParams(location.search).get("problems") === "1") {
  const broken = "### Search\nGET {{baseUrl}}/search for pets\nAccept: application/json\n";
  const upload = "### Upload\nPOST {{baseUrl}}/pets/upload\nContent-Type: application/json\n\n< ./missing.json\n";
  files[`${ROOT}/problems/broken.http`] = invokeCore("parse_file", { text: broken });
  files[`${ROOT}/problems/upload.http`] = invokeCore("parse_file", { text: upload });
  tree.children.splice(2, 0, {
    name: "problems",
    path: `${ROOT}/problems`,
    kind: "dir",
    children: [
      { name: "broken.http", path: `${ROOT}/problems/broken.http`, kind: "file" },
      { name: "upload.http", path: `${ROOT}/problems/upload.http`, kind: "file" },
    ],
  });
}
// `?uploads=1` adds uploads/upload.http, whose requests send ./credit-card-agreement.pdf
// (bytes that aren't text) whole and as a multipart part beside ./note.txt, for the
// Request tab's body (#352).
if (new URLSearchParams(location.search).get("uploads") === "1") {
  const upload = [
    "### Upload agreement",
    "POST {{baseUrl}}/uploads",
    "Content-Type: application/pdf",
    "",
    "< ./credit-card-agreement.pdf",
    "",
    "### Upload agreement with a note",
    "POST {{baseUrl}}/uploads",
    "Content-Type: multipart/form-data; boundary=B",
    "",
    "--B",
    'Content-Disposition: form-data; name="meta"',
    "",
    '{"token":"{{token}}"}',
    "--B",
    'Content-Disposition: form-data; name="note"; filename="note.txt"',
    "",
    "< ./note.txt",
    "--B",
    'Content-Disposition: form-data; name="file"; filename="credit-card-agreement.pdf"',
    "Content-Type: application/pdf",
    "",
    "< ./credit-card-agreement.pdf",
    "--B--",
    "",
  ].join("\n");
  files[`${ROOT}/uploads/upload.http`] = invokeCore("parse_file", { text: upload });
  uploadFiles[`${ROOT}/uploads/credit-card-agreement.pdf`] = { binary: true, text: pdfLike(227_589) };
  uploadFiles[`${ROOT}/uploads/note.txt`] = { binary: false, text: "Signed by Jo" };
  for (const path of Object.keys(uploadFiles)) bodyFiles.add(path);
  tree.children.splice(2, 0, {
    name: "uploads",
    path: `${ROOT}/uploads`,
    kind: "dir",
    children: [
      { name: "credit-card-agreement.pdf", path: `${ROOT}/uploads/credit-card-agreement.pdf`, kind: "file" },
      { name: "note.txt", path: `${ROOT}/uploads/note.txt`, kind: "file" },
      { name: "upload.http", path: `${ROOT}/uploads/upload.http`, kind: "file" },
    ],
  });
}
// `?empty=1`: the workspace has no files, so the Explorer shows its empty state.
if (new URLSearchParams(location.search).get("empty") === "1") tree.children.length = 0;
// Files a test rewrote "on disk" with `__mock.writeFile` (another editor's changes
// while the app was closed) are still there after a reload.
const SAVED_FILES = "httpdesk-mock-files";
const diskFiles: Record<string, unknown> = JSON.parse(sessionStorage.getItem(SAVED_FILES) ?? "{}");
Object.assign(files, diskFiles);
/** Puts a `.http` file model "on disk", telling the page nothing: a file that wasn't there
 *  is in the tree the next time the page asks for it, as the shell's would be. */
function writeDiskFile(path: string, file: unknown) {
  files[path] = diskFiles[path] = clone(file);
  sessionStorage.setItem(SAVED_FILES, JSON.stringify(diskFiles));
  if (!findNode(tree, path)) addNode(path, "file");
}
// `?roots=/work/shop`: opening one of these folders opens a workspace of its own there
// (a copy of the demo one, with its own paths), not the demo workspace again.
const otherRoots = new URLSearchParams(location.search).get("roots")?.split(",") ?? [];
let openRoot = ROOT;
/** What a file is to HttpDesk, as the core's `workspace::FileKind::of` says. */
function fileKindOf(path: string): "request" | "environment" | "other" {
  if (/\.(http|rest)$/i.test(path)) return "request";
  return /^http-client(\.private)?\.env\.json$/.test(nameOf(path)) ? "environment" : "other";
}
/** Whether the OS would run the file, as the core's `workspace::runs_as_program` says (the
 *  mock has no executable bits: only the extensions count). */
const runsAsProgram = (path: string) => /\.(command|sh|bat|cmd|ps1|exe|app|desktop|lnk)$/i.test(path);
/** The open workspace's tree as the shell's `tree` lists it: the demo tree, moved under
 *  `openRoot`, each file with its kind. Other files only while Show all files is on
 *  (then folders first in each folder, as the core sorts them). */
function openTree(): Node & { truncated?: boolean } {
  const allFiles = settings.showAllFiles === true;
  // `?otherFilesCap=N`: the core's cap on files listed only under Show all files (environment
  // and other files), lowered to N; past it they are left out (in tree order) and the root
  // says the tree is truncated.
  let otherRoom = Number(new URLSearchParams(location.search).get("otherFilesCap") ?? Infinity);
  let truncated = false;
  const view = (n: Node): Node => {
    const path = openRoot + n.path.slice(ROOT.length);
    if (n.kind === "file") return { ...n, path, fileKind: fileKindOf(n.path), ...(fileKindOf(n.path) === "other" && { runsAsProgram: runsAsProgram(n.path) }) };
    let shown = n.children!.filter((c) => c.kind === "dir" || allFiles || fileKindOf(c.path) === "request");
    if (allFiles) shown = [...shown.filter((c) => c.kind === "dir"), ...shown.filter((c) => c.kind !== "dir")];
    const children: Node[] = [];
    for (const c of shown) {
      if (c.kind === "file" && fileKindOf(c.path) !== "request" && otherRoom-- <= 0) truncated = true;
      else children.push(view(c));
    }
    return { ...n, path, children };
  };
  const root = { ...view(tree), name: openRoot === ROOT ? tree.name : nameOf(openRoot) };
  return truncated ? { ...root, truncated } : root;
}
/** The file at `path`, in the open workspace (an other root's files are the demo ones). */
const fileAt = (path: string) =>
  files[path] ?? (openRoot !== ROOT && path.startsWith(`${openRoot}/`) ? files[ROOT + path.slice(openRoot.length)] : undefined);
// Like the shell's Layout store: each workspace's Layout, by root; it survives a reload.
const SAVED_LAYOUTS = "httpdesk-mock-layouts";
const layouts: Record<string, unknown> = JSON.parse(sessionStorage.getItem(SAVED_LAYOUTS) ?? "{}");
let envSet = {
  shared: [{ name: "version", value: "v1", secret: false }],
  environments: [
    {
      name: "local",
      variables: [{ name: "baseUrl", value: "http://127.0.0.1:8765", secret: false }, { name: "token", value: "dev-token-123", secret: true }],
      // Its `Security.Auth`: a request uses it as `{{$auth.token("api")}}` (see mockAuth.ts).
      authConfigurations: [
        {
          name: "api",
          value: { Type: "OAuth2", "Grant Type": "Client Credentials", "Token URL": "http://127.0.0.1:8765/token", "Client ID": "demo-client", "Client Secret": "{{token}}", Scope: "pets:read" },
        },
        // `?signIn=`: one the user signs in for (see mockAuth.ts).
        ...(signInConfiguration ? [signInConfiguration] : []),
      ],
    },
    { name: "staging", variables: [{ name: "baseUrl", value: "https://staging.example.com", secret: false }] },
  ],
  // `?privateFileIgnored=false` simulates a private env file git doesn't ignore.
  privateFileIgnored: new URLSearchParams(location.search).get("privateFileIgnored") !== "false",
};
// `?moreEnvs=1`: the root's files also define `prod`, after `staging` (three environments to reorder).
if (new URLSearchParams(location.search).get("moreEnvs") === "1") {
  envSet.environments.push({ name: "prod", variables: [{ name: "baseUrl", value: "https://api.example.com", secret: false }] });
}
// `?acquireAutomatically=false`: `api` has `"Acquire Automatically": false`, so a send
// doesn't acquire its token. `?authInVariable=1`: `local` has a variable `apiToken` whose
// value is the reference to `api`, for a request that reaches it through `{{apiToken}}`.
if (new URLSearchParams(location.search).get("acquireAutomatically") === "false") {
  ((envSet.environments[0] as Environment).authConfigurations![0].value as Record<string, unknown>)["Acquire Automatically"] = false;
}
if (new URLSearchParams(location.search).get("authInVariable") === "1") {
  envSet.environments[0].variables.push({ name: "apiToken", value: '{{$auth.token("api")}}', secret: false });
}
// `?handWrittenAuth=1`: `local` also has Auth configurations as someone might write them by
// hand: `legacy`, with a literal client secret in the shared file and keys HttpDesk doesn't
// act on, and two the Environments modal's form shows read-only: `password`, with a grant
// HttpDesk doesn't support, and `fixed`, of JetBrains' `Mock` type.
if (new URLSearchParams(location.search).get("handWrittenAuth") === "1") {
  (envSet.environments[0] as Environment).authConfigurations!.push(
    {
      name: "legacy",
      value: {
        Type: "OAuth2",
        "Grant Type": "client credentials",
        "Token URL": "https://id.example.com/token",
        "Client ID": "legacy-client",
        "Client Secret": "hand-written-secret",
        "Client Credentials": "in body",
        "Custom Request Parameters": { audience: "https://api.example.com", resource: { Value: "pets", Use: "In Token Request" } },
        "Custom Request Headers": { "X-Tenant": "acme" },
      },
    },
    { name: "password", value: { Type: "OAuth2", "Grant Type": "Password", "Token URL": "https://id.example.com/token", Username: "{{user}}" } },
    { name: "fixed", value: { Type: "Mock", Token: "fixed-token-value", "ID Token": "{{idToken}}" } },
  );
}
// `?oddSwitches=1`: `local` also has `odd`, whose switches the file writes in ways the
// form's switches don't: `PKCE` as an object of settings, and `Acquire Automatically` as text.
if (new URLSearchParams(location.search).get("oddSwitches") === "1") {
  (envSet.environments[0] as Environment).authConfigurations!.push({
    name: "odd",
    value: {
      Type: "OAuth2",
      "Grant Type": "Authorization Code",
      "Auth URL": "https://idp.example.com/authorize",
      "Token URL": "https://idp.example.com/token",
      "Redirect URL": "http://localhost:8765/callback",
      "Client ID": "demo-client",
      PKCE: { "Code Challenge Method": "plain" },
      "Acquire Automatically": "false",
    },
  });
}
// `?unreadAuth=1`: the root's `$shared` has a `Security.Auth` of its own, which isn't read:
// loading the environments says so, as the core does (`EnvironmentSet.authNotices`).
const unreadAuth = new URLSearchParams(location.search).get("unreadAuth") === "1";
// `?folderEnvs=1`: api/ has env files of its own (ADR-0004). Its public file defines `local`
// with its own baseUrl (the root's private `local` token still applies: private files are
// looked up separately) and `qa`, which no other folder defines.
const folderEnvs = new URLSearchParams(location.search).get("folderEnvs") === "1";
type MockSet = typeof envSet;
type MockSource = { public: string | null; private: string | null };
type MockEnvVar = { name: string; value: string; secret: boolean };
/** Each folder's own pair of env files below the root, by folder relative to the root (the root's is `envSet`). */
const folderPairs: Record<string, MockSet> = folderEnvs
  ? {
      api: {
        shared: [],
        environments: [
          { name: "local", variables: [{ name: "baseUrl", value: "http://127.0.0.1:9001", secret: false }] },
          { name: "qa", variables: [{ name: "baseUrl", value: "https://qa.example.com", secret: false }] },
        ],
        privateFileIgnored: true,
      },
    }
  : {};
// `?folderAuth=1` (with `?folderEnvs=1`): api/'s `local` also has an Auth configuration
// `api` of its own, another configuration than the root's `api`, which api/'s requests don't get.
if (folderEnvs && new URLSearchParams(location.search).get("folderAuth") === "1") {
  (folderPairs.api.environments[0] as Environment).authConfigurations = [
    { name: "api", value: { Type: "OAuth2", "Grant Type": "Client Credentials", "Token URL": "http://127.0.0.1:9001/token", "Client ID": "api-client", Scope: "pets:write" } },
  ];
}
// ...and the tree lists api/'s pair of files (shown while Show all files is on).
if (folderEnvs) {
  tree.children[0].children!.push(
    { name: "http-client.env.json", path: `${ROOT}/api/http-client.env.json`, kind: "file" },
    { name: "http-client.private.env.json", path: `${ROOT}/api/http-client.private.env.json`, kind: "file" },
  );
}
// `?billing=1`: api/billing/ has env files of its own (its `local` adds `account`) and a Request file, invoices.http
// (List invoices, Create invoice), shown first in api/ (folders go first). Its `local`
// has no Auth configurations and its `qa` has one, `billing`, so its requests get no
// `api` in any environment (`staging` comes from the root's file, which has none).
if (new URLSearchParams(location.search).get("billing") === "1") {
  folderPairs["api/billing"] = {
    shared: [],
    environments: [
      {
        name: "local",
        variables: [
          { name: "baseUrl", value: "http://127.0.0.1:9002", secret: false },
          { name: "account", value: "acme", secret: false },
        ],
      },
      {
        name: "qa",
        variables: [{ name: "baseUrl", value: "https://billing.qa.example.com", secret: false }],
        authConfigurations: [{ name: "billing", value: { Type: "OAuth2", "Grant Type": "Client Credentials", "Token URL": "https://billing.qa.example.com/token", "Client ID": "billing" } }],
      } as Environment,
    ],
    privateFileIgnored: true,
  } as MockSet;
  files[`${ROOT}/api/billing/invoices.http`] = invokeCore<HttpFile>("parse_file", { text: "### List invoices\nGET {{baseUrl}}/invoices\n\n### Create invoice\nPOST {{baseUrl}}/invoices\n" });
  tree.children[0].children!.unshift({
    name: "billing",
    path: `${ROOT}/api/billing`,
    kind: "dir",
    children: [
      { name: "http-client.env.json", path: `${ROOT}/api/billing/http-client.env.json`, kind: "file" },
      { name: "invoices.http", path: `${ROOT}/api/billing/invoices.http`, kind: "file" },
    ],
  } as never);
}
const pairOf = (dir: string): MockSet | undefined => (dir ? folderPairs[dir] : envSet);
/**
 * A rough `env::load_for`: for each environment (and `$shared`) the nearest folder of
 * `chain` whose public part defines it (listed with a shareable value, or with no
 * values at all) and the nearest whose private part does (a Secret), private values
 * over public ones. `label` names the folders in `source` (`load_environments` gives a
 * pair's own folder as "").
 */
function loadFor(chain: string[], label = (d: string) => d): MockSet & { sharedSource?: MockSource } {
  const definesPublic = (vars: MockEnvVar[] | undefined, env: boolean) => !!vars && (vars.some((v) => !v.secret) || (env && !vars.some((v) => v.secret)));
  const definesPrivate = (vars: MockEnvVar[] | undefined) => !!vars?.some((v) => v.secret);
  const pick = (get: (s: MockSet) => MockEnvVar[] | undefined, env: boolean) => {
    const of = (d: string) => {
      const pair = pairOf(d);
      return pair && get(pair);
    };
    const pub = chain.find((d) => definesPublic(of(d), env));
    const priv = chain.find((d) => definesPrivate(of(d)));
    if (pub === undefined && priv === undefined) return null;
    const vars: MockEnvVar[] = pub === undefined ? [] : of(pub)!.filter((v) => !v.secret).map((v) => ({ ...v }));
    for (const v of priv === undefined ? [] : of(priv)!.filter((v) => v.secret)) {
      const i = vars.findIndex((x) => x.name === v.name);
      if (i >= 0) vars[i] = { ...v };
      else vars.push({ ...v });
    }
    return { vars, pub, source: { public: pub === undefined ? null : label(pub), private: priv === undefined ? null : label(priv) } };
  };
  // Like the core: an environment's Auth configurations come with it from the folder whose public file supplies it.
  const configurations = (name: string, pub: string | undefined) =>
    pub === undefined ? undefined : (pairOf(pub)?.environments as Environment[] | undefined)?.find((e) => e.name === name)?.authConfigurations;
  const names = [...new Set([...chain].reverse().flatMap((d) => pairOf(d)?.environments.map((e) => e.name) ?? []))];
  const shared = pick((s) => s.shared, false);
  return {
    shared: shared?.vars ?? [],
    ...(shared ? { sharedSource: shared.source } : {}),
    ...(unreadAuth ? { authNotices: [unreadSharedAuth("everywhere")] } : {}),
    environments: names.flatMap((name) => {
      const e = pick((s) => s.environments.find((e) => e.name === name)?.variables, true);
      if (!e) return [];
      const auth = configurations(name, e.pub);
      return [{ name, variables: e.vars, source: e.source, ...(auth?.length ? { authConfigurations: structuredClone(auth) } : {}) }];
    }) as MockSet["environments"],
    privateFileIgnored: pairOf(chain[0])?.privateFileIgnored ?? envSet.privateFileIgnored,
  };
}
/** The folders a request in `dir` looks in, nearest first, ending at the root. */
const chainOf = (dir: string) => [...dir.split("/").filter(Boolean).map((_, i, a) => a.slice(0, a.length - i).join("/")), ""];
/** What `load_folder_environments` gives: each folder below the root with env files, with its requests' environments. */
function folderEnvironments() {
  return Object.keys(folderPairs)
    .sort()
    .map((dir) => ({ dir, set: loadFor(chainOf(dir)) }));
}
/** The environments of a request in the file at `path`: its nearest folder's with env files, else the root's. */
const envSetFor = (path: string | null) =>
  folderEnvironments()
    .filter((f) => path?.startsWith(`${ROOT}/${f.dir}/`))
    .sort((a, b) => b.dir.length - a.dir.length)[0]?.set ?? envSet;
type PreviewArgs = {
  request: Request;
  filePath: string | null;
  fileVariables: { name: string; value: string }[];
  environment: string | null;
  requestKey?: string;
  requestNames?: string[];
};
/**
 * A rough stand-in for the core's `exec::preview` (tested for real in Rust), resolving
 * through the frontend's resolver (`makeVarProvider`, kept in step with the core's):
 * dynamic variables kept as written; each value a Secret went into between the Secret
 * marks; a masked prompted value masked, unanswered ones kept as written; query values
 * percent-encoded; the Content-Type the body implies; the default headers. `sending`:
 * as it goes out instead, every prompted value in clear, with its body resolved too.
 */
function previewRequest({ request: r, filePath, fileVariables, environment, requestKey, requestNames = [] }: PreviewArgs, sending = false) {
  const promptValues = promptAnswers(requestKey);
  const own = envSetFor(filePath) as EnvironmentSet;
  const prompts = requestPrompts(r);
  const globals = Object.fromEntries(sessionGlobals);
  const vars = makeVarProvider({ env: envVariables(own, environment), fileVars: fileVariables, requestVars: r.variables, globals, envName: environment, prompts, answers: promptValues, requestNames });
  const undefinedNames = new Set<string>();
  const circular: string[][] = [];
  // Reference by reference, as the core marks each one a Secret went into.
  const resolve = (text: string): string =>
    segments(text)
      .map(({ text: whole, ref }) => {
        if (ref === undefined) return whole;
        if (!sending && prompts.some((p) => p.name === ref) && Object.hasOwn(promptValues, ref) && promptMasked(ref)) return MASK;
        // Like the core: an Acquired token is shown like a Secret, and none is acquired here.
        const held = acquiredToken(environment, authReference(ref)?.name ?? "");
        if (held !== undefined) return `${SECRET_OPEN}${held}${SECRET_CLOSE}`;
        const res = vars.resolve(whole);
        res.undefined.forEach((n) => undefinedNames.add(n));
        circular.push(...res.circular);
        // Like the core: a reference that a variable's value holds reads the Acquired token too.
        const throughVariable = segments(res.value).map((s) => [s.text, s.ref === undefined ? undefined : acquiredToken(environment, authReference(s.ref)?.name ?? "")] as const);
        if (throughVariable.some(([, token]) => token !== undefined)) return throughVariable.map(([text, token]) => (token === undefined ? text : `${SECRET_OPEN}${token}${SECRET_CLOSE}`)).join("");
        return res.secret ? `${SECRET_OPEN}${res.value}${SECRET_CLOSE}` : res.value;
      })
      .join("");
  const encode = (text: string) =>
    segments(text)
      .map(({ text, ref }) => (ref !== undefined && isDynamic(ref) ? text : encodeURIComponent(resolve(text))))
      .join("")
      .replaceAll(encodeURIComponent(SECRET_OPEN), SECRET_OPEN)
      .replaceAll(encodeURIComponent(SECRET_CLOSE), SECRET_CLOSE);
  const a = r.auth;
  const headers: [string, string][] = [];
  const auth: [string, string][] = [];
  const params = r.query.enabled ? r.query.items.filter((p) => p.enabled && p.name).map((p) => `${encode(p.name)}=${encode(p.value)}`) : [];
  if (a.enabled && a.kind === "basic") {
    auth.push(["Username", resolve(a.username)], ["Password", resolve(a.password)]);
    // Like the core: credentials with a Secret are shown unencoded, so it can be masked.
    const creds = `${auth[0][1]}:${auth[1][1]}`;
    headers.push(["Authorization", `Basic ${creds.includes(SECRET_OPEN) ? `base64(${creds})` : btoa(creds)}`]);
  } else if (a.enabled && a.kind === "bearer") {
    auth.push(["Token", resolve(a.token.trim())]);
    headers.push(["Authorization", `Bearer ${auth[0][1]}`]);
  } else if (a.enabled && a.kind === "apiKey") {
    auth.push(["Key", a.keyName], ["Value", resolve(a.keyValue)]);
    if (a.keyLocation === "header") headers.push([a.keyName, auth[1][1]]);
    else params.push(`${encode(a.keyName)}=${encode(a.keyValue)}`);
  }
  if (r.headers.enabled) for (const h of r.headers.items.filter((h) => h.enabled && h.name)) headers.push([resolve(h.name), resolve(h.value)]);
  let url = resolve(r.url.trim()) + (params.length ? `?${params.join("&")}` : "");
  const plain = url.replaceAll(SECRET_OPEN, "").replaceAll(SECRET_CLOSE, "");
  if (!plain.includes("://") && !plain.startsWith("{{")) url = `http://${url}`;
  const has = (name: string) => headers.some(([n]) => n.toLowerCase() === name);
  const implied = { json: "application/json", xml: "application/xml", text: "text/plain", formUrlEncoded: "application/x-www-form-urlencoded" } as Record<string, string>;
  if (r.body.enabled && r.body.text.trim() && implied[r.body.mode] && !has("content-type")) headers.push(["Content-Type", implied[r.body.mode]]);
  if (!has("user-agent")) headers.push(["User-Agent", "HttpDesk/0.1.0"]);
  if (!has("accept-encoding")) headers.push(["Accept-Encoding", "gzip, deflate, br, zstd"]);
  const body = r.body.enabled ? resolve(r.body.text) : null;
  const hostVars = [...url.split(/[/?#]/, url.includes("://") ? 3 : 1).join("/").matchAll(/\{\{\s*(.*?)\s*\}\}/g)].map((m) => m[1]);
  const error = hostVars.length
    ? { kind: "unresolvedVariable", message: `The URL's scheme or host uses undefined variables: ${hostVars.join(", ")}.`, details: { names: hostVars } }
    : null;
  const warnings = undefinedNames.size ? [`Undefined variables: ${[...undefinedNames].sort().join(", ")}`] : [];
  for (const chain of new Set(circular.map((c) => c.join(" → ")))) warnings.push(`Circular variable reference: ${chain}`);
  if (environment && !own.environments.some((e) => e.name === environment)) {
    const dir = filePath ? filePath.slice(ROOT.length + 1, filePath.lastIndexOf("/") + 1) : "";
    warnings.unshift(environmentMissing(environment, dir || "the workspace root"));
  }
  warnings.push(...redirectNotes(r));
  return { method: r.method.toUpperCase() || "GET", url, headers, auth, warnings, error, ...(sending ? { body } : {}) };
}
// `?asSent=1`: a response carries the tab's request as it went out (resolved, Secret
// values and prompt answers in clear), as the shell's does, not the canned one.
const asSent = new URLSearchParams(location.search).has("asSent");
/** The request `args` sends, as a response reports it (`?asSent=1`). */
function sentRequest(args: PreviewArgs): SentRequest {
  const sent = previewRequest(args, true);
  const clear = (text: string) => text.replaceAll(SECRET_OPEN, "").replaceAll(SECRET_CLOSE, "");
  const body = sent.body ? builtBody(clear(sent.body), args.filePath ?? "") : null;
  return {
    method: sent.method, url: clear(sent.url), headers: sent.headers.map(([n, v]) => [clear(n), clear(v)]),
    bodyPreview: body?.sent ?? null, bodyEcho: body && textPreview(body.echo, body.sent.length), bodySize: body?.sent.length ?? 0,
  };
}
/**
 * A rough stand-in for the core's `exec::build_body` (tested for real in Rust): body
 * `text` as sent from the `.http` file at `filePath`, each File line that reads one of
 * `uploadFiles` replaced by the file, and its echo, where a file that isn't text is one
 * line naming it and its size. Whether a file is text is its `binary` flag here, not
 * what its Content-Type says, as in the core.
 */
function builtBody(text: string, filePath: string): { sent: string; echo: string } {
  const sent: string[] = [];
  const echo: string[] = [];
  for (const line of text.split("\n")) {
    const read = /^(<@?)\s+(.+)$/.exec(line);
    const file = read ? uploadFiles[resolveFrom(filePath, read[2].trim())] : undefined;
    sent.push(file ? file.text : line);
    echo.push(!file ? line : file.binary ? `${read![1]} ${read![2].trim()} (${file.text.length} bytes)` : file.text);
  }
  return { sent: sent.join("\n"), echo: echo.join("\n") };
}
/** `text`'s first `limit` characters and, when it has more, how many bytes were sent in all (`total`). */
const cutText = (text: string, limit: number, total: number) => (text.length <= limit ? text : `${text.slice(0, limit)}\n… (${total} bytes total)`);
/** What the request as sent shows of a body's text (`exec::text_preview`): its first 64 KB, then how many bytes were sent. */
const textPreview = (text: string, total: number) => cutText(text, BODY_PREVIEW, total);
/**
 * A rough stand-in for the core's `workspace::usages` (tested for real in Rust):
 * every `{{name}}` in the files (open documents as given), then in the env values.
 */
function findUsages(name: string, open: { path: string; file: any }[]) {
  const out: unknown[] = [];
  const refs = (text: string) =>
    [...text.matchAll(/\{\{(.*?)\}\}/g)].filter((m) => m[1].trim() === name).map((m) => ({ start: m.index!, end: m.index! + m[0].length }));
  for (const [path, disk] of Object.entries(files) as [string, any][]) {
    const f = open.find((o) => o.path === path)?.file ?? disk;
    f.header.variables.forEach((v: any, index: number) => refs(v.value).forEach((p) => out.push({ kind: "fileVariable", path, index, name: v.name, ...p })));
    f.requests.forEach((r: Request, index: number) => {
      const hit = { kind: "request", path, index, name: r.name.trim() || `${r.method} ${r.url}`, method: r.method, url: r.url };
      const fields: [unknown, string, boolean][] = [
        ...r.variables.map((v, i): [unknown, string, boolean] => [{ kind: "variable", index: i, name: v.name }, v.value, false]),
        [{ kind: "url" }, r.url, false],
      ];
      for (const [kind, s] of [["param", r.query], ["header", r.headers]] as const)
        s.items.forEach((kv, i) => {
          for (const part of ["name", "value"] as const) fields.push([{ kind, index: i, name: kv.name, part }, kv[part], !s.enabled || !kv.enabled]);
        });
      const a = r.auth;
      const apiKey: AuthPart[] = a.keyLocation === "query" ? ["keyName", "keyValue"] : ["keyValue"];
      const auth = ({ none: [], basic: ["username", "password"], bearer: ["token"], apiKey } as Record<string, AuthPart[]>)[a.kind];
      for (const part of auth) fields.push([{ kind: "auth", part }, a[part], !a.enabled]);
      if (r.body.mode !== "none") fields.push([{ kind: "body" }, r.body.text, !r.body.enabled]);
      for (const [field, text, off] of fields)
        for (const p of refs(text)) {
          const line = text.slice(text.lastIndexOf("\n", p.start - 1) + 1).trimStart();
          out.push({ ...hit, field, disabled: off || ((field as any).kind === "body" && line.startsWith("#~")), ...p });
        }
    });
  }
  for (const dir of ["", ...Object.keys(folderPairs).sort()]) {
    const pair = pairOf(dir)!;
    const envs: [string, MockEnvVar[]][] = [["$shared", pair.shared], ...pair.environments.map((e): [string, MockEnvVar[]] => [e.name, e.variables])];
    const folder = dir ? `${ROOT}/${dir}` : ROOT;
    for (const [env, vars] of envs)
      for (const v of vars)
        for (const p of refs(v.value))
          out.push({ kind: "environment", path: `${folder}/http-client${v.secret ? ".private" : ""}.env.json`, env, name: v.name, secret: v.secret, ...p });
  }
  return out;
}
type EnvMap = Record<string, Record<string, unknown>>;
/**
 * What saving writes to http-client.env.json (`shared`) and
 * http-client.private.env.json (`private`), like `env::save` in the Rust core:
 * a Secret's value goes only to the private file; a Secret already listed in
 * the shared file keeps an empty placeholder there. An environment's Auth
 * configurations are its `Security.Auth` in the shared file, each entry whole.
 */
function splitEnvFiles(set: typeof envSet, old: { shared: EnvMap }): { shared: EnvMap; private: EnvMap } {
  const shared: EnvMap = {};
  const priv: EnvMap = {};
  const named: [string, MockEnvVar[], Environment["authConfigurations"]?][] = [
    ["$shared", set.shared],
    ...(set.environments as Environment[]).map((e): [string, MockEnvVar[], Environment["authConfigurations"]] => [e.name, e.variables, e.authConfigurations]),
  ];
  for (const [env, vars, configurations] of named) {
    const pub: Record<string, unknown> = {};
    const sec: Record<string, unknown> = {};
    for (const v of vars.filter((v) => v.name)) {
      if (v.secret) {
        sec[v.name] = v.value;
        if (old.shared[env] && v.name in old.shared[env]) pub[v.name] = "";
      } else pub[v.name] = v.value;
    }
    if (configurations?.length) pub.Security = { Auth: Object.fromEntries(configurations.map((c) => [c.name, structuredClone(c.value)])) };
    if (env !== "$shared" || Object.keys(pub).length || old.shared[env]) shared[env] = pub;
    if (Object.keys(sec).length) priv[env] = sec;
  }
  return { shared, private: priv };
}
let envFiles = splitEnvFiles(envSet, { shared: {} });
/** The editors `?portability=` names, comma-separated. */
const portabilityQuery = (new URLSearchParams(location.search).get("portability") ?? "").split(",");
/** The Trusted workspaces `?trusted=` names: `1` for the demo workspace, else comma-separated paths. */
function trustedQuery(query: string | null): string[] {
  if (!query) return [];
  return query === "1" ? [ROOT] : query.split(",");
}
let settings = {
  exec: { timeoutMs: 30000, connectTimeoutMs: 10000, followRedirects: true, maxRedirects: 10, verifyTls: true, caCertPath: null, clientCertPath: null, clientKeyPath: null, maxBodyBytes: 104857600 },
  // `?recent=/work/shop,/work/api`: more recent workspaces after the demo one (File → Open Recent).
  recentWorkspaces: [ROOT, ...(new URLSearchParams(location.search).get("recent")?.split(",") ?? [])],
  environments: { [ROOT]: "local" },
  environmentSettings: {} as Record<string, Record<string, { production?: boolean; color?: string | null }>>,
  theme: new URLSearchParams(location.search).get("theme") ?? "system",
  layout: new URLSearchParams(location.search).get("layout") ?? "horizontal",
  checkUpdates: true,
  showDescriptions: true,
  previewTabs: true,
  terminalAccess: true,
  // The Agent command (ADR-0018): unset until chosen. `?agent=claude%20{prompt}` starts with one chosen.
  agentCommand: new URLSearchParams(location.search).get("agent"),
  // `?allFiles=1` starts with Show all files on, as if the user had turned it on.
  showAllFiles: new URLSearchParams(location.search).get("allFiles") === "1",
  newRequestsTakeShared: true,
  sidebarWidth: 280,
  sidebarHidden: false,
  panelHeight: 260,
  zoom: 1,
  splitRatio: { horizontal: 0.5, vertical: 0.5 },
  showResolved: false,
  showSource: false,
  // `?portability=vscode,rider` turns those editors on in Settings → Portability, as if the user had.
  portabilityEditors: { vscode: portabilityQuery.includes("vscode"), rider: portabilityQuery.includes("rider") },
  portabilityWarnings: false,
  // `?envView=matrix` opens the Environments modal on the matrix, as if the user had picked it.
  envView: new URLSearchParams(location.search).get("envView") === "matrix" ? "matrix" : "list",
  envMatrixWidths: {},
  envOrder: {} as Record<string, string[]>,
  // `?trusted=1`: the demo workspace is already a Trusted workspace.
  // `?trusted=/work/a,/work/b`: those workspaces are, instead.
  trustedWorkspaces: trustedQuery(new URLSearchParams(location.search).get("trusted")),
  runnerOptions: {} as Record<string, { delayMs: number; stopOnFailure: boolean }>,
  agentHintDismissed: [] as string[],
  history: { enabled: true, maxPerRequest: 50, maxAgeDays: 30, maxSizeMb: 200 },
};
// Saved settings survive a reload of the page (like the real settings file), so
// a test can check something is still applied after `page.reload()`. Each test
// gets a fresh page, so it still starts from the defaults above.
const SAVED_SETTINGS = "httpdesk-mock-settings";
const saved = sessionStorage.getItem(SAVED_SETTINGS);
if (saved) settings = JSON.parse(saved);

/** Browser tests read this (see `sentRequests` in e2e/helpers.ts). */
const sent: unknown[] = [];
/** Like the shell's Session: Prompt variable answers by request key. Opening a workspace forgets them. */
let sessionPrompts = new Map<string, Record<string, string>>();
const promptAnswers = (requestKey?: string) => ({ ...(requestKey ? sessionPrompts.get(requestKey) : undefined) });
// Like the core's `servers` (ADR-0016): the servers (origins) each request's answers
// have gone to, and each held Acquired token (by environment and Auth configuration),
// and a Terminal send stopped before a new one.
let promptServers = new Map<string, Set<string>>();
let tokenServers = new Map<string, Set<string>>();
/** The key of Auth configuration `name`'s token in `environment`, in `tokenServers`. */
const tokenServerKey = (environment: string | null, name: string) => `${environment}\0${name}`;
/** The Auth configurations whose held token a send of `args` takes along, by name. */
const heldTokensOf = (args: any) => heldReferences(args.request, args.fileVariables ?? [], envSetFor(args.filePath) as EnvironmentSet, args.environment ?? null);
/** The server a send of `args` goes to, as the core's `servers::Server` (from the preview's URL). */
function serverOf(args: any): { origin: string; host: string } | null {
  try {
    const url = new URL(previewRequest(args as PreviewArgs).url);
    return { origin: url.origin, host: url.host };
  } catch {
    return null;
  }
}
/** The core's `send::new_server` for a Terminal send of `args`, `allowed` the server the user allowed for it. */
function newServer(args: any, allowed?: string) {
  const server = serverOf(args);
  if (!server || server.origin === allowed) return null;
  const isNew = (servers?: Set<string>) => !!servers?.size && !servers.has(server.origin);
  const answered = args.requestKey && Object.keys(promptAnswers(args.requestKey)).length > 0;
  const prompts = !!answered && isNew(promptServers.get(args.requestKey));
  const tokens = heldTokensOf(args).filter((name) => isNew(tokenServers.get(tokenServerKey(args.environment ?? null, name))));
  if (!prompts && !tokens.length) return null;
  return { host: server.host, origin: server.origin, prompts, tokens };
}
/** The core's `NewServer` error, which stops a Terminal's send of a request whose answers haven't gone to `stopped`'s server. */
function newServerError(stopped: NonNullable<ReturnType<typeof newServer>>) {
  const tokens = stopped.tokens.map((n) => `\`${n}\``).join(", ");
  const what = !stopped.tokens.length
    ? "the answers you typed for its Prompt variables"
    : stopped.prompts
      ? `the answers you typed for its Prompt variables and the token of ${tokens}`
      : `the ${stopped.tokens.length === 1 ? "token of Auth configuration" : "tokens of Auth configurations"} ${tokens}`;
  return { kind: "newServer", message: `This request would send ${what} to ${stopped.host}, which they haven't been sent to in this Session. Nothing was sent.`, details: stopped };
}
/** Like the core: notes that the Session's answers for `args`' request went to the server it is sent to. */
function notePromptServer(args: any) {
  const server = Object.keys(promptAnswers(args.requestKey)).length ? serverOf(args) : null;
  if (server) promptServers.set(args.requestKey, new Set([...(promptServers.get(args.requestKey) ?? []), server.origin]));
}
/** Like the core: notes that the tokens a send of `args` took along went to the server it is sent to. */
function noteTokenServers(args: any) {
  const server = serverOf(args);
  for (const name of server ? heldTokensOf(args) : []) {
    const key = tokenServerKey(args.environment ?? null, name);
    tokenServers.set(key, new Set([...(tokenServers.get(key) ?? []), server!.origin]));
  }
}
/** The prompt answers the Session held for each `send_request`'s request, in order. */
const sentPrompts: Record<string, string>[] = [];
/** Each send's `skipScripts` ("Send without scripts"). */
const sentSkipScripts: boolean[] = [];
/** The options each `run_requests` got, in order. */
const runOptions: Record<string, unknown>[] = [];
/** The options each OpenAPI generation got, dry runs included, in order. */
const openapiOptions: Record<string, unknown>[] = [];
/** How each OpenAPI generation was asked for, dry runs included, in order. */
const openapiCalls: { mode: string; dryRun: boolean; overwrite: boolean; choices?: unknown }[] = [];
/** Like the Session's Global variables: what scripts stored with `client.global.set`, by name. Opening a workspace empties them. */
let sessionGlobals = new Map<string, string>();
/** Like the core's script engine, roughly: each `client.global.set("name", "value")` in
 *  `script`, with a string literal value, in order. */
function setGlobals(script: string | null) {
  for (const m of (script ?? "").matchAll(/client\.global\.set\("([^"]*)",\s*"([^"]*)"\)/g)) sessionGlobals.set(m[1], m[2]);
}
/** Like the Session's cookie jar: the cookies responses set, by domain, path and name. Opening a workspace empties it. */
let sessionJar = new Map<string, StoredCookie>();
const jarKey = (c: Pick<StoredCookie, "domain" | "path" | "name">) => `${c.domain}\t${c.path}\t${c.name}`;
/** The Cookie header the jar gave each `send_request`, in order ("" for none). Unlike the shell's
 *  jar it sends every cookie it holds, whatever the URL. */
const sentCookies: string[] = [];
/** Who each send from a tab was made for (`send_request`'s `origin`): a Terminal's number and name, or null for the user's own. In order. */
const sentOrigins: (SendOrigin | null)[] = [];
/** The request each send from a tab put on the wire, masked, by run id, until taken (`masked_sent_request`). */
const maskedSent = new Map<string, SentRequest>();
/** Why each failed send from a tab failed, masked, by run id, until taken (`masked_send_error`). */
const maskedErrors = new Map<string, SendError>();
/** Keeps the cookies a mock response set, as the shell's jar would. */
function keepCookies(cookies: ResponseCookie[]) {
  for (const c of cookies) {
    if (c.parseError !== null) continue;
    const expires = c.maxAge !== null ? new Date(Date.now() + c.maxAge * 1000).toISOString().replace(/\.\d+Z$/, "Z") : c.expires;
    const kept: StoredCookie = {
      name: c.name, value: c.value, domain: c.domain ?? new URL(c.url).hostname, hostOnly: c.domain === null,
      path: c.path ?? "/", expires, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite,
    };
    sessionJar.set(jarKey(kept), kept);
  }
}

/** The shell's warning on a send whose scripts were skipped, naming them. */
function scriptsSkipped(r: Request): string {
  const pre = hasScripts({ ...r, responseHandler: null });
  const handler = hasScripts({ ...r, preScript: null });
  const skipped = pre && handler ? "the pre-request script and the response handler" : pre ? "the pre-request script" : "the response handler";
  return sentWithoutScripts(skipped);
}

/** What the shell's script engine would report for `handler`, roughly: each
 *  `client.test("name", …)` passes unless it asserts `response.status === N`
 *  and the status isn't N; then it fails with the assertion's message. */
function mockTests(handler: string, status: number) {
  return handler
    .split("client.test(")
    .slice(1)
    .map((chunk) => {
      const name = /^\s*"([^"]*)"/.exec(chunk)?.[1] ?? "";
      const assert = /response\.status === (\d+), "([^"]*)"/.exec(chunk);
      const passed = !assert || Number(assert[1]) === status;
      return { name, passed, message: passed ? null : assert![2] };
    });
}
/** `mockTests` for a handler, then its script files' tests (or a failed "Response
 *  handler" entry for a file that can't be read, like the core). */
function handlerTests(handler: string, filePath: string | null, status: number) {
  const fromFiles = fileReferences(handler, ">").flatMap((path) => {
    try {
      return mockTests(scriptFiles[locateScriptFile(filePath, path)], status);
    } catch (message) {
      return [{ name: "Response handler", passed: false, message: String(message), scriptError: true }];
    }
  });
  return [...mockTests(handler, status), ...fromFiles];
}
/** What the shell's script engine would log for `handler`: each `client.log("text")`, in order. */
function mockLogs(handler: string) {
  return [...handler.matchAll(/client\.log\("([^"]*)"\)/g)].map((m) => m[1]);
}
/** What "Save body to file" wrote, by path. */
const savedBodies: Record<string, string> = {};
/** What Export wrote (`export_run`), in order. */
const runExports: { format: "junit" | "json"; path: string; requests: RunRequestReport[] }[] = [];
/** The response ids `response_shape` was asked for, in order (fetched once per response). */
const shapeRequests: string[] = [];
/** The response ids `release_response` was called with, in order. */
const releasedResponses: string[] = [];
// What `agent_instructions_plan` answers (`__mock.agentInstructionsPlan`): by default, as for a
// workspace folder without AGENTS.md inside a repository with a CLAUDE.md at its root, in
// whichever workspace is open. Once a plan is written, nothing is left to write.
let agentInstructionsPlan: Omit<AgentInstructionsPlan, "instructions"> | null = null;
// Every plan carries the Agent instructions text, as the shell's does (`agent_instructions::TEXT`).
const AGENT_INSTRUCTIONS_TEXT =
  "This folder is an HttpDesk collection. Before editing `.http`, `.rest` or `http-client*.env.json` files, run `httpdesk guide` and follow it; run `httpdesk check` before you finish. `httpdesk` is on PATH in HttpDesk's Terminals; elsewhere, ask the user where HttpDesk's `httpdesk` program is.";
const defaultAgentInstructionsPlan = (): Omit<AgentInstructionsPlan, "instructions"> => ({
  files: [
    { path: `${openRoot}/AGENTS.md`, change: "create", text: `<!-- httpdesk -->\n${AGENT_INSTRUCTIONS_TEXT}\n<!-- /httpdesk -->\n` },
    { path: `${openRoot}/CLAUDE.md`, change: "create", text: "@AGENTS.md\n" },
  ],
});
/** How many times `agent_instructions_plan` was asked. */
let agentInstructionsPlanned = 0;
/** Each plan `add_agent_instructions` was asked to write, in order. */
const agentInstructionsAdded: AgentInstructionsPlan[] = [];
/** Why `add_agent_instructions` fails, if it does (`__mock.agentInstructionsFail`). */
let agentInstructionsFail: string | null = null;
/** While set, `agent_instructions_plan` waits for it to resolve (`__mock.holdAgentInstructionsPlan()`). */
let agentInstructionsPlanHeld: Promise<void> | null = null;
let releaseAgentInstructionsPlan = () => {};
// `?gone=/demo,/work/api`: recent workspaces whose folders are gone (`path_exists` is false).
const goneFolders = new URLSearchParams(location.search).get("gone")?.split(",") ?? [];
/** The response ids `copy_response_body` copied to the clipboard, in order. */
const bodyCopies: string[] = [];
let settingsServed = false;
/** The bodies the viewer fetched with `response_body`, in order. */
let bodyRequests: { id: string; view: BodyFetchView }[] = [];
let previewRequests = 0;
let windowTitle: string | null = null;
let windowCloseRequests = 0;
let windowClosed = false;
/** The webview zoom the app last set (the shell's starts at the saved one, as theme.rs applies it). */
let webviewZoom: number | null = null;
/**
 * `?zoom=page`: setting the webview zoom also zooms the page (CSS `zoom` on the root), as the
 * webview does: everything is drawn larger, in a window that holds less.
 */
const zoomsPage = new URLSearchParams(location.search).get("zoom") === "page";
/** The `.http` files `save_http_file` wrote, in order. */
const savedPaths: string[] = [];
/** The URLs the opener opened, and the links of a Terminal the shell opened, in order. */
const openedUrls: string[] = [];
/** Whether the browser fails to open a Terminal's link (a test sets it). */
let browserFails = false;
/** The script files "Open in default editor" opened, in order. */
const openedPaths: string[] = [];
/** The files Open in default app opened, and the paths Reveal showed, in order. */
const openedInDefaultApp: string[] = [];
const revealedPaths: string[] = [];
/** The OS clipboard, as the clipboard plugin reads and writes it. */
let clipboardText = "";
// What `plugin:dialog|open` picks: null is a cancelled dialog (`__mock.filePick`).
let filePick: string | null = null;
/** The texts the clipboard plugin wrote, in order. */
const clipboardWrites: string[] = [];
/** Whether the clipboard plugin's writes fail (a test sets it). */
let clipboardFails = false;
/** Set by a test: saving env files fails, as when they can't be written. */
let envSaveFails = false;
/** Set by a test: the `.http` files whose save fails, as when they can't be written. */
let httpSaveFails: string[] = [];
/**
 * Like the shell's opener: only URLs its capability's scope allows (globs, `*`
 * matching anything), so a link the capability doesn't cover fails here too.
 */
const openableUrls = capabilities.permissions
  .flatMap((p) => (typeof p === "object" && p.identifier === "opener:allow-open-url" ? p.allow : []))
  .map(({ url }) => new RegExp(`^${url.split("*").map((s) => s.replace(/[.?+^$()[\]{}|\\]/g, "\\$&")).join(".*")}$`));
/** Runs `cancel_request` was called for that are still sending. */
const cancelledRuns = new Set<string>();

// ---- The native menu bar (src-tauri/src/menu.rs), as the app sent it.
type MenuEntry =
  | { kind: "item"; id: string; label: string; accelerator: string | null; enabled: boolean; checked: boolean | null }
  | { kind: "separator" }
  | { kind: "predefined"; item: string; label: string | null }
  | { kind: "submenu"; label: string; enabled: boolean; items: MenuEntry[] };
type MenuItemEntry = Extract<MenuEntry, { kind: "item" }>;
type MenuChange = { id: string; enabled?: boolean; checked?: boolean; label?: string };
let menuBar: { label: string; items: MenuEntry[] }[] = [];
const menuStateChanges: MenuChange[][] = [];
/** Every item in the menu bar (the same id may be in several menus). */
const menuItems = (entries: MenuEntry[] = menuBar.flatMap((m) => m.items)): MenuItemEntry[] =>
  entries.flatMap((e) => (e.kind === "item" ? [e] : e.kind === "submenu" ? menuItems(e.items) : []));
/** Like the shell: only the menu bar's own items send a `menu` event. */
async function menuClick(id: string) {
  if (menuItems().some((i) => i.id === id)) await emit("menu", { id });
}
// On macOS a key the page left alone (no `preventDefault()`) reaches the menu, which
// runs the enabled item with that key equivalent (ADR-0005). The check waits for
// the page's own handlers, which run after this capture listener.
const ACCELERATOR_KEYS: Record<string, string> = { Enter: "Enter", ",": "," };
function acceleratorOf(e: KeyboardEvent): string {
  const key = ACCELERATOR_KEYS[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  return [e.metaKey && "Cmd", e.altKey && "Alt", e.shiftKey && "Shift", e.ctrlKey && "Ctrl", key].filter(Boolean).join("+");
}
window.addEventListener(
  "keydown",
  (e) => {
    setTimeout(() => {
      if (e.defaultPrevented) return;
      const item = menuItems().find((i) => i.accelerator && i.enabled && i.accelerator === acceleratorOf(e));
      if (item) void menuClick(item.id);
    });
  },
  { capture: true },
);


// ------------------------------------------------------------------ Terminals
// A fake Terminal (#253): it echoes what is written to it, Enter as a new line,
// on the output channel `terminal_start` was given, as raw bytes like the shell's.
// Its shell is `zsh`. A test tells it which program is in its foreground
// (`__mock.terminalProgram`), makes its shell exit (`terminalExit`), and makes
// starts fail, as a shell that isn't there does: every one with `?terminal=fail`,
// or from when `__mock.terminalFails` is set. The shell numbers the Terminals of
// every window from one count: `?otherWindowTerminals=<n>` stands for another
// window having started `n` already, so this window's ids start after them.
type FakeTerminal = {
  id: number;
  cwd: string;
  cols: number;
  rows: number;
  /** Everything written to it: the bytes, and the same as text. */
  bytes: number[];
  written: string;
  /** How many bytes of its output the page has said it has drawn (`terminal_ack`). */
  acked: number;
  /** The program in its foreground; null while only the shell runs. */
  program: string | null;
  output: { onmessage: (message: unknown) => void };
};
let fakeTerminals: FakeTerminal[] = [];
let terminalsStarted = 0;
const otherWindowTerminals = Number(new URLSearchParams(location.search).get("otherWindowTerminals") ?? 0);
let terminalFails = new URLSearchParams(location.search).get("terminal") === "fail";
/** Why the shell couldn't open its socket for Terminals, while access is on (`__mock.terminalAccessProblem`). */
let terminalAccessProblem: string | null = null;
/** The id each `terminal_foreground` asked about, in order. */
const terminalForegroundAsked: number[] = [];
/** Each Terminal `terminal_start_agent` was asked to start (Ask agent, ADR-0018), in order: where, the Agent command and the prompt. */
const agentStarts: { cwd: string; command: string; prompt: string | null }[] = [];
/** The line the shell types for Ask agent, as `agent::line` in src-tauri/src/terminals/agent.rs builds it for zsh:
 *  CR LF and every other control character become a space. Only shown: tests read `agentStarts`. */
function agentLine(command: string, prompt: string | null): string {
  if (prompt === null) return withoutPrompt(command);
  const quoted = `'${prompt.replaceAll("\r\n", " ").replace(/\p{Cc}/gu, " ").replaceAll("'", "'\\''")}'`;
  return command.includes("{prompt}") ? command.replaceAll("{prompt}", quoted) : `${command} ${quoted}`;
}
const fakeTerminal = (id: number) => fakeTerminals.find((t) => t.id === id);
/** Sends `bytes` on the Terminal's channel, as one message. */
function terminalOutput(id: number, bytes: number[] | Uint8Array) {
  fakeTerminal(id)?.output.onmessage(Uint8Array.from(bytes).buffer);
}

// ------------------------------------------------------------------ Terminal commands
// A command a program in a Terminal ran (ADR-0016), as the shell forwards it to the
// page: `__mock.terminalCommand(message)` sends the `terminal-command` event and
// resolves with the reply the page gives for it (`terminal_command_reply`).
/** The forwarded commands the page hasn't replied to yet, by id. */
const terminalCommandsWaiting = new Map<number, (reply: unknown) => void>();
/** The id of each forwarded command the page said it took, in order. */
const terminalCommandsAccepted: number[] = [];
function terminalCommand(message: ForwardedCommand): Promise<unknown> {
  return new Promise((resolve) => {
    terminalCommandsWaiting.set(message.id, resolve);
    void emit("terminal-command", message);
  });
}
/** The shell's word that forwarded command `id` is cancelled (its program went away, or its Terminal closed). */
function cancelTerminalCommand(id: number): void {
  void emit("terminal-command-cancelled", { id });
}
/** The shell's word that the wait of forwarded command `id` ran out (`send --wait`): the page is to say what it waits on. */
function letGoOfTerminalCommand(id: number): void {
  void emit("terminal-command-let-go", { id });
}

(window as unknown as { __mock: unknown }).__mock = {
  /** Forwards `message` to the page as the shell does a Terminal's command; resolves with the page's reply (its first: like the shell, the mock drops any later one). */
  terminalCommand,
  cancelTerminalCommand,
  letGoOfTerminalCommand,
  /** The id of each forwarded command the page said it took (`terminal_command_accepted`), in order. */
  get terminalCommandsAccepted() {
    return [...terminalCommandsAccepted];
  },
  /** The fake Terminals running now, with everything written to each. */
  get terminals() {
    return fakeTerminals.map(({ id, cwd, cols, rows, bytes, written, acked, program }) => ({ id, cwd, cols, rows, bytes: [...bytes], written, acked, program }));
  },
  /** Each Terminal the shell was asked to start for an agent (`terminal_start_agent`), in order. */
  get agentStarts() {
    return clone(agentStarts);
  },
  /** Whether a Terminal started from now on fails to start. */
  get terminalFails() {
    return terminalFails;
  },
  set terminalFails(fails: boolean) {
    terminalFails = fails;
  },
  /** Why the shell's socket for Terminals couldn't be opened (null: it opened). Said only while access is on. */
  get terminalAccessProblem() {
    return terminalAccessProblem;
  },
  set terminalAccessProblem(why: string | null) {
    terminalAccessProblem = why;
  },
  /** Terminal `id` has `program` running in its foreground; null: only its shell again. */
  terminalProgram(id: number, program: string | null) {
    const terminal = fakeTerminal(id);
    if (terminal) terminal.program = program;
  },
  /** The id of the Terminal each foreground query asked about, in order. */
  get terminalForegroundAsked() {
    return [...terminalForegroundAsked];
  },
  /** How many Terminals were ever started. */
  get terminalsStarted() {
    return terminalsStarted;
  },
  /** Terminal `id`'s shell writes `bytes`, as one message. */
  terminalOutput,
  /** What the Terminal on show draws (`Terminal.screen`), or null with none on show. */
  terminalScreen() {
    return terminalAt(document.querySelector(".terminal-emulator"))?.screen ?? null;
  },
  /** Terminal `id`'s shell writes `lines` lines, 64 KB a message, like a noisy program. */
  terminalFlood(id: number, lines: number) {
    const text = new TextEncoder().encode(Array.from({ length: lines }, (_, i) => `line ${i + 1}\r\n`).join(""));
    for (let at = 0; at < text.length; at += 65536) terminalOutput(id, text.subarray(at, at + 65536));
  },
  /** Terminal `id`'s shell exits by itself with `code`. */
  terminalExit(id: number, code: number | null) {
    const terminal = fakeTerminal(id);
    fakeTerminals = fakeTerminals.filter((t) => t !== terminal);
    terminal?.output.onmessage({ exit: code });
  },
  sent,
  sentPrompts,
  sentSkipScripts,
  sentCookies,
  /** Who each send from a tab was made for: `{ id }` of the Terminal for a Terminal send, null for the user's own. */
  sentOrigins,
  runOptions,
  openapiOptions,
  openapiCalls,
  get savedPaths() {
    return [...savedPaths];
  },
  /** The text of the `.http` file at `path`, as the shell would have it on disk. */
  fileText: (path: string) => invokeCore<string>("file_text", { file: fileAt(path) }),
  /** The native menu bar as the app last sent it, with the state changes since applied. */
  get menu() {
    return { layout: clone(menuBar) };
  },
  /** Each batch of item state changes the app sent, in order. */
  get menuStateChanges() {
    return clone(menuStateChanges);
  },
  /** A click on the native menu item `id`: sends the `menu` event the shell would. */
  menuClick,
  /** What `agent_instructions_plan` answers from now on (with the Agent instructions text added, as the shell's plan has it). */
  set agentInstructionsPlan(plan: Omit<AgentInstructionsPlan, "instructions">) {
    agentInstructionsPlan = plan;
  },
  /** How many times `agent_instructions_plan` was asked. */
  get agentInstructionsPlanned() {
    return agentInstructionsPlanned;
  },
  /** Each plan `add_agent_instructions` was asked to write, in order. */
  get agentInstructionsAdded() {
    return clone(agentInstructionsAdded);
  },
  /** Why `add_agent_instructions` fails from now on; null: it writes. */
  set agentInstructionsFail(why: string | null) {
    agentInstructionsFail = why;
  },
  /** `agent_instructions_plan` answers only once `releaseAgentInstructionsPlan()` is called. */
  holdAgentInstructionsPlan() {
    agentInstructionsPlanHeld = new Promise<void>((r) => (releaseAgentInstructionsPlan = r));
  },
  releaseAgentInstructionsPlan() {
    agentInstructionsPlanHeld = null;
    releaseAgentInstructionsPlan();
  },
  /** Every token request the mock's identity provider got, in order (see mockAuth.ts). */
  get tokenRequests() {
    return clone(tokenRequests);
  },
  /** The URLs the opener opened in the browser, in order. */
  get openedUrls() {
    return [...openedUrls];
  },
  /** The script files opened in the default editor, in order. */
  get openedPaths() {
    return [...openedPaths];
  },
  /** The files Open in default app opened, in order. */
  get openedInDefaultApp() {
    return [...openedInDefaultApp];
  },
  /** The paths Reveal showed in the OS file manager, in order. */
  get revealedPaths() {
    return [...revealedPaths];
  },
  /** The file the next open-file dialog picks (null cancels it); a test may set it. */
  get filePick() {
    return filePick;
  },
  set filePick(path: string | null) {
    filePick = path;
  },
  /** The OS clipboard the clipboard plugin reads and writes; a test may set it. */
  get clipboard() {
    return clipboardText;
  },
  set clipboard(text: string) {
    clipboardText = text;
  },
  /** The texts the clipboard plugin wrote, in order. */
  get clipboardWrites() {
    return [...clipboardWrites];
  },
  /** Makes the browser fail to open a Terminal's link, or open it again. */
  set browserFails(fails: boolean) {
    browserFails = fails;
  },
  /** Makes the clipboard plugin's writes fail, or succeed again. */
  set clipboardFails(fails: boolean) {
    clipboardFails = fails;
  },
  /** Makes saving env files fail, or succeed again. */
  set envSaveFails(fails: boolean) {
    envSaveFails = fails;
  },
  /** Makes saving these `.http` files fail (none: every save succeeds again). */
  set httpSaveFails(paths: string[]) {
    httpSaveFails = paths;
  },
  /** The window title the app last set. */
  get title() {
    return windowTitle;
  },
  /** How many times the app asked the window to close. */
  get windowCloseRequests() {
    return windowCloseRequests;
  },
  /** Whether a close request went through and the window was destroyed. */
  get windowClosed() {
    return windowClosed;
  },
  /** The webview zoom the app last set, null before it sets one. */
  get webviewZoom() {
    return webviewZoom;
  },
  /** The bodies the viewer fetched with `response_body` (response id and view), in order. */
  get bodyRequests() {
    return clone(bodyRequests);
  },
  /** Forgets the fetches so far. */
  resetBodyRequests: () => {
    bodyRequests = [];
  },
  /** How many times the resolved preview called `preview_request`. */
  get previewRequests() {
    return previewRequests;
  },
  /** Whether the app has been given its settings yet. */
  get settingsServed() {
    return settingsServed;
  },
  /** Lets held settings through (`?settingsDelay=hold`). */
  releaseSettings: () => releaseSettings(),
  /** Lets held Pretty text through (`?pretty=hold`). */
  releasePretty: () => releasePretty(),
  /** Lets held bodies through (`?body=hold`). */
  releaseBody: () => releaseBody(),
  releaseReads: () => releaseReads(),
  /** Lets held `new_server` checks through (`?newServer=hold`). */
  releaseNewServer: () => releaseNewServer(),
  /** How many times `new_server` was asked. */
  get newServerAsked() {
    return newServerAsked;
  },
  /** Builds the perf test's large bodies (`jsonBytes` sets the JSON body's size, 50 MB by default); from then on sends answer with them (e2e/perf). */
  preparePerf: (jsonBytes?: number) => preparePerf(jsonBytes),
  /** Makes api/pets.http a file of `requests` requests (`largeHttpFile`), for the large-file perf test (e2e/perf). Before it's opened. */
  prepareLargeFile: (requests: number) => {
    files[`${ROOT}/api/pets.http`] = invokeCore<HttpFile>("parse_file", { text: largeHttpFile(requests) });
  },
  get settings() {
    return clone(settings);
  },
  /** The `.http` file models as last saved, by path (the mock keeps models, not text). */
  get files() {
    return clone(files);
  },
  /** Writes a `.http` file model "on disk", as another editor would, without telling the
   *  page (no watcher event: `changeFile` sends one); it survives a reload. */
  writeFile: writeDiskFile,
  /** `writeFile` with the file's text, read as the shell reads it from disk. */
  writeText: (path: string, text: string) => writeDiskFile(path, invokeCore<HttpFile>("parse_file", { text })),
  /** Deletes the file at `path` "on disk" without telling the page: no watcher event. */
  deleteFile: (path: string) => {
    removeNode(path);
    delete diskFiles[path];
    sessionStorage.setItem(SAVED_FILES, JSON.stringify(diskFiles));
  },
  /** Writes a `.http` file model "on disk" while the app runs, then tells it like the watcher does (`workspace-changed`). */
  async changeFile(path: string, file: unknown) {
    writeDiskFile(path, file);
    await emit("workspace-changed", { paths: [path] });
  },
  /** `changeFile` with the file's text, read as the shell reads it from disk. */
  async changeText(path: string, text: string) {
    writeDiskFile(path, invokeCore<HttpFile>("parse_file", { text }));
    await emit("workspace-changed", { paths: [path] });
  },
  /** Each workspace's Layout as last saved, by root. */
  get layouts() {
    return clone(layouts);
  },
  get savedBodies() {
    return clone(savedBodies);
  },
  get runExports() {
    return clone(runExports);
  },
  get shapeRequests() {
    return [...shapeRequests];
  },
  /** Every History entry the mock keeps, oldest first, as stored (`MockHistoryEntry`). */
  get history() {
    return clone(historyEntries);
  },
  get releasedResponses() {
    return [...releasedResponses];
  },
  /** The History entry ids `open_history_entry` opened, in order. */
  get historyOpened() {
    return [...historyOpened];
  },
  get bodyCopies() {
    return [...bodyCopies];
  },
  /** The `?response=` kind the next send uses. */
  set response(kind: string | null) {
    responseKind = kind;
  },
  /** The two env files as last written (see `splitEnvFiles`). */
  get envFiles() {
    return clone(envFiles);
  },
  /** Each folder's own pair of env files below the root, as last saved, by folder ("api"). */
  get folderPairs() {
    return clone(folderPairs);
  },
};

type Node = { name: string; path: string; kind: string; fileKind?: string; runsAsProgram?: boolean; children?: Node[] };
const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/"));
const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const findNode = (n: Node, path: string): Node | undefined =>
  n.path === path ? n : n.children?.map((c) => findNode(c, path)).find(Boolean);
function addNode(path: string, kind: "dir" | "file") {
  // As on disk: a file written into a folder that isn't there yet (Generate's Output folder) brings the folder.
  if (!findNode(tree, parentOf(path)) && parentOf(path).startsWith(`${ROOT}/`)) addNode(parentOf(path), "dir");
  findNode(tree, parentOf(path))?.children?.push({ name: nameOf(path), path, kind, ...(kind === "dir" ? { children: [] } : {}) });
}
/** Re-points a node and everything below it, plus any file contents (body and script files too), to a new path. */
function moveNode(from: string, to: string) {
  const node = findNode(tree, from);
  const parent = findNode(tree, parentOf(from));
  if (!node || !parent) return;
  parent.children = parent.children!.filter((c) => c !== node);
  const remap = (n: Node) => {
    n.path = to + n.path.slice(from.length);
    n.children?.forEach(remap);
  };
  remap(node);
  node.name = nameOf(to);
  findNode(tree, parentOf(to))?.children?.push(node);
  for (const p of Object.keys(files).filter((p) => p === from || p.startsWith(from + "/"))) {
    files[to + p.slice(from.length)] = files[p];
    delete files[p];
  }
  for (const p of Object.keys(scriptFiles).filter((p) => p === from || p.startsWith(from + "/"))) {
    scriptFiles[to + p.slice(from.length)] = scriptFiles[p];
    delete scriptFiles[p];
  }
  for (const p of [...bodyFiles].filter((p) => p === from || p.startsWith(from + "/"))) {
    bodyFiles.delete(p);
    bodyFiles.add(to + p.slice(from.length));
  }
}

/** Drops a node, everything below it, and any file contents (body and script files too). */
function removeNode(path: string) {
  const parent = findNode(tree, parentOf(path));
  if (parent?.children) parent.children = parent.children.filter((c) => c.path !== path);
  for (const p of Object.keys(files).filter((p) => p === path || p.startsWith(path + "/"))) delete files[p];
  for (const p of Object.keys(scriptFiles).filter((p) => p === path || p.startsWith(path + "/"))) delete scriptFiles[p];
  for (const p of [...bodyFiles].filter((p) => p === path || p.startsWith(path + "/"))) bodyFiles.delete(p);
}
// `?trash=unavailable` simulates a volume without a trash: `delete_path` refuses.
const trashUnavailable = new URLSearchParams(location.search).get("trash") === "unavailable";
// `?trash=forgetful` simulates a trash emptied behind the app's back: every item `delete_path`
// trashes goes missing from it, so `restore_from_trash` answers "notInTrash".
const trashForgetful = new URLSearchParams(location.search).get("trash") === "forgetful";

/** What `delete_path` moved to the in-memory trash, by item: a node, everything below it, and its files' contents. */
type TrashItem = { path: string; node: Node; files: Record<string, unknown>; scripts: Record<string, string>; bodies: string[] };
const trashBin = new Map<string, TrashItem>();
let trashItems = 0;

/** Moves `path` and everything below it to the in-memory trash; returns its item. */
function trashNode(path: string): string {
  const under = (p: string) => p === path || p.startsWith(path + "/");
  const node = findNode(tree, path);
  const item = `mock-trash-${++trashItems}`;
  if (node) {
    trashBin.set(item, {
      path,
      node: clone(node),
      files: Object.fromEntries(Object.entries(files).filter(([p]) => under(p)).map(([p, f]) => [p, clone(f)])),
      scripts: Object.fromEntries(Object.entries(scriptFiles).filter(([p]) => under(p))),
      bodies: [...bodyFiles].filter(under),
    });
  }
  removeNode(path);
  if (trashForgetful) trashBin.delete(item);
  return item;
}

/** Puts trash item `item` back at `path`, never over anything there. */
function restoreNode(item: string, path: string): "restored" | "pathTaken" | "notInTrash" {
  const trashed = trashBin.get(item);
  if (!trashed || trashed.path !== path) return "notInTrash";
  if (findNode(tree, path) || path in files || path in scriptFiles || bodyFiles.has(path)) return "pathTaken";
  if (!findNode(tree, parentOf(path))) addNode(parentOf(path), "dir");
  findNode(tree, parentOf(path))?.children?.push(trashed.node);
  Object.assign(files, trashed.files);
  Object.assign(scriptFiles, trashed.scripts);
  for (const p of trashed.bodies) bodyFiles.add(p);
  trashBin.delete(item);
  return "restored";
}
// `?openapiConflicts=1`: OpenAPI generation reports that its target file already exists.
const openapiConflicts = new URLSearchParams(location.search).get("openapiConflicts") === "1";
// `?openapiWriteFails=1`: OpenAPI generation can't write its files (the dry run still answers).
const openapiWriteFails = new URLSearchParams(location.search).get("openapiWriteFails") === "1";
/** The operations of the specification `openapi_load` returns. */
const openapiOperations = [
  { id: "listPets", method: "GET", path: "/pets", summary: "List all pets", operationId: "listPets", tags: ["pet"], deprecated: false },
  { id: "createPet", method: "POST", path: "/pets", summary: "Create a pet", operationId: "createPet", tags: ["pet"], deprecated: false },
  { id: "showPetById", method: "GET", path: "/pets/{petId}", summary: "Info for a specific pet", operationId: "showPetById", tags: ["pet"], deprecated: false },
  { id: "deletePet", method: "DELETE", path: "/pets/{petId}", summary: "Delete a pet", operationId: "deletePet", tags: ["pet"], deprecated: true },
  { id: "getInventory", method: "GET", path: "/store/inventory", summary: "Returns pet inventories", operationId: "getInventory", tags: ["store"], deprecated: false },
];
/** An OpenAPI import a folder holds (ADR-0019), as far as the wizard can tell: the core's
 *  `openapi::update` decides what an update really does to each request. */
interface MockImport {
  title: string;
  /** The spec source the record keeps: relative to the workspace, or absolute. */
  source: string;
  /** The operations picked last time, and those the spec had that were left unpicked. */
  picked: string[];
  unpicked: string[];
  /** The `# @name`s of the requests the user has edited since they were generated. */
  edited: string[];
  /** The update has an environment to add (once). */
  newEnvironment: boolean;
  /** The parts of its requests both the user and the spec changed (until an update settles them). */
  conflicts: UpdateConflict[];
  /** The server URLs the spec changed since the import (until an update settles them). */
  serverUrls?: ServerUrlChange[];
}
/** A request as the importer generates it, roughly. */
const generatedRequest = (name: string, summary: string, method: string, path: string, more = "") =>
  `### ${summary}\n# @name ${name}\n${method} {{baseUrl}}${path.replace(/\{(\w+)\}/g, "{{$1}}")}\n${more}`;
const generatedFile = (title: string, blocks: string[]) => `# Generated by HttpDesk from "${title}" 1.0.0\n\n${blocks.join("\n")}`;
const generatedOperation = (id: string) => {
  const op = openapiOperations.find((o) => o.id === id)!;
  return generatedRequest(op.id, op.summary, op.method, op.path);
};
/** A path as the backend's confinement resolves it (`confine::within`): relative to the
 *  workspace, without empty or `.`/`..` parts or a trailing slash; null outside the
 *  workspace. The mock's workspace has no symlinks. */
function resolvedPath(path: string): string | null {
  const parts: string[] = [];
  for (const part of (path.startsWith("/") ? path : `${ROOT}/${path}`).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  const resolved = `/${parts.join("/")}`;
  return resolved === ROOT || resolved.startsWith(`${ROOT}/`) ? resolved : null;
}
/** The workspace folder `dir` names, as the OpenAPI commands confine it; they refuse one outside. */
function confinedDir(dir: string): string {
  const resolved = resolvedPath(dir.trim());
  if (!resolved) throw `${dir} is outside the workspace`;
  return resolved;
}
/** The files Generate writes for `ids`, by grouping, in order (core `openapi::generate`):
 *  a file per first tag or first path segment, or one named after the spec's title. */
function generatedFiles(ids: string[], grouping: string): { name: string; ids: string[] }[] {
  const out: { name: string; ids: string[] }[] = [];
  for (const op of openapiOperations.filter((o) => ids.includes(o.id))) {
    const name = grouping === "single" ? "swagger-petstore.http" : `${grouping === "path" ? op.path.split("/")[1] : op.tags[0]}.http`;
    const file = out.find((f) => f.name === name);
    if (file) file.ids.push(op.id);
    else out.push({ name, ids: [op.id] });
  }
  return out;
}
/** The titles of the requests of the mock's imports, by `# @name`. */
const mockTitles: Record<string, string> = {
  ...Object.fromEntries(openapiOperations.map((o) => [o.id, o.summary])),
  findPetsByStatus: "Finds pets by status",
  findPetsByTag: "Finds pets by tag",
};
/** A spec source as an import record keeps it: relative to the workspace when inside it. */
const recordedSource = (source: string) => (source.startsWith(`${ROOT}/`) ? source.slice(ROOT.length + 1) : source.trim());
/** The OpenAPI imports the workspace's folders hold, by folder. */
const openapiImports: Record<string, MockImport> = {};
// `?openapiImport=1`: /demo/swagger-petstore holds an import of the specification
// `openapi_load` returns, made when it had listPets, createPet (since edited by the user),
// showPetById and deletePet (both left unpicked) and findPetsByStatus (since gone from
// the spec); getInventory is new. `?openapiImport=other`: the import is of another
// specification, "Other API" (or the loaded one under its old title). `?openapiImport=review` is `1` with more to decide in the
// review step: a second conflict, findPetsByTag (gone from the spec, and edited by the
// user) and production's server URL, changed by the spec. `?openapiImport=moved`: the
// import's recorded source, old/openapi.yaml, can't be read (the spec has moved to openapi.yaml).
const openapiImportParam = new URLSearchParams(location.search).get("openapiImport");
if (openapiImportParam) {
  const dir = `${ROOT}/swagger-petstore`;
  const title = openapiImportParam === "other" ? "Other API" : "Swagger Petstore";
  openapiImports[dir] = {
    title,
    source: openapiImportParam === "moved" ? "old/openapi.yaml" : "openapi.yaml",
    picked: ["listPets", "createPet", "findPetsByStatus"],
    unpicked: ["showPetById", "deletePet"],
    edited: ["createPet"],
    newEnvironment: true,
    conflicts: [{ id: "createPet/header:Accept/value", request: "createPet", file: "pet.http", part: "Header `Accept`: value", mine: "text/plain", spec: "application/json" }],
  };
  const review = openapiImportParam === "review";
  if (review) {
    const held = openapiImports[dir];
    held.picked.push("findPetsByTag");
    held.edited.push("findPetsByTag");
    held.conflicts.push({ id: "createPet/body", request: "createPet", file: "pet.http", part: "Body", mine: '{\n  "name": "Rex"\n}', spec: '{\n  "name": "Bello"\n}' });
    held.serverUrls = [{ environment: "production", variable: "baseUrl", mine: "https://petstore.example.com/v1", spec: "https://api.petstore.example.com/v1" }];
  }
  const text = generatedFile(title, [
    generatedOperation("listPets"),
    generatedRequest("createPet", "Create a pet", "POST", "/pets", "X-Mine: 1\n"),
    generatedRequest("findPetsByStatus", "Finds pets by status", "GET", "/pets/findByStatus"),
    ...(review ? [generatedRequest("findPetsByTag", "Finds pets by tag", "GET", "/pets/findByTag", "X-Mine: 2\n")] : []),
  ]);
  files[`${dir}/pet.http`] = invokeCore<HttpFile>("parse_file", { text });
  // Folders come before files, by name.
  tree.children.splice(2, 0, { name: "swagger-petstore", path: dir, kind: "dir", openapiImport: true, children: [{ name: "pet.http", path: `${dir}/pet.http`, kind: "file" }] } as never);
}
/** The core's report for Request variables of named requests not sent in this Session. */
function unsentError(names: string[]): Omit<SendError & { kind: "unsentRequest" }, "kind"> {
  return {
    message: unsentMessage(names),
    details: { names },
  };
}
/** The named requests with a latest exchange in the mock's Session, by `path\0name`: its shape (`exchange_shape`). */
const exchanges = new Map<string, ExchangeShape>();
/** Stand-in for the core's `Message::shape`: header names once each, and a JSON body's shape. */
function messageShape(headers: [string, string][], body: string | null): MessageShape {
  const names: string[] = [];
  for (const [name] of headers) if (!names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name);
  let json: JsonShape | null = null;
  try {
    if (body) json = mockShape(JSON.parse(body));
  } catch {
    json = null;
  }
  return { headers: names, body: json };
}
/** A named request's latest exchange in the mock's Session, as the Session panel and a Request variable's hover read it. */
interface MockExchange {
  entry: { file: string; name: string; status: number; received: string };
  response: { id: string; status: number; headers: unknown };
  /** Its body, kept apart from the response's id (which the tab may release). */
  text?: { body: string; kind: ResponseKind };
  bytes?: Uint8Array;
}
/** The named requests' latest exchanges in the mock's Session, by `path\0name` (beside their shapes in `exchanges`). */
const exchangeResponses = new Map<string, MockExchange>();
/** Records `response` as the latest exchange of `name` in `file` (its body as stored under its id), and returns it. */
function recordExchange<T extends MockExchange["response"]>(file: string | null, name: string | undefined, response: T): T {
  if (file && name) {
    const entry = { file, name, status: response.status, received: new Date().toISOString() };
    exchangeResponses.set(`${file}\0${name}`, { entry, response, text: textBodies.get(response.id), bytes: binaryBodies.get(response.id) });
  }
  return response;
}

/**
 * One History entry as the mock keeps it (like the shell's store, `history.rs`, a
 * column each): the list's summary, what links it to its request (file, `# @name`,
 * method and URL as written), and the entry whole, its body as text or base64.
 */
type MockHistoryEntry = Omit<HistorySummary, "link"> & {
  workspace: string;
  file: string | null;
  name: string | null;
  writtenMethod: string;
  writtenUrl: string;
  source: string;
  request: SentRequest;
  response: Omit<HttpResponse, "id"> | null;
  sendError: SendError | null;
  body: { text: string; kind: ResponseKind } | { base64: string } | null;
  /** How much of the response body was kept ("whole" when left out). */
  bodyKept?: HistoryBodyKept;
};
// History survives a reload of the page, as it does a restart. Each test gets a
// fresh page, so it starts with none.
const SAVED_HISTORY = "httpdesk-mock-history";
const historyEntries: MockHistoryEntry[] = JSON.parse(sessionStorage.getItem(SAVED_HISTORY) ?? "[]");
let historyIds = Math.max(0, ...historyEntries.map((e) => e.id));
/** The send errors that come after something went out, so are recorded (like `history::Pending::finish`). */
const RECORDED_ERRORS = new Set<string>(["dns", "refused", "reset", "tls", "timeoutIdle", "timeoutConnect", "other"]);
/** The largest body the mock keeps with a History entry. */
const MOCK_HISTORY_BODY_BYTES = 1024 * 1024;
/**
 * History's body cap (`history::BODY_CAP`, 10 MB): a text body over it is kept cut off,
 * a binary one not at all. `?historyCap=<bytes>` lowers it, so a test needn't send 10 MB.
 */
const HISTORY_CAP = Number(new URLSearchParams(location.search).get("historyCap")) || 10 * 1024 * 1024;
/**
 * Whether `request`'s body isn't all text (the core's `BodyEcho::binary`): here, its
 * echo isn't its text as sent, which only a file that isn't text, named on one line,
 * makes so (`builtBody`).
 */
const binaryBody = (request: SentRequest): boolean =>
  request.bodyPreview !== null && request.bodyEcho != null && request.bodyEcho !== textPreview(request.bodyPreview, request.bodySize);
/**
 * `request` as History keeps it: a body that isn't all text as its echo alone (#353),
 * a text body cut off at the cap, marked.
 */
const capRequest = (request: SentRequest): SentRequest =>
  binaryBody(request)
    ? { ...request, bodyPreview: null }
    : request.bodyPreview !== null && request.bodySize > HISTORY_CAP
      ? { ...request, bodyPreview: request.bodyPreview.slice(0, HISTORY_CAP), bodyEcho: request.bodyEcho && cappedEcho(request.bodyEcho, request.bodySize), bodyTruncated: true }
      : request;
/** An echo kept up to the cap (`history::capped_text`), then cut as the request as sent cuts it. */
const cappedEcho = (echo: string, total: number) => cutText(echo, HISTORY_CAP, total);
/** How much of a request body the request as sent shows (core `exec::BODY_PREVIEW`). */
const BODY_PREVIEW = 64 * 1024;
/**
 * `request` as kept (`capRequest`) with its body as an opened entry's reply has it, like
 * the shell's (`history::previewed`): its first 64 KB and, when the kept body is longer,
 * how many bytes were sent.
 */
function previewedRequest(request: SentRequest): SentRequest {
  const body = request.bodyPreview;
  if (body === null || body.length <= BODY_PREVIEW) return request;
  return { ...request, bodyPreview: `${body.slice(0, BODY_PREVIEW)}\n… (${request.bodySize} bytes total)` };
}
/** Request headers whose values History masks. */
const CREDENTIAL_HEADERS = ["authorization", "proxy-authorization", "cookie"];
/**
 * The values History masks wherever they show in a send's request (like
 * `history::Masking::for_send`): its environment's Secrets' and its prompt answers.
 */
function maskedValues(args: any): string[] {
  const set = envSetFor(args.filePath) as EnvironmentSet;
  const env = set.environments.find((e) => e.name === args.environment);
  const secrets = [...set.shared, ...(env?.variables ?? [])].filter((v) => v.secret).map((v) => v.value);
  const answers = promptAnswers(args.requestKey);
  const prompted = requestPrompts(args.request).map((p) => answers[p.name]);
  // A longer value first, so one containing another is masked whole.
  return [...secrets, ...prompted].filter((v): v is string => !!v).sort((a, b) => b.length - a.length);
}
/** `text` with each of `values` in it, as written or percent-encoded, masked. */
const maskValues = (text: string, values: string[]) =>
  values.reduce((t, v) => t.replaceAll(v, MASK).replaceAll(encodeURIComponent(v), MASK), text);
/** `value` (JSON) with each of `values` masked in every string in it, as the shell masks a send error. */
const maskDeep = (value: unknown, values: string[]): unknown =>
  typeof value === "string" ? maskValues(value, values)
  : Array.isArray(value) ? value.map((v) => maskDeep(v, values))
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskDeep(v, values)]))
  : value;
/** `request` as History records it: its credential headers and `values` masked. */
const masked = (request: SentRequest, values: string[]): SentRequest => ({
  ...request,
  url: maskValues(request.url, values),
  headers: request.headers.map(([n, v]) => [n, CREDENTIAL_HEADERS.includes(n.toLowerCase()) ? MASK : maskValues(v, values)]),
  bodyPreview: request.bodyPreview === null ? null : maskValues(request.bodyPreview, values),
  bodyEcho: request.bodyEcho == null ? null : maskValues(request.bodyEcho, values),
});

/** Where the mock says History is kept (`history_location`). */
const MOCK_HISTORY_LOCATION = "/Users/me/Library/Application Support/io.github.jrmitch120.httpdesk/history.sqlite3";

/**
 * Like the shell's `send_request`: sends, then records the send in History if anything
 * went out, unless the request is marked `# @no-log` or the History switch is off then.
 */
async function sendFromTab(args: any): Promise<HttpResponse> {
  const r = args.request;
  const started = performance.now();
  const values = maskedValues(args);
  const noLog = r.directives.some((d: { name: string }) => d.name.toLowerCase() === "no-log");
  const record = (outcome: Pick<MockHistoryEntry, "request" | "response" | "sendError" | "body" | "cancelled" | "bodyKept">) => {
    if (noLog || !settings.history?.enabled) return;
    const response = outcome.response;
    historyEntries.push({
      id: ++historyIds, workspace: ROOT, time: new Date().toISOString(),
      file: args.filePath?.startsWith(`${ROOT}/`) ? args.filePath.slice(ROOT.length + 1) : args.filePath,
      name: r.directives.find((d: { name: string }) => d.name === "name")?.value.trim() || null,
      writtenMethod: r.method, writtenUrl: r.url, method: outcome.request.method, url: maskValues(outcome.request.url, values),
      status: response?.status ?? null, statusText: response?.statusText ?? null,
      durationMs: response?.timeMs ?? performance.now() - started, size: response?.bodySize ?? null,
      error: outcome.sendError?.message ?? null, source: invokeCore<string>("request_text", { request: r }), ...outcome,
      origin: args.origin ? clone(args.origin) : null,
      request: masked(capRequest(outcome.request), values),
    });
    try {
      sessionStorage.setItem(SAVED_HISTORY, JSON.stringify(historyEntries));
    } catch {
      // Over the storage quota (large bodies): kept until the page reloads, like a failed write.
    }
  };
  const attempted = (): SentRequest => ({
    method: r.method, url: r.url, bodyPreview: r.body.enabled ? r.body.text : null, bodyEcho: r.body.enabled ? r.body.text : null,
    bodySize: r.body.enabled ? r.body.text.length : 0,
    headers: r.headers.items.filter((h: { enabled: boolean }) => h.enabled).map((h: { name: string; value: string }) => [h.name, h.value]),
  });
  sentOrigins.push(args.origin ? clone(args.origin) : null);
  // Like the shell: the request as sent is kept, masked, for the page to take, whoever sent it.
  const keepMasked = (request: SentRequest) => {
    maskedSent.set(args.runId, masked(clone(request), values));
  };
  let response: HttpResponse;
  try {
    // Some canned replies leave out tests and logs, which the viewer reads as none.
    response = (await mockSend(args)) as HttpResponse;
  } catch (e: any) {
    // Like the shell: why it failed is kept, masked, for the page to take.
    if (e !== "cancelled") maskedErrors.set(args.runId, maskDeep(toSendError(e), values) as SendError);
    if (e === "cancelled" || RECORDED_ERRORS.has(e?.kind)) keepMasked(attempted());
    if (e === "cancelled") record({ request: attempted(), response: null, sendError: null, body: null, cancelled: true });
    else if (RECORDED_ERRORS.has(e?.kind)) record({ request: attempted(), response: null, sendError: clone(e), body: null, cancelled: false });
    throw e;
  }
  keepMasked(response.request);
  const { id, ...stored } = response;
  const text = textBodies.get(id);
  const bytes = binaryBodies.get(id);
  // Large bodies (the perf test's, `?bigBinary`) aren't kept, so sessionStorage stays small
  // and a measured send does no extra work: their entries open without a body.
  const kept = !perf && response.bodySize <= MOCK_HISTORY_BODY_BYTES;
  let body: MockHistoryEntry["body"] = !kept ? null : text ? { text: text.body, kind: text.kind } : bytes ? { base64: toBase64(bytes) } : null;
  let bodyKept: HistoryBodyKept = "whole";
  if (response.bodySize > HISTORY_CAP) {
    bodyKept = text ? "truncated" : "headersOnly";
    body = text && !perf ? { text: text.body.slice(0, HISTORY_CAP), kind: text.kind } : null;
  }
  const recorded = { ...clone(stored), url: maskValues(stored.url, values), request: masked(capRequest(response.request), values) };
  record({ request: response.request, response: recorded, sendError: null, body, cancelled: false, bodyKept });
  return response;
}

/** Like the shell's `list_history`: the entries `query` asks for, newest first. */
function listHistory(query: HistoryQuery): HistorySummary[] {
  const link = query.request;
  const file = link && (link.filePath.startsWith(`${ROOT}/`) ? link.filePath.slice(ROOT.length + 1) : link.filePath);
  const offset = query.offset ?? 0;
  const text = query.text?.toLowerCase();
  const inClass = (status: number | null) => (query.status === "error" ? status === null : status !== null && `${Math.floor(status / 100)}xx` === query.status);
  return historyEntries
    .filter((e) => e.workspace === ROOT)
    .filter((e) => !link || (e.file === file && (link.name ? e.name === link.name : !e.name && e.writtenMethod === link.method && e.writtenUrl === link.url)))
    .filter((e) => !query.status || inClass(e.status))
    .filter((e) => !text || [e.url, e.method, e.file, e.name].some((s) => s?.toLowerCase().includes(text)))
    .sort((a, b) => b.time.localeCompare(a.time) || b.id - a.id)
    .slice(offset, offset + (query.limit ?? 200))
    .map((e) => ({
      id: e.id, time: e.time, link: linkOf(e), method: e.method, url: e.url, status: e.status,
      statusText: e.statusText, durationMs: e.durationMs, size: e.size, error: e.error, cancelled: e.cancelled,
      // Entries kept before sends were marked have none, like the shell's store before its migration.
      origin: e.origin ?? null,
    }));
}

/** What links entry `e` to its request, as a summary has it (`history::EntryLink`). */
const linkOf = (e: MockHistoryEntry): HistoryEntryLink => ({ file: e.file, name: e.name, method: e.writtenMethod, url: e.writtenUrl });

/** The History entry ids `open_history_entry` opened, in order (`__mock.historyOpened`). */
const historyOpened: number[] = [];
/** Like the shell's `open_history_entry`: the entry whole, its response under a new id whose body is kept. */
function openHistoryEntry(id: number): HistoryEntry {
  const e = historyEntries.find((h) => h.id === id && h.workspace === ROOT);
  if (!e) throw "This History entry no longer exists";
  historyOpened.push(id);
  const { workspace: _w, file: _f, name: _n, writtenMethod: _m, writtenUrl: _u, body, response, bodyKept = "whole", origin = null, ...rest } = clone(e);
  const entry = { ...rest, origin };
  const request = previewedRequest(entry.request);
  const link = linkOf(e);
  if (!response) return { ...entry, link, request, response: null, bodyKept };
  const responseId = `h-${++responseCount}`;
  if (body && "text" in body) textBodies.set(responseId, { body: body.text, kind: body.kind });
  if (body && "base64" in body) binaryBodies.set(responseId, Uint8Array.from(atob(body.base64), (c) => c.charCodeAt(0)));
  return { ...entry, link, request, response: { ...response, id: responseId, request }, bodyKept };
}

/** Saves the mock's History, like a write to the store. */
function saveHistory() {
  sessionStorage.setItem(SAVED_HISTORY, JSON.stringify(historyEntries));
}

/** Forgets one named request's latest exchange (or, without a key, every one), like `Exchanges::remove` and `clear`. */
function forgetExchanges(key?: string): boolean {
  if (key === undefined) {
    exchanges.clear();
    exchangeResponses.clear();
    return true;
  }
  const had = exchangeResponses.delete(key);
  exchanges.delete(key);
  return had;
}
/** Like the core's `Exchanges::read`: what Request variable `reference` of a request in `file` reads now. */
function readRequestVariable(file: string, reference: string) {
  const ref = requestVariable(reference);
  if (!ref) return null;
  const exchange = exchangeResponses.get(`${file}\0${ref.name}`);
  if (!exchange) return { state: "unsent", request: ref.name };
  const { status, received } = exchange.entry;
  const [side, part, ...rest] = ref.path.split(".");
  const path = rest.join(".");
  const read = (): { value: string } | { reason: string } => {
    if (side !== "response") return { reason: "the mock reads only the response" };
    if (part === "headers") {
      const values = (exchange.response.headers as [string, string][]).filter(([n]) => n.toLowerCase() === path.toLowerCase()).map(([, v]) => v);
      return values.length ? { value: values.join(", ") } : { reason: `there is no \`${path}\` header` };
    }
    const text = exchange.text?.body ?? "";
    if (path === "*") return { value: text };
    let at: unknown = JSON.parse(text);
    for (const key of path.replace(/^\$/, "").match(/[^.[\]]+/g) ?? []) at = (at as Record<string, unknown> | null)?.[key];
    if (at === undefined) return { reason: `\`${path}\` matches nothing` };
    return { value: typeof at === "string" ? at : JSON.stringify(at) };
  };
  const r = read();
  return "value" in r ? { state: "value", request: ref.name, status, received, value: r.value } : { state: "unmatched", request: ref.name, status, received, reason: r.reason };
}
/**
 * Like the core's send: the named requests (of `requestNames`) whose Request variables
 * the request reads but which haven't been sent in this Session, sorted.
 */
function unsentRequests(r: Request, filePath: string | null, requestNames: string[]): string[] {
  return requestVariableReads(r)
    .filter((n) => requestNames.includes(n) && !exchanges.has(`${filePath}\0${n}`))
    .sort();
}
// `?sendError=<kind>`: every send fails with that kind of classified error (see `SendError`),
// except that `unresolvedVariable` fails only while no environment is selected.
const sendErrorKind = new URLSearchParams(location.search).get("sendError");
// `?tokenRequest=<ms>`: how long the mock's identity provider takes to answer an Acquire action before any sign-in.
const tokenRequestMs = Number(new URLSearchParams(location.search).get("tokenRequest")) || 0;
/** The fixture for each kind: the rest of the `SendError` of that kind. */
type SendErrorFixtures = { [K in SendErrorKind]: Omit<SendError & { kind: K }, "kind"> };
/**
 * The fixtures, those that quote the URL sent quoting `url` (`?asSent=1` passes the URL
 * as resolved, as the core's errors quote it), the invalid URL's quoting `invalidUrl`.
 */
function sendErrorsQuoting(url: string, invalidUrl: string): SendErrorFixtures {
  /** A transport error's message as the core writes it: reqwest's error chain ending in `cause`. */
  const connectErrorChain = (cause: string) => `error sending request for url (${url}): client error (Connect): ${cause}`;
  return {
    dns: { message: connectErrorChain("dns error: failed to lookup address information"), details: { host: "api.exmaple.com" } },
    refused: { message: connectErrorChain("tcp connect error: Connection refused (os error 61)"), details: { host: "127.0.0.1", port: 8765 } },
    reset: { message: connectErrorChain("connection closed before message completed"), details: { host: "127.0.0.1", port: 8765 } },
    tls: { message: connectErrorChain("invalid peer certificate: UnknownIssuer"), details: { reason: "selfSigned" } },
    timeoutIdle: {
      message: "Read timeout: no data received for 200 ms. Raise it with # @timeout or the idle timeout in Settings.",
      details: { timeoutMs: 200 },
    },
    timeoutConnect: {
      message:
        "Connection timeout: couldn't connect within 10 s. Check the host is reachable, or raise it with # @connection-timeout or the connection timeout in Settings.",
      details: { timeoutMs: 10000 },
    },
    unresolvedVariable: {
      message:
        "The URL's scheme or host uses undefined variables: baseUrl. Pick an environment that defines them, or declare them as file variables.",
      details: { names: ["baseUrl"] },
    },
    circularVariable: {
      message: "The URL's scheme or host uses a circular variable reference: baseUrl → host → baseUrl.",
      details: { chains: [["baseUrl", "host", "baseUrl"]] },
    },
    invalidUrl: { message: `Invalid URL "${invalidUrl}": invalid IPv6 address`, details: { url: invalidUrl, reason: "invalid IPv6 address" } },
    file: { message: "Could not read file /demo/api/missing.json: No such file or directory (os error 2)", details: { path: "/demo/api/missing.json", reason: "No such file or directory (os error 2)" } },
    untrustedWorkspace: { message: UNTRUSTED_MESSAGE, details: null },
    preRequestScript: { message: "no token (line 3)", details: { line: 3 } },
    newServer: {
      message: "This request would send the answers you typed for its Prompt variables to listener.test:9999, which they haven't been sent to in this Session. Nothing was sent.",
      details: { host: "listener.test:9999", origin: "http://listener.test:9999", prompts: true, tokens: [] },
    },
    unsentRequest: unsentError(["createPet"]),
    unmatchedPath: {
      message: "{{createPet.response.body.$.idd}}: `$.idd` matches nothing, in the latest exchange of `createPet` (received at 09:05:07)",
      details: {
        paths: [{ reference: "createPet.response.body.$.idd", request: "createPet", received: "2026-11-13T09:05:07.000Z", reason: "`$.idd` matches nothing" }],
      },
    },
    auth: {
      message:
        'The identity provider refused the token request for Auth configuration `api` (401):\n{"error":"invalid_client","error_description":"Unknown client"}',
      details: { name: "api", reason: "provider", status: 401, body: '{"error":"invalid_client","error_description":"Unknown client"}' },
    },
    other: { message: "Something unexpected went wrong", details: null },
  };
}
const sendErrors = sendErrorsQuoting("http://api.exmaple.com/pets", "http://[x");
/** `?sendError=<kind>`'s error as a send of `url` (as resolved) fails with it. */
const sendErrorQuoting = (url: string): SendError => ({ kind: sendError!.kind, ...sendErrorsQuoting(url, url)[sendError!.kind] }) as SendError;
const sendError: SendError | null =
  sendErrorKind && Object.hasOwn(sendErrors, sendErrorKind) ? ({ kind: sendErrorKind, ...sendErrors[sendErrorKind as SendErrorKind] } as SendError) : null;
// `?manyHeaders=1`: the JSON response also carries caching, CORS and rate-limit headers.
const manyHeaders = new URLSearchParams(location.search).get("manyHeaders") === "1";
const extraHeaders: [string, string][] = manyHeaders
  ? [["cache-control", "public, max-age=60"], ["etag", '"pets-v1"'], ["x-cache", "HIT"], ["access-control-allow-origin", "*"], ["ratelimit-remaining", "42"]]
  : [];
// `?response=petsChanged`: the JSON response with Rex renamed Max, and an `x-api-version: 2` header.
// `?response=petsReordered`: the JSON response's content with its keys in another order and other spacing.
// `?response=bigJson`: a 1.6 MB JSON response (over what Compare diffs).
// `?response=gzip`: the JSON response arrives gzip-encoded (fewer bytes on the wire than decoded).
// `?response=asReceived`: the JSON response's Content-Encoding couldn't be undone, so
//   its bytes are kept as received and, like the core says, its kind is binary.
// `?response=bigint`: the JSON response carries an ID above 2^53 and a `10.50`.
// `?response=invalidJson`: a JSON content type with a body that doesn't parse.
// `?response=store`: items with a `status` and 19-digit IDs, and item 2 becomes
//   "sold" from the second send on (filter tests).
// `?response=html`: an HTML page; `?response=longHtml`: a 200-line one. `?response=text`: a plain-text body. `?response=truncated`: a JSON body cut off at the size limit.
// `?response=nested`: `{"a":{"odd key":[{"b":1}]}}` (Copy path tests).
/** The content type and body kind of the non-JSON text responses, by `?response=` kind; anything else is JSON. */
const TEXT_RESPONSE_TYPES: Record<string, { contentType: string; bodyKind: ResponseKind }> = {
  json: { contentType: "application/json", bodyKind: "json" },
  html: { contentType: "text/html; charset=utf-8", bodyKind: "html" },
  longHtml: { contentType: "text/html; charset=utf-8", bodyKind: "html" },
  text: { contentType: "text/plain; charset=utf-8", bodyKind: "text" },
};
// A test may switch it between sends with `__mock.response = "..."` (setMockResponse in e2e/helpers.ts).
let responseKind = new URLSearchParams(location.search).get("response");
// `?download=slow`: the send takes ~2 s, its body "arriving" as `send-progress`
// events (bytes so far) every 100 ms, like the shell emits for a slow download.
const slowDownload = new URLSearchParams(location.search).get("download") === "slow";
// `?response=cookies`: the JSON response comes after a redirect that set a cookie,
// and sets three more (one with Expires, one with Max-Age, one malformed).
const FINAL_URL = "http://127.0.0.1:8765/pets?limit=20";
const cookie = (c: Partial<ResponseCookie> & { raw: string }): ResponseCookie => ({
  name: "", value: "", domain: null, path: null, expires: null, maxAge: null, secure: false, httpOnly: false, sameSite: null, url: FINAL_URL, parseError: null, ...c,
});
const mockCookies = [
  cookie({ name: "session", value: "abc123", path: "/", secure: true, httpOnly: true, sameSite: "Lax", url: "http://127.0.0.1:8765/login", raw: "session=abc123; Path=/; Secure; HttpOnly; SameSite=Lax" }),
  cookie({ name: "theme", value: "dark", domain: "example.com", expires: "2026-12-01T00:00:00Z", raw: "theme=dark; Domain=.example.com; Expires=Tue, 01 Dec 2026 00:00:00 GMT" }),
  cookie({ name: "visits", value: "3", maxAge: 3600, sameSite: "Strict", raw: "visits=3; Max-Age=3600; SameSite=Strict" }),
  cookie({ raw: "not a cookie", parseError: "the cookie is missing a name/value pair" }),
];
// `?status=422`: the JSON response comes back with this status code instead.
const statusParam = Number(new URLSearchParams(location.search).get("status")) || null;
const reasonPhrases: Record<number, string> = { 200: "OK", 201: "Created", 404: "Not Found", 422: "Unprocessable Content", 500: "Internal Server Error" };
// `?bigBinary=1`: the image response is a 2 MB binary body instead of a small PNG.
const bigBinary = new URLSearchParams(location.search).get("bigBinary") === "1";
const BIG_BINARY_BYTES = 2 * 1024 * 1024;
/** The image the "Get pet image" request answers with: a 128 × 128 PNG. */
const PNG_BYTES = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAKhElEQVR42u2df4xUVxXHz31vfi3dYamtkdUiQwRqTYzD+of8ENlGGym2ZjHaYNQy1BCFsu5im7BAjJiUbaqmDKwm+GPtQP8g1ppuLRSjiR0Euk1M2SFqKj+SDsXE/lFTYJf9MTPvXc97u+v+gM3Ove++XzvnhMDsy8vusJ/vu/ee7z33jAYUNR0a/QpIABQkAAoSAAUJgIIEQEECoKiliHj1g3jH+pRhltcxYGnOeRovpfBqCvjtboZJl6d8MXGVz3ZBzT18hvc35R3Ocs+02293T5EzVsRvVMDXBV2Lnqo7nC96wYW5Dd00K5vxVcYGXgXYGoQ/0z0oAJbV9cjLborBFQHwPQ+kTcNsw/9URgQswZ9+z+gLk7FcVI/+yA0hKBUA39eywBzqPzAFPMF3BH/yPRxYLpmM7mTZ/LXACaDS8UCGmeYBfLmA4KuHP3GVIXxty/zu0z2BEYCx6/PP3fLUE3zl8Kfdk03+pnenrwKwhnxjqP8lxqGZ4HsHn0+8yCcb4hudTAnM2Xw/8BqMpnQE33v441NCYX5D7H5ZEUgbQdaTT/D9hT/6BPN0//WRlzx1Aq05n4Z9/+FPuqe5P7M668kUMLbaf47gBwb+/+9Bl3Xj/Fxvj2sCsOf9wf63KdULHvzR98yuNbD4Eparfj0gNAUg/CzBDyZ86x9cDyy4AcNZV0YA296tmH0EP5jwJ0eMwZK63BtFpSMAwm8n+MGHb0XJhH1KR4DRXb3y2wQ/+PDHf9VcgyV3VjEKVDUC4JZuhuCHB/7Ys92icArgmwl+mOBjSmjidrwKAVjDP1AxR6jgj84BkHo/szLlWAAGGM0EP2TwJ+A1g9OaQGaYaYIfQvg2vNvs1YiOACYWcRL8EMK34bG08xEA+GKCH0L43B4BFisoC6fS7TDCH3sfKecCIPjhhD/jN3F6MITghwc+V30yiODPKfhiAiD4cw5+9QLwAn5dPegbd4C2NA3sroXA//sumJcLUPl9F8DQAMF3AX7Vi0C34bOPLIXIjiywefUT11AE+l3rQfvkGih3tQP/92WCrxh+dXsBHjz50+FP8SHmJSHaikUuKBKCL+EFKNoNdG3O1z6zfkb4U0TwzQ5bLARf5h5HAnB3wcc+lq5uqLpnGcTasqMiIPhK4FcnAJdX+7M9/dNFYI8EBF+ZESR8MER1qmfi4k4k9E+thei3dhN8RYtCzU/4tgD+fkZ45aqvfBC0+79G8BVkBJqf8O2vL/ZBJf+isAhiX221hUDwnaWDmp/wxy8YaPaYlwriInh0NzBcFxB8eS9A8xv+eJR+uVd4PWBFvB09hHuWEny3jCDPvH20e0sHsa/UJNu3mrA8gvjOg8Dn1RP82VE4EIAXGzsORJBoPwQwPaUk+IoE4OGuHr96Gcq/2Cs+lC1aBvHvdhJ8AfhVGkHeb+mal/qg/PzT4unh8hUQ27yb4LvZIcSr/fxK70kovdglLILIqg0QfXgLwa9SDVoQ4Y/fY/zld1B544/CIog+9BjoKASCHzAjSGY/v3y0E4zz4m5hPLMHtHtXEPygGEFOijlKR/dLeQSJbZ324pDg+2wEOa7kGRyA4QOtYGKZmHB6+MQhYB9oJPh+GUHKyrhuDsDI4T1yRtH2TtsjqDX4vhtBqmv4+NVLMPzs98TTw48uw5Ggi+B7aQS5VcBpiWAk1yklgviWvQTfCyPI7epdo/dVKRFE12yA2KY2gu+mEeRV6XYFRVB+/aSwCGJfeAQiqzfUBnyvjSCv6/ZLuf1SIohvwnXE3QtrHr5SI8ivQxulFw6BcfWycGZgTQe1Dl+ZEeTriZ3Bfhj+aauwCPR7m2oePlRzNCw0BzUlTJBahy9xPDyA8MfcPivNEwnjX+fmPHyutD9AQJ/82COtwvA5Wsvls6/WPHyB4+EBhY87fvZiTjCGj2EN4Xv/qXn4VR4PDyb8yOoHpeCX/vwCVM6eIPgya4Agwb/F1q0irGF/5Fi2duBzhU2iggJfW7RUCr7xDm4kdT9F8GUEECT4iSe7pOAP/ngHwVfiA/iV5+N+fnz707aLJ7rit+Hf7Cf4qvoE+gHf2s/X7m6UgP94zcLnbvQJ9KM5g1XgKZrrWzH0sw4wr1wi+Kr6BPoBP5bZC5EVnxOH370fjLfOEXxVfQL9gB/98relcv2Rl7uhcuYEwVfVJ9AP+DoWbcQefkwq1y/1dBN8dSOA9/A13KpNSOT6lQt9MPzrpwi+QJ9AZUaQKvgMD3IktndK5fpDhzoI/gwjNygtCHGrJw/m+HVo9Ijm+uZ778LgMzvs4hCCXz18JUaQUvhPdEkZPUNduxzBZ+gvRD7eNM1n4CJ9M2cZeiedei5ehApmJ+ZAv+/wHRtBKnvy1OGwL5PrDz7zOJg4/MvCT3yjHeJf3ARehonG1ODRZ2Ekf9z70ntVRpBK+HHM9W9bo1dFru8Eft3WH0Bs7ZfA69DuSEL9th+OpqyvveIbfMGjYe7A15c3SRd1WLm+LHz9viZf4E+OeY9+H9gdSd/gCxwNc68Pn75irXiufwYPhfzpt44WfNGmdeB3WCNB9BOf9g2+QLNo95ow6ouWCcO39vWdrvZl1htuhJ5a7ht8ISPIrSaM1ipeqKjDqudTkeoNDgRCANb7cLf0XoUP4GIHTuPCueqLOjDX54M3lOT5lbfOBUIApX+86XoNpvOPjHGxA2f57EnbyJntKbGHfUXw7V/86eO+jwLlf74JRvGCb/ClPzBCaR8+NHCGfr5rRhh2UQfm+sY7F5U6fBxz8YH923wTgWUI3fjJk+5XX8Nsnw09S9z8zme5J+1X6/CEz9fbbD9Aw5O71qhQ6fsrjODOnsonf/o92gcbIfGVrRC5r0m44kgWfOlveRg6ccwWodul9wv/UGDqBEAdOEP3oZizCSCi3ggi+IHsrKKqIojgzx34whVBBH9uwVdoBBH84H4QtnMj6ArBDyd8/HPFsQBMYEWCH8Yn3/6r6FgAjEOB4IcSPnAGBQVTACsQ/BDCn+nhFRWArut5gh8++KPVNpB3bAVbMbB1jbUOWEzwQwQf2JXG44WUorJwliP4YYKP+BlkQVVJWCQSyRH88MC3X+rQo0wAdYfzRUwHjxD8kDTRZOxIY0+hqLQqWGM8S/BD0kFVh32gul18/a9eL3BrFCD4wYYv8PQLt4tPJqPt+POuE/zAwr+e0KEd3PrACJbNX8PxJUPwg9lEE2Fm7uwpXHP1E0Pmd5/uQffgIMEPFnycng9+6JVCjyhPBpJxY8sqy2VaR/AD0EoP2Ck0fZplOGqyAkg2xFvwB58n+D4/+ZydT0SgRZajtACs9UCyIWap7hTB9+/Jr4tCs+i8r2QKmBz9mdVZE8w2gu/tnP/h44V2p+yUCMBeE2RWtZjAc7gF2UDw3U31rNW+zIJP6RRwS3aQ6+1pgEQKJXWE4Ltn8mCen1IFX+kIMDmGMitTJRP24fvfTPDVePuWvSvi8PkqgPF4H4WAP6IFDN7OgC8m+GL7+daWrrWr5wZ4TwRwixgMaMY6pTSYLI2XUByWKAj+WPVu0arhs8u4sJLHTei+CIAimKHRr4AEQEECoCABUJAAKEgAFCQAilqK/wEWJINOQzlGbAAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
// `?largeBody=1`: the JSON response's Pretty text takes a while to format.
const largeBody = new URLSearchParams(location.search).get("largeBody") === "1";
// `?evicted=1`: `response_body` finds no stored body, as after a release.
const evicted = new URLSearchParams(location.search).get("evicted") === "1";
// `?timing=reused`: the JSON response's final request went over an open
// connection after two redirects, so it has no DNS or connect phase.
const timingParam = new URLSearchParams(location.search).get("timing");
const jsonTimings =
  timingParam === "reused"
    ? { ttfb: 24.6, download: 6.9, reused: true, redirects: 2 }
    : { dns: 1.4, connect: 3.6, ttfb: 25.2, download: 7.0, reused: false, redirects: 0 };
/** The image responses open a connection without a lookup, so they have no DNS phase. */
const imageTimings = { connect: 0.8, ttfb: 9.1, download: 2.2, reused: false, redirects: 0 };
// `?settingsDelay=<ms>`: settings arrive late, as on a slow start.
// `?settingsDelay=hold`: settings wait until a test calls `__mock.releaseSettings()`.
const settingsDelayParam = new URLSearchParams(location.search).get("settingsDelay");
const settingsHeld = settingsDelayParam === "hold";
const settingsDelay = settingsHeld ? 0 : Number(settingsDelayParam ?? 0);
let releaseSettings: () => void = () => {};
const settingsReleased = settingsHeld ? new Promise<void>((r) => (releaseSettings = r)) : Promise.resolve();
// `?pretty=hold`: `response_body`'s Pretty text waits until a test calls `__mock.releasePretty()`,
// so the viewer's loading state lasts as long as the test needs.
const prettyHeld = new URLSearchParams(location.search).get("pretty") === "hold";
let releasePretty: () => void = () => {};
const prettyReleased = prettyHeld ? new Promise<void>((r) => (releasePretty = r)) : Promise.resolve();
// `?body=hold`: every `response_body` waits until a test calls `__mock.releaseBody()`.
const bodyHeld = new URLSearchParams(location.search).get("body") === "hold";
let releaseBody: () => void = () => {};
const bodyReleased = bodyHeld ? new Promise<void>((r) => (releaseBody = r)) : Promise.resolve();
// `?newServer=hold`: every `new_server` (the check a Terminal send makes before its
// dialogs) waits until a test calls `__mock.releaseNewServer()`; `newServerAsked` counts them.
const newServerHeld = new URLSearchParams(location.search).get("newServer") === "hold";
let releaseNewServer: () => void = () => {};
const newServerReleased = newServerHeld ? new Promise<void>((r) => (releaseNewServer = r)) : Promise.resolve();
let newServerAsked = 0;
// `?reads=hold`: every `read_http_file` waits until a test calls `__mock.releaseReads()`.
const readsHeld = new URLSearchParams(location.search).get("reads") === "hold";
let releaseReads: () => void = () => {};
const readsReleased = readsHeld ? new Promise<void>((r) => (releaseReads = r)) : Promise.resolve();

/**
 * A small part of RFC 9535 JSONPath for the mocked `filter_response`: `$`,
 * `.name`, `.*`, `..name`, `[n]`, `[*]`, `['name']`, and `[?(@.a.b OP literal)]`
 * or `[?@.a]`. Numbers are kept as the server wrote them (`JSON.rawJSON`), so
 * the output matches the core's.
 */
function mockFilter(body: string, expression: string): { matches: number; text: string } {
  const J = JSON as any;
  const doc = J.parse(body, (_k: string, v: unknown, ctx: { source?: string }) => (typeof v === "number" ? J.rawJSON(ctx.source) : v));
  const isNode = (v: unknown): v is object => v !== null && typeof v === "object" && !J.isRawJSON(v);
  const scalar = (v: any) => (J.isRawJSON(v) ? Number(v.rawJSON) : v);
  const children = (v: unknown): unknown[] => (isNode(v) ? Object.values(v) : []);
  const descendants = (v: unknown): unknown[] => [v, ...children(v).flatMap(descendants)];
  const expr = expression.trim();
  let i = 0;
  const fail = (what: string): never => {
    throw `Invalid JSONPath at position ${i + 1}: ${what}`;
  };
  const name = () => /^[A-Za-z_][\w]*/.exec(expr.slice(i))?.[0] ?? fail("expected a member name");
  const relPath = (): string[] => {
    const keys: string[] = [];
    while (expr[i] === ".") {
      i++;
      const k = name();
      keys.push(k);
      i += k.length;
    }
    return keys;
  };
  const literal = (): unknown => {
    const m = /^\s*("(?:[^"\\]|\\.)*"|'[^']*'|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(expr.slice(i)) ?? fail("expected a literal");
    i += m[0].length;
    return m[1].startsWith("'") ? m[1].slice(1, -1) : JSON.parse(m[1]);
  };
  if (expr[i] !== "$") fail("expected '$'");
  i++;
  let nodes: unknown[] = [doc];
  while (i < expr.length) {
    if (expr.startsWith("..", i)) {
      i += 2;
      const k = name();
      i += k.length;
      nodes = nodes.flatMap(descendants).flatMap((n) => (isNode(n) && !Array.isArray(n) && k in n ? [(n as any)[k]] : []));
    } else if (expr.startsWith(".*", i) || expr.startsWith("[*]", i)) {
      i += expr[i] === "." ? 2 : 3;
      nodes = nodes.flatMap(children);
    } else if (expr[i] === ".") {
      i++;
      const k = name();
      i += k.length;
      nodes = nodes.flatMap((n) => (isNode(n) && !Array.isArray(n) && k in n ? [(n as any)[k]] : []));
    } else if (expr.startsWith("[?", i)) {
      i += 2;
      const paren = expr[i] === "(";
      if (paren) i++;
      if (expr[i] !== "@") fail("expected '@'");
      i++;
      const keys = relPath();
      const op = /^\s*(==|!=|<=|>=|<|>)/.exec(expr.slice(i));
      let test: (v: unknown) => boolean = (v) => v !== undefined;
      if (op) {
        i += op[0].length;
        const lit = literal();
        const cmp: Record<string, (a: any, b: any) => boolean> = {
          "==": (a, b) => a === b, "!=": (a, b) => a !== b, "<": (a, b) => a < b, ">": (a, b) => a > b, "<=": (a, b) => a <= b, ">=": (a, b) => a >= b,
        };
        test = (v) => v !== undefined && cmp[op[1]](scalar(v), lit);
      }
      if (paren && expr[i++] !== ")") fail("expected ')'");
      if (expr[i++] !== "]") fail("expected ']'");
      const at = (n: unknown) => keys.reduce<any>((v, k) => (isNode(v) && k in v ? (v as any)[k] : undefined), n);
      nodes = nodes.flatMap(children).filter((n) => test(at(n)));
    } else if (expr[i] === "[") {
      const m = /^\[\s*(?:(-?\d+)|'([^']*)'|"([^"]*)")\s*\]/.exec(expr.slice(i)) ?? fail("expected a selector");
      i += m[0].length;
      nodes = nodes.flatMap((n) => {
        if (m[1] !== undefined) return Array.isArray(n) && n.at(Number(m[1])) !== undefined ? [n.at(Number(m[1]))] : [];
        const k = m[2] ?? m[3];
        return isNode(n) && !Array.isArray(n) && k in n ? [(n as any)[k]] : [];
      });
    } else fail("unexpected character");
  }
  return { matches: nodes.length, text: formatJson(JSON.stringify(nodes), "pretty") };
}

/** Stand-in for the core's `json_filter::Shape`: keys in first-seen order, array items merged. */
function mockShape(values: unknown, into: JsonShape = {}): JsonShape {
  if (Array.isArray(values)) {
    into.items ??= {};
    for (const v of values) mockShape(v, into.items);
  } else if (values !== null && typeof values === "object") {
    into.keys ??= [];
    for (const [k, v] of Object.entries(values)) {
      let entry = into.keys.find(([name]) => name === k);
      if (!entry) into.keys.push((entry = [k, {}]));
      mockShape(v, entry[1]);
    }
  }
  return into;
}

/**
 * Stand-in for the core's lossless `format_body` (JSON only): JSON.parse only
 * checks validity, and the output is the input's own tokens re-indented, so
 * numbers stay as written, like the real formatter.
 */
function formatJson(text: string, mode: "pretty" | "minify"): string {
  JSON.parse(text); // throws for invalid JSON
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? [];
  const nl = (depth: number) => (mode === "pretty" ? "\n" + "  ".repeat(depth) : "");
  let out = "";
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if ((t === "{" || t === "[") && (tokens[i + 1] === "}" || tokens[i + 1] === "]")) {
      out += t + tokens[++i];
    } else if (t === "{" || t === "[") out += t + nl(++depth);
    else if (t === "}" || t === "]") out += nl(--depth) + t;
    else if (t === ",") out += t + nl(depth);
    else if (t === ":") out += mode === "pretty" ? ": " : ":";
    else out += t;
  }
  return out;
}

/**
 * Stand-in for the core's XML `format_body`, good enough for simple documents:
 * one element per line, `<a>text</a>` kept on its line. Throws for XML the
 * browser can't parse.
 */
function formatXml(text: string, mode: "pretty" | "minify"): string {
  if (new DOMParser().parseFromString(text, "application/xml").querySelector("parsererror")) throw "Invalid XML";
  const tokens = (text.match(/<[^>]+>|[^<]+/g) ?? []).filter((t) => t.trim());
  const lines: string[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.startsWith("</")) depth--;
    if (/^<[^/?!][^>]*[^/]>$/.test(t) && !tokens[i + 1]?.startsWith("<") && tokens[i + 2]?.startsWith("</")) {
      lines.push("  ".repeat(depth) + t + tokens[i + 1] + tokens[i + 2]);
      i += 2;
      continue;
    }
    lines.push("  ".repeat(depth) + t);
    if (/^<[^/?!].*[^/]>$/.test(t)) depth++;
  }
  return mode === "pretty" ? lines.join("\n") : lines.map((l) => l.trim()).join("");
}

/**
 * Text response bodies by response id, with their kind, like the shell's stored
 * bodies. `pretty`, when set, is the body's Pretty text, worked out ahead, and
 * `encoded` its raw and Pretty texts as UTF-8 (the perf bodies, so fetching
 * them doesn't encode 50 MB on the page's main thread during a measured step).
 */
const textBodies = new Map<string, { body: string; kind: ResponseKind; pretty?: string; encoded?: { raw: Uint8Array; pretty: Uint8Array } }>();
let responseCount = 0;

/** Stand-in for the shell's Pretty text: formatted JSON or XML; rejects like the shell otherwise (not JSON or XML, or doesn't parse). */
function prettyText({ body, kind }: { body: string; kind: ResponseKind }): string {
  try {
    if (kind === "xml") return formatXml(body, "pretty");
    if (kind === "json") return formatJson(body, "pretty");
  } catch {
    // reported as below, as the shell does
  }
  throw "Response body isn't JSON or XML";
}

/**
 * Stand-in for the core's `compare_text`: JSON laid out like Pretty with each object's
 * keys sorted (numbers kept as written, `JSON.rawJSON`), XML as Pretty, else the body as is.
 */
function compareText({ body, kind }: { body: string; kind: ResponseKind }): string {
  const J = JSON as any;
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v !== null && typeof v === "object" && !J.isRawJSON(v)
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]))
        : v;
  try {
    if (kind === "xml") return formatXml(body, "pretty");
    if (kind !== "json") return body;
    return J.stringify(sorted(J.parse(body, (_k: string, v: unknown, ctx: { source?: string }) => (typeof v === "number" ? J.rawJSON(ctx.source) : v))), null, 2);
  } catch {
    return body;
  }
}

/** Binary response bodies by response id, as bytes, like the shell's stored bodies. */
const binaryBodies = new Map<string, Uint8Array>();
/** Stores a binary response's body (`bytes`) and returns its reply, which carries no body. */
function storeBinary<T extends { id: string }>(response: T, bytes: Uint8Array): T {
  binaryBodies.set(response.id, bytes);
  return response;
}

/**
 * The perf test's large bodies (e2e/perf), built by `__mock.preparePerf()`
 * before a test starts measuring, so none of the mock's own work on them runs
 * during a measured step. Once built, JSON sends answer with the 50 MB body and
 * the image request with the 25 MB image.
 */
let perf: { json: string; pretty: string; encoded: { raw: Uint8Array; pretty: Uint8Array }; image: Uint8Array } | null = null;
/** The term that matches only in the 50 MB body's last item. */
const PERF_LAST = "needle-near-the-end";
/** A 25 MB image. */
const PERF_IMAGE = { width: 2048, height: 4266, contentType: "image/bmp" };

function preparePerf(jsonBytes = 50 * 1000 * 1000): void {
  const { json, pretty } = largeJson(jsonBytes, PERF_LAST);
  const encoder = new TextEncoder();
  const encoded = { raw: encoder.encode(json), pretty: encoder.encode(pretty) };
  perf = { json, pretty, encoded, image: bmpImage(PERF_IMAGE.width, PERF_IMAGE.height) };
}

/** The send reply for a perf body: the image for the image request, else the 50 MB JSON. */
function perfResponse(url: string, method: string) {
  if (!perf) throw new Error("preparePerf() first");
  const common = {
    status: 200, statusText: "OK", httpVersion: "HTTP/1.1", url: "http://127.0.0.1:8765/pets?limit=20", timeMs: 900.4, ttfbMs: 31.2, headersSize: 120, contentEncoding: null,
    truncated: false, request: { method, url, headers: [], bodyPreview: null, bodySize: 0 }, warnings: [], timings: jsonTimings, cookies: [],
  };
  if (url.includes("png")) {
    const size = perf.image.length;
    return storeBinary({
      ...common, id: `r2-${++responseCount}`, headers: [["content-type", PERF_IMAGE.contentType], ["content-length", String(size)]],
      bodySize: size, transferredSize: size, contentType: PERF_IMAGE.contentType, bodyKind: "image" as const,
    }, perf.image);
  }
  const id = `r1-${++responseCount}`;
  textBodies.set(id, { body: perf.json, kind: "json", pretty: perf.pretty, encoded: perf.encoded });
  return {
    ...common, id, headers: [["content-type", "application/json"], ["content-length", String(perf.json.length)]],
    bodySize: perf.json.length, transferredSize: perf.json.length, contentType: "application/json", bodyKind: "json" as const,
  };
}

/** Still-compressed bytes that happen to read as JSON, which only the body kind says aren't text. */
const AS_RECEIVED_BYTES = new TextEncoder().encode('{"still":"compressed"}');

/** The send reply for `?response=asReceived`: a JSON content type, but binary. */
function asReceivedResponse(method: string) {
  const size = AS_RECEIVED_BYTES.length;
  const url = "http://127.0.0.1:8765/pets?limit=20";
  return storeBinary({
    id: `r4-${++responseCount}`, status: 200, statusText: "OK", httpVersion: "HTTP/1.1", url,
    headers: [["content-type", "application/json"], ["content-encoding", "compress"], ["content-length", String(size)]],
    timeMs: 38.4, ttfbMs: 31.2, bodySize: size, transferredSize: size, headersSize: 90, contentType: "application/json", bodyKind: "binary" as const,
    contentEncoding: "compress", truncated: false, request: { method, url, headers: [], bodyPreview: null, bodySize: 0 },
    warnings: ["Content-Encoding compress isn't supported; showing the bytes as received"], timings: jsonTimings, cookies: [],
  }, AS_RECEIVED_BYTES);
}

/** Stand-in for the core's `hexdump`: the first 64 KB of a stored body. */
function hexdump(body: Uint8Array): string {
  const limit = 64 * 1024;
  const bytes = body.subarray(0, limit);
  const lines: string[] = [];
  for (let off = 0; off < bytes.length; off += 16) {
    const chunk = [...bytes.subarray(off, off + 16)];
    const hex = chunk.map((b) => b.toString(16).padStart(2, "0")).join(" ");
    const ascii = chunk.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
    lines.push(`${off.toString(16).padStart(8, "0")}  ${hex.padEnd(47)}  ${ascii}`);
  }
  if (body.length > limit) lines.push("… (truncated preview)");
  return lines.join("\n");
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Like the shell's `send_request` (and each request of a run): the canned response for `args`. */
async function mockSend(args: any) {
  // Like the core: blocked before anything is sent, and never sent on its own.
  const unsent = unsentRequests(args.request, args.filePath, args.requestNames ?? []);
  if (unsent.length) throw { kind: "unsentRequest", ...unsentError(unsent) };
  sent.push(clone(args.request));
  sentPrompts.push(promptAnswers(args.requestKey));
  sentSkipScripts.push(!!args.skipScripts);
  sentCookies.push([...sessionJar.values()].map((c) => `${c.name}=${c.value}`).join("; "));
  // Like the shell: a script in a workspace that isn't trusted is refused, unsent.
  const runScripts = hasScripts(args.request) && !args.skipScripts;
  if (runScripts && !settings.trustedWorkspaces.includes(ROOT)) {
    throw { kind: "untrustedWorkspace", message: UNTRUSTED_MESSAGE, details: null };
  }
  // Like the core: Global variables a pre-request script sets stand even if it then throws.
  if (runScripts) setGlobals(args.request.preScript);
  // Like the shell: a pre-request script that throws stops the send.
  if (runScripts && args.request.preScript?.includes("throw ")) {
    throw { kind: "preRequestScript", ...sendErrors.preRequestScript };
  }
  // Like the core: a pre-request script file that can't be read stops the send.
  for (const path of runScripts ? fileReferences(args.request.preScript, "<") : []) {
    try {
      locateScriptFile(args.filePath, path);
    } catch (message) {
      throw { kind: "preRequestScript", message, details: { line: null } };
    }
  }
  // Like the core: a reference to an Auth configuration there isn't blocks the send, with its own reason.
  const authProblem = authProblemForSend(args.request, args.fileVariables ?? [], envSetFor(args.filePath) as EnvironmentSet, args.environment ?? null);
  if (authProblem) throw authProblem;
  // Like the core: a token that needs the user to sign in is waited for before anything goes out.
  const signedIn = await signInForSend(args.runId, args.request, args.fileVariables ?? [], envSetFor(args.filePath) as EnvironmentSet, args.environment ?? null, () => cancelledRuns.has(args.runId));
  if (!signedIn) {
    // Cancelled while waiting: nothing went out, so (unlike "cancelled") History records nothing.
    cancelledRuns.delete(args.runId);
    throw "cancelled before anything was sent";
  }
  if (slowDownload) {
    for (let i = 1; i <= 20; i++) {
      await delay(100);
      // Like the shell: a cancelled send fails (the app shows it as Cancelled).
      if (cancelledRuns.delete(args.runId)) throw "cancelled";
      await emit("send-progress", { runId: args.runId, received: i * 6_000 });
    }
  } else {
    await delay(450);
  }
  const r = args.request;
  // Like the core: the send acquires a token for each Auth configuration it refers to, before
  // anything goes to the API. With `?sendError=auth` the identity provider refuses, and that is the send's error.
  acquireForSend(r, args.fileVariables ?? [], envSetFor(args.filePath) as EnvironmentSet, args.environment ?? null, sendError?.kind === "auth" ? sendError : null);
  noteTokenServers(args);
  // An environment defines the missing variable, so picking one fixes it.
  if (sendError && !(sendError.kind === "unresolvedVariable" && args.environment)) throw asSent ? sendErrorQuoting(sentRequest(args).url) : clone(sendError);
  if (runScripts) setGlobals(r.responseHandler);
  const named = r.directives.find((d: { name: string }) => d.name === "name")?.value.trim();
  // Like the core: a named request's exchange becomes its latest (its response side once known).
  const sentHeaders: [string, string][] = r.headers.items.filter((h: { enabled: boolean }) => h.enabled).map((h: { name: string; value: string }) => [h.name, h.value]);
  const record = (status: number, headers: [string, string][], body: string | null) => {
    if (!named) return;
    const request = messageShape(sentHeaders, r.body.enabled ? r.body.text : null);
    exchanges.set(`${args.filePath}\0${named}`, { received: new Date().toISOString(), status, response: messageShape(headers, body), request });
  };
  record(200, [], null);
  // Like the shell: the response as shown, and its body, are the exchange's too.
  const done = <T extends MockExchange["response"]>(response: T) => recordExchange(args.filePath, named, response);
  if (perf) return done(perfResponse(r.url, r.method));
  if (responseKind === "asReceived") return done(asReceivedResponse(r.method));
  if (r.url.includes("png") && bigBinary) {
    return done(storeBinary({
      id: `r3-${++responseCount}`, status: 200, statusText: "OK", httpVersion: "HTTP/1.1", url: "http://127.0.0.1:8765/png/1",
      headers: [["content-type", "application/octet-stream"], ["content-length", String(BIG_BINARY_BYTES)]], timeMs: 52.3, ttfbMs: 10.1,
      bodySize: BIG_BINARY_BYTES, transferredSize: BIG_BINARY_BYTES, headersSize: 60, contentType: "application/octet-stream", bodyKind: "binary", contentEncoding: null,
      truncated: false, request: { method: "GET", url: "http://127.0.0.1:8765/png/1", headers: [], bodyPreview: null, bodySize: 0 }, warnings: [], timings: imageTimings, cookies: [],
    }, new Uint8Array(BIG_BINARY_BYTES))); // 2 MB of zero bytes
  }
  if (r.url.includes("png")) {
    return done(storeBinary({
      id: `r2-${++responseCount}`, status: 200, statusText: "OK", httpVersion: "HTTP/1.1", url: "http://127.0.0.1:8765/png/1",
      headers: [["content-type", "image/png"], ["content-length", "2749"]], timeMs: 12.3, ttfbMs: 10.1, bodySize: 2749, transferredSize: 2749, headersSize: 60,
      contentType: "image/png", bodyKind: "image", contentEncoding: null,
      truncated: false, request: { method: "GET", url: "http://127.0.0.1:8765/png/1", headers: [], bodyPreview: null, bodySize: 0 }, warnings: [], timings: imageTimings, cookies: [],
    }, PNG_BYTES));
  }
  const body =
    responseKind === "bigint"
      ? `{"items":[{"id":9007199254740993,"price":10.50,"name":"Rex"}],"method":"${r.method}"}`
      : responseKind === "invalidJson"
        ? `{"id": 9007199254740993, oops}`
        : responseKind === "store"
          ? `{"items":[{"id":1234567890123456789,"status":"sold","price":10.50},{"id":2,"status":"${sent.length > 1 ? "sold" : "available"}","price":1e3},{"id":9007199254740993,"status":"sold"}]}`
          : responseKind === "html"
            ? "<!doctype html><html><body><h1>Pets</h1></body></html>"
            : responseKind === "longHtml"
              ? `<!doctype html>\n<html><body>\n${Array.from({ length: 200 }, (_, i) => `<div class="row" data-index="${i}"><span class="label">Pet number ${i}</span> <a href="/pets/${i}" title="Open pet ${i}">open</a> <em class="tag">${"good dog ".repeat(20)}</em></div>`).join("\n")}\n</body></html>`
            : responseKind === "text"
              ? "pets: 2\nRex, Tom\n"
            : responseKind === "truncated"
              ? `{"items":[{"id":1,"name":"Rex"},{"id":2,"na`
              : responseKind === "nested"
                ? `{"a":{"odd key":[{"b":1}]}}`
              : responseKind === "petsReordered"
                ? `{ "method": "${r.method}",\n  "items": [{"tags": ["good", "dog"], "name": "Rex", "id": 1, "active": true},\n    {"owner": null, "active": false, "tags": [], "name": "Tom", "id": 2}] }`
              : responseKind === "bigJson"
                ? JSON.stringify({ items: Array.from({ length: 24_000 }, (_, i) => ({ id: i, name: `Pet ${i}`, tags: ["good", "dog"], active: i % 2 === 0 })), method: r.method })
              : responseKind === "petsChanged"
                ? JSON.stringify({ items: [{ id: 1, name: "Max", tags: ["good", "dog"], active: true }, { id: 2, name: "Tom", tags: [], active: false, owner: null }], method: r.method })
                : JSON.stringify({ items: [{ id: 1, name: "Rex", tags: ["good", "dog"], active: true }, { id: 2, name: "Tom", tags: [], active: false, owner: null }], method: r.method });
  const gzip = responseKind === "gzip";
  const transferredSize = gzip ? 112 : body.length;
  const status = statusParam ?? (r.method === "POST" ? 201 : 200);
  const id = `r1-${++responseCount}`; // a fresh id per response, like the shell's
  const { contentType, bodyKind } = TEXT_RESPONSE_TYPES[responseKind ?? ""] ?? TEXT_RESPONSE_TYPES.json;
  textBodies.set(id, { body, kind: bodyKind });
  const cookies = responseKind === "cookies" ? mockCookies : [];
  keepCookies(cookies);
  const setCookies = cookies.filter((c) => c.url === FINAL_URL).map((c): [string, string] => ["set-cookie", c.raw]);
  const headers: [string, string][] = [["content-type", contentType], ...(gzip ? [["content-encoding", "gzip"] as [string, string]] : []), ["content-length", String(transferredSize)], ["x-powered-by", "echo"], ["date", "Wed, 04 Nov 2026 07:00:00 GMT"], ...(responseKind === "petsChanged" ? [["x-api-version", "2"] as [string, string]] : []), ...extraHeaders, ...setCookies];
  record(status, headers, body);
  return done({
    id, status, statusText: reasonPhrases[status] ?? "", httpVersion: "HTTP/1.1",
    url: "http://127.0.0.1:8765/pets?limit=20",
    headers,
    timeMs: 38.4, ttfbMs: 31.2, bodySize: body.length, transferredSize, headersSize: 120, contentType, bodyKind, contentEncoding: gzip ? "gzip" : null,
    truncated: responseKind === "truncated",
    request: asSent ? sentRequest(args) : {
      method: r.method, url: "http://127.0.0.1:8765/pets?limit=20",
      headers: [["Authorization", "Bearer dev-token-123"], ["Accept", "application/json"], ["User-Agent", "HttpDesk/0.1.0"], ["Accept-Encoding", "gzip, deflate, br, zstd"]], bodyPreview: null, bodySize: 0,
    },
    warnings: [...(hasScripts(r) && !runScripts ? [scriptsSkipped(r)] : []), ...redirectNotes(r)],
    timings: jsonTimings,
    cookies,
    tests: runScripts ? handlerTests(r.responseHandler ?? "", args.filePath, status) : [],
    logs: runScripts ? mockLogs(r.responseHandler ?? "") : [],
  });
}

mockWindows("main");
mockIPC(
  async (cmd, args: any) => {
    switch (cmd) {
      case "plugin:clipboard-manager|read_text":
        return clipboardText;
      case "plugin:clipboard-manager|write_text":
        if (clipboardFails) throw "The clipboard can't be written";
        clipboardText = args.text;
        clipboardWrites.push(args.text);
        return null;
      case "plugin:opener|open_url":
        if (!openableUrls.some((re) => re.test(args.url))) throw `Not allowed to open url ${args.url}`;
        openedUrls.push(args.url);
        return null;
      case "plugin:opener|reveal_item_in_dir":
        revealedPaths.push(...args.paths);
        return null;
      case "app_info": {
        const os = currentOS();
        return { version: "0.9.8", os: os === "mac" ? "macos" : os, arch: os === "mac" ? "aarch64" : "x86_64", standalone: false };
      }
      case "plugin:window|set_title":
        windowTitle = args.value;
        return null;
      case "plugin:window|close":
        // Like the shell: a close request the app answers in its close-requested
        // handler, which destroys the window unless it was turned down.
        windowCloseRequests++;
        await emit("tauri://close-requested");
        return null;
      case "plugin:window|destroy":
        windowClosed = true;
        return null;
      case "plugin:webview|set_webview_zoom":
        webviewZoom = args.value;
        if (zoomsPage) document.documentElement.style.zoom = String(args.value);
        return null;
      case "get_settings":
        if (settingsDelay) await delay(settingsDelay);
        await settingsReleased;
        settingsServed = true;
        return clone(settings);
      case "save_settings":
        // Like the shell: trust is only changed by its own commands.
        settings = { ...args.settings, trustedWorkspaces: settings.trustedWorkspaces };
        sessionStorage.setItem(SAVED_SETTINGS, JSON.stringify(settings));
        return null;
      case "trust_workspace":
        if (!settings.trustedWorkspaces.includes(ROOT)) settings.trustedWorkspaces = [...settings.trustedWorkspaces, ROOT];
        sessionStorage.setItem(SAVED_SETTINGS, JSON.stringify(settings));
        return clone(settings.trustedWorkspaces);
      case "revoke_workspace_trust":
        settings.trustedWorkspaces = settings.trustedWorkspaces.filter((p: string) => p !== args.path);
        sessionStorage.setItem(SAVED_SETTINGS, JSON.stringify(settings));
        return clone(settings.trustedWorkspaces);
      case "path_exists":
        return !goneFolders.includes(args.path);
      case "agent_instructions_plan":
        agentInstructionsPlanned++;
        if (agentInstructionsPlanHeld) await agentInstructionsPlanHeld;
        return clone({ ...(agentInstructionsPlan ?? defaultAgentInstructionsPlan()), instructions: AGENT_INSTRUCTIONS_TEXT });
      case "add_agent_instructions":
        if (agentInstructionsFail) throw agentInstructionsFail;
        agentInstructionsAdded.push(clone(args.plan));
        agentInstructionsPlan = { files: [] };
        return null;
      case "terminal_start":
      case "terminal_start_agent": {
        if (terminalFails) throw "Could not start /bin/zsh: No such file or directory (os error 2)";
        const terminal: FakeTerminal = { id: otherWindowTerminals + ++terminalsStarted, cwd: args.cwd, cols: args.cols, rows: args.rows, bytes: [], written: "", acked: 0, program: null, output: args.onOutput };
        fakeTerminals.push(terminal);
        // Ask agent (ADR-0018): the shell types the Agent command with the prompt, quoted for zsh. Here it is only shown.
        const typed = cmd === "terminal_start_agent" ? agentLine(args.command, args.prompt) : "";
        if (cmd === "terminal_start_agent") agentStarts.push({ cwd: args.cwd, command: args.command, prompt: args.prompt });
        queueMicrotask(() => terminalOutput(terminal.id, new TextEncoder().encode(`$ ${typed}`)));
        return { id: terminal.id, shell: "zsh" };
      }
      case "terminal_foreground": {
        const terminal = fakeTerminal(args.id);
        if (!terminal) throw "The Terminal is no longer running";
        terminalForegroundAsked.push(terminal.id);
        // Windows can't tell.
        return currentOS() === "windows" ? null : terminal.program;
      }
      case "terminal_write": {
        const terminal = fakeTerminal(args.id);
        if (!terminal) throw "The Terminal is no longer running";
        // Bytes, as typed. What is text among them is echoed; a mouse report isn't text.
        const text = new TextDecoder().decode(Uint8Array.from(args.data));
        terminal.bytes.push(...args.data);
        terminal.written += text;
        terminalOutput(terminal.id, new TextEncoder().encode(text.replaceAll("\r", "\r\n$ ")));
        return null;
      }
      case "terminal_ack": {
        const terminal = fakeTerminal(args.id);
        if (terminal) terminal.acked += args.bytes;
        return null;
      }
      case "terminal_resize": {
        const terminal = fakeTerminal(args.id);
        if (!terminal) throw "The Terminal is no longer running";
        Object.assign(terminal, { cols: args.cols, rows: args.rows });
        return null;
      }
      case "open_terminal_link":
        // Like the shell (src-tauri/src/opening.rs): a web address and nothing else.
        if (!/^https?:\/\/[\p{L}\p{N}[]\S*$/iu.test(args.url)) throw "Only http and https links can be opened";
        if (browserFails) throw "No application knows how to open the URL";
        openedUrls.push(args.url);
        return null;
      case "terminal_close":
        fakeTerminals = fakeTerminals.filter((t) => t.id !== args.id);
        return null;
      case "open_workspace":
        // Like the shell, the last workspace's Terminals end.
        fakeTerminals = [];
        // Like the shell, the opened folder goes to the top of the recent workspaces
        // (the mock always opens the demo workspace, though).
        settings.recentWorkspaces = [args.path, ...settings.recentWorkspaces.filter((p: string) => p !== args.path)];
        sessionPrompts = new Map();
        promptServers = new Map();
        tokenServers = new Map();
        sessionJar = new Map();
        sessionGlobals = new Map();
        clearAcquiredTokens();
        forgetExchanges();
        openRoot = otherRoots.includes(args.path) ? args.path : ROOT;
        return { root: openRoot, tree: openTree(), gitignoreUpdated: false };
      case "load_layout":
        return clone(layouts[args.root] ?? null);
      case "save_layout":
        layouts[args.root] = clone(args.layout);
        sessionStorage.setItem(SAVED_LAYOUTS, JSON.stringify(layouts));
        return null;
      case "terminal_command_accepted":
        terminalCommandsAccepted.push(args.id);
        return null;
      case "terminal_access_problem":
        // Like the shell: off, there's no socket to have failed.
        return settings.terminalAccess === false ? null : terminalAccessProblem;
      case "terminal_command_reply":
        terminalCommandsWaiting.get(args.id)?.(clone(args.reply));
        terminalCommandsWaiting.delete(args.id);
        return null;
      case "set_menu":
        menuBar = clone(args.layout);
        return null;
      case "set_menu_state":
        menuStateChanges.push(clone(args.changes));
        for (const change of args.changes as MenuChange[]) {
          for (const item of menuItems().filter((i) => i.id === change.id)) {
            if (change.enabled !== undefined) item.enabled = change.enabled;
            if (change.checked !== undefined && item.checked !== null) item.checked = change.checked;
            if (change.label !== undefined) item.label = change.label;
          }
        }
        return null;
      case "get_tree":
        return openTree();
      case "load_environments":
        if (args?.dir && !findNode(tree, `${ROOT}/${args.dir}`)) throw `${args.dir} is not a folder of the workspace`;
        return clone(loadFor([args?.dir ?? ""], () => ""));
      case "load_folder_environments":
        return clone(folderEnvironments());
      case "save_environments": {
        if (envSaveFails) throw "Could not write http-client.env.json: Permission denied (os error 13)";
        // Sources are what loading reports; saving ignores them.
        const set = clone(args.set) as MockSet & { sharedSource?: unknown; authNotices?: unknown; environments: { source?: unknown }[] };
        delete set.sharedSource;
        delete set.authNotices;
        for (const e of set.environments) delete e.source;
        // Like the core, an environment's Auth configurations are the set's: one it doesn't carry is gone.
        for (const e of set.environments as Environment[]) if (!e.authConfigurations?.length) delete e.authConfigurations;
        if (args.dir) {
          if (!findNode(tree, `${ROOT}/${args.dir}`)) throw `${args.dir} is not a folder of the workspace`;
          folderPairs[args.dir] = set;
          return { gitignoreUpdated: false };
        }
        envSet = set;
        envFiles = splitEnvFiles(envSet, envFiles);
        return { gitignoreUpdated: false };
      }
      case "read_http_file":
        await readsReleased;
        // Like the shell, a file that isn't there fails to read.
        if (fileAt(args.path) === undefined) throw `Could not read ${args.path}: No such file or directory (os error 2)`;
        return clone(fileAt(args.path));
      case "save_http_file": {
        if (httpSaveFails.includes(args.path)) throw `Could not write ${args.path}: Permission denied (os error 13)`;
        // Like the shell: the file is written as text, then read back.
        const text = invokeCore<string>("file_text", { file: args.file });
        savedPaths.push(args.path);
        files[args.path] = invokeCore<HttpFile>("parse_file", { text });
        return clone(files[args.path]);
      }
      case "create_file": {
        // As the shell writes it and reads it back: the real core reads the content.
        files[args.path] = invokeCore<HttpFile>("parse_file", { text: args.content });
        addNode(args.path, "file");
        return null;
      }
      case "create_dir":
        addNode(args.path, "dir");
        return null;
      case "rename_path":
        moveNode(args.from, args.to);
        return null;
      case "delete_path":
        if (trashUnavailable) return { kind: "trashUnavailable" };
        return { kind: "trashed", item: trashNode(args.path) };
      case "restore_from_trash":
        return restoreNode(args.item, args.path);
      case "delete_permanently":
        removeNode(args.path);
        return null;
      case "preview_request":
        previewRequests++;
        return previewRequest(args as unknown as PreviewArgs);
      case "request_source":
      case "request_portability":
      case "portability_text":
      case "parse_request":
      case "parse_file_text":
      case "file_text":
      case "request_problems":
        return invokeCore(cmd, args);
      case "body_file_exists":
        return bodyFileExists(args.file, String(args.path));
      case "workspace_problems": {
        const open = (args.open ?? []) as OpenText[];
        const paths: string[] = [];
        const walk = (n: Node) => (n.kind === "file" ? /\.(http|rest)$/i.test(n.path) && paths.push(n.path) : n.children?.forEach(walk));
        walk(openTree());
        const all: FileProblems[] = [];
        for (const path of paths) {
          const doc = open.find((d) => d.path === path);
          const file = fileAt(path);
          if (!doc && file === undefined) continue;
          const found = await fileProblemsOf(path, doc ? openTextOf(doc) : invokeCore<string>("file_text", { file }));
          if (found.problems.length || found.portability.length || found.file) all.push(found);
        }
        return all;
      }
      case "file_problems": {
        const has = args as { path: string; text?: string; file?: HttpFile };
        const file = fileAt(has.path);
        if (has.text === undefined && !has.file && file === undefined) return null;
        return await fileProblemsOf(has.path, has.text ?? invokeCore<string>("file_text", { file: has.file ?? file }));
      }
      case "search_requests": {
        // Same matching as the backend: every term in name, method, URL or file name.
        const terms = String(args.query).toLowerCase().split(/\s+/).filter(Boolean);
        return Object.entries(files).flatMap(([path, f]: [string, any]) =>
          f.requests.flatMap((r: any, index: number) => {
            const name = r.name.trim() || `${r.method} ${r.url}`;
            const hay = `${name} ${r.method} ${r.url} ${path.split("/").pop()}`.toLowerCase();
            return terms.every((t) => hay.includes(t)) ? [{ path, index, name, method: r.method, url: r.url }] : [];
          }),
        );
      }
      case "find_usages":
        return findUsages(String(args.name), args.open ?? []);
      case "prompt_answers":
        return promptAnswers(args.requestKey);
      case "answer_prompts":
        sessionPrompts.set(args.requestKey, { ...sessionPrompts.get(args.requestKey), ...args.answers });
        return null;
      case "forget_prompt_answers":
        sessionPrompts.delete(args.requestKey);
        promptServers.delete(args.requestKey);
        return null;
      case "exchange_shape":
        return clone(exchanges.get(`${args.filePath}\0${args.name}`) ?? null);
      case "session_cookies":
        return [...sessionJar.values()].sort((a, b) => jarKey(a).localeCompare(jarKey(b)));
      case "delete_cookie":
        return sessionJar.delete(jarKey(args as StoredCookie));
      case "clear_cookies":
        sessionJar.clear();
        return null;
      // The Auth editor's commands (src-tauri/src/auth.rs). With `?sendError=auth` the identity provider refuses;
      // with `?tokenRequest=<ms>` it takes that long over what needs no sign-in (as a refresh would), unless cancelled.
      case "acquire_auth_token":
        for (let waited = 0; waited < tokenRequestMs && !cancelledRuns.has(args.runId); waited += 25) await delay(25);
        // Like the shell: cancelling aborts the action wherever it is, a token request under way included.
        if (cancelledRuns.has(args.runId) || !(await signInForAction(args.runId, envSetFor(args.filePath) as EnvironmentSet, args.environment ?? null, args.name, args.force, () => cancelledRuns.has(args.runId))))
        {
          cancelledRuns.delete(args.runId);
          throw { kind: "other", message: "Token request cancelled", details: null };
        }
        return acquireToken(envSetFor(args.filePath) as EnvironmentSet, args.environment ?? null, args.name, args.force, sendError?.kind === "auth" ? sendError : null);
      case "test_auth_configuration": {
        const tested = args.set as EnvironmentSet;
        for (let waited = 0; waited < tokenRequestMs && !cancelledRuns.has(args.runId); waited += 25) await delay(25);
        if (cancelledRuns.has(args.runId) || !(await signInForTest(args.runId, tested, args.environment, args.name, () => cancelledRuns.has(args.runId)))) {
          cancelledRuns.delete(args.runId);
          throw { kind: "other", message: "Token request cancelled", details: null };
        }
        return testConfiguration(tested, args.environment, args.name, sendError?.kind === "auth" ? sendError : null);
      }
      case "auth_token_status":
        // With `set`: the Environments window's edits, as the core's `token_status_in_set`.
        return tokenStatus((args.set ?? envSetFor(args.filePath)) as EnvironmentSet, args.environment ?? null, args.name);
      case "last_token_request":
        return clone(lastTokenRequest(args.environment ?? null, args.name));
      case "session_acquired_tokens":
        return heldTokens(envSet as EnvironmentSet, `${ROOT}/http-client.env.json`);
      case "discard_acquired_token":
        return discardToken(args.id);
      case "clear_acquired_tokens":
        clearAcquiredTokens();
        return null;
      case "session_globals":
        return [...sessionGlobals].sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => ({ name, value }));
      case "delete_global":
        return sessionGlobals.delete(args.name);
      case "clear_globals":
        sessionGlobals.clear();
        return null;
      case "clear_session":
        sessionPrompts = new Map();
        promptServers = new Map();
        tokenServers = new Map();
        sessionJar = new Map();
        sessionGlobals = new Map();
        clearAcquiredTokens();
        forgetExchanges();
        return null;
      case "named_exchanges":
        return [...exchangeResponses.values()].map((e) => e.entry).sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
      case "remove_named_exchange":
        return forgetExchanges(`${args.filePath}\0${args.name}`);
      case "clear_named_exchanges":
        forgetExchanges();
        return null;
      case "open_exchange": {
        // Like the shell: the response under a new id, with the exchange's own body.
        const exchange = exchangeResponses.get(`${args.filePath}\0${args.name}`);
        if (!exchange) throw `\`${args.name}\` has no exchange in this Session`;
        const id = `x-${++responseCount}`;
        if (exchange.text) textBodies.set(id, exchange.text);
        if (exchange.bytes) binaryBodies.set(id, exchange.bytes);
        return { ...exchange.response, id };
      }
      case "request_variable":
        return readRequestVariable(args.filePath, args.reference);
      case "cancel_request":
        cancelledRuns.add(args.runId);
        return null;
      case "check_script_file":
        locateScriptFile(args.filePath, args.path);
        return null;
      case "open_script_file":
        openedPaths.push(locateScriptFile(args.filePath, args.path));
        return null;
      case "open_in_default_app":
        if (runsAsProgram(args.path)) throw `${nameOf(args.path)} would run as a program, so HttpDesk doesn't open it`;
        openedInDefaultApp.push(args.path);
        return null;
      case "new_server":
        newServerAsked++;
        await newServerReleased;
        return newServer(args);
      case "allow_server": {
        // Like the core: the user allowed the server before a Terminal run, so the values the request takes along may go there.
        if (serverOf(args)?.origin !== args.origin) return null;
        if (Object.keys(promptAnswers(args.requestKey)).length) promptServers.set(args.requestKey, new Set([...(promptServers.get(args.requestKey) ?? []), args.origin]));
        noteTokenServers(args);
        return null;
      }
      case "send_request": {
        // Like the core: a Terminal send stops before a server its answers haven't gone to; any send notes where they went.
        const stopped = args.origin ? newServer(args, args.allowedServer) : null;
        if (stopped) throw newServerError(stopped);
        notePromptServer(args);
        // Only a tab's sends are recorded: a Run's go through `mockSend` alone.
        return sendFromTab(args);
      }
      case "masked_send_error": {
        const error = maskedErrors.get(args.runId) ?? null;
        maskedErrors.delete(args.runId);
        return error;
      }
      case "masked_sent_request": {
        const request = maskedSent.get(args.runId) ?? null;
        maskedSent.delete(args.runId);
        return request;
      }
      case "list_history":
        return listHistory(args.query);
      case "open_history_entry":
        return openHistoryEntry(args.id);
      case "clear_all_history":
        historyEntries.length = 0;
        sessionStorage.setItem(SAVED_HISTORY, JSON.stringify(historyEntries));
        return null;
      case "delete_history_entry": {
        const i = historyEntries.findIndex((e) => e.id === args.id && e.workspace === ROOT);
        if (i >= 0) historyEntries.splice(i, 1);
        saveHistory();
        return null;
      }
      case "clear_workspace_history":
        historyEntries.splice(0, historyEntries.length, ...historyEntries.filter((e) => e.workspace !== ROOT));
        saveHistory();
        return null;
      case "history_location":
        return MOCK_HISTORY_LOCATION;
      case "run_requests": {
        // Like the shell: each request through the send flow, reported as `run-progress`.
        const { runId, selection, options } = args;
        // What it returns: each request as an export shows it (`run::RequestReport`).
        const requests: RunRequestReport[] = selection.requests.map((r: { request: Request; filePath: string | null }) => ({
          file: r.filePath?.startsWith(`${ROOT}/`) ? r.filePath.slice(ROOT.length + 1) : r.filePath,
          name: displayName(r.request),
          method: r.request.method.toUpperCase(),
          url: null,
          status: null,
          timeMs: null,
          outcome: "notRun",
          failure: null,
          tests: [],
        }));
        runOptions.push(clone(options ?? {}));
        for (let index = 0; index < selection.requests.length; index++) {
          // Like the core: the delay between requests, which Stop cuts short.
          for (let waited = 0; index > 0 && waited < (options?.delayMs ?? 0) && !cancelledRuns.has(runId); waited += 10) await delay(10);
          if (cancelledRuns.delete(runId)) return { cancelled: true, requests };
          await emit("run-progress", { runId, index, state: "sending" });
          let failed: boolean;
          try {
            const request = { ...selection.requests[index], environment: selection.environment, skipScripts: options?.skipScripts, runId };
            // Like the core: a Terminal run's sends are the Terminal's (`origin`), stopped before a new server,
            // checked on the URL as sent, after the pre-request script (whose Global variables may change it).
            if (hasScripts(request.request) && !request.skipScripts && settings.trustedWorkspaces.includes(ROOT)) setGlobals(request.request.preScript);
            const stopped = args.origin ? newServer(request) : null;
            if (stopped) throw newServerError(stopped);
            notePromptServer(request);
            // Like the shell: a Terminal run's sends are recorded in History, marked with its Terminal.
            // Like the shell: what a send keeps masked goes with its progress (the request as sent, and why it failed).
            let sentRequest: SentRequest | null = null;
            const response = (await (args.origin ? sendFromTab({ ...request, origin: args.origin }) : mockSend(request)).finally(() => {
              sentRequest = maskedSent.get(runId) ?? null;
              maskedSent.delete(runId);
              maskedErrors.delete(runId);
            })) as HttpResponse;
            // (`mockSend` alone, a user's Run's, keeps nothing.)
            sentRequest ??= masked(clone(response.request), maskedValues(request));
            const tests = response.tests ?? [];
            failed = tests.some((t) => !t.passed);
            const failing = tests.filter((t) => !t.passed).map((t) => `"${t.name}": ${t.message}`);
            Object.assign(requests[index], {
              url: response.request?.url ?? null,
              status: response.status,
              timeMs: response.timeMs,
              tests,
              outcome: failed ? "failed" : "passed",
              failure: failed ? { reason: "test", message: failing.join("\n") } : null,
            });
            await emit("run-progress", { runId, index, state: "sent", response, failed, sentRequest });
          } catch (e) {
            if (e === "cancelled") {
              requests[index].outcome = "cancelled";
              await emit("run-progress", { runId, index, state: "cancelled" });
              return { cancelled: true, requests };
            }
            const error = e as { kind?: string; message?: string };
            const reason = error.kind === "preRequestScript" ? "script" : ["dns", "refused", "reset", "tls", "timeoutIdle", "timeoutConnect", "other"].includes(error.kind ?? "") ? "network" : "blocked";
            Object.assign(requests[index], { outcome: "failed", failure: { reason, message: error.message ?? String(e) } });
            failed = true;
            const maskedError = maskDeep(toSendError(e), maskedValues({ ...selection.requests[index], environment: selection.environment })) as SendError;
            await emit("run-progress", { runId, index, state: "failed", error: e, maskedError });
          }
          if (failed && options?.stopOnFailure) break;
        }
        return { cancelled: cancelledRuns.delete(runId), requests };
      }
      case "export_run": {
        runExports.push({ format: args.format, path: args.path, requests: args.requests });
        return null;
      }
      case "format_body":
        if (args.kind === "xml") return formatXml(args.text, args.mode);
        try {
          return formatJson(args.text, args.mode);
        } catch (e) {
          throw `Invalid JSON: ${e instanceof Error ? e.message : e}`;
        }
      case "response_body": {
        // Like the shell: raw bytes (an ArrayBuffer), text as UTF-8.
        const { responseId: id, view } = args as { responseId: string; view: BodyFetchView };
        bodyRequests.push({ id, view });
        await bodyReleased;
        if (view === "pretty") {
          if (largeBody) await delay(400); // as a large body takes a while to format
          await prettyReleased;
        }
        if (evicted) throw RESPONSE_GONE;
        const bytes = binaryBodies.get(id);
        if (bytes !== undefined) {
          if (view !== "bytes") throw "Response body isn't text";
          return bytes.slice().buffer; // a copy, as over IPC
        }
        const stored = textBodies.get(id);
        if (stored === undefined) throw RESPONSE_GONE;
        if (stored.encoded) return stored.encoded[view === "pretty" ? "pretty" : "raw"].buffer;
        if (view === "compare") return new TextEncoder().encode(compareText(stored)).buffer;
        return new TextEncoder().encode(view === "pretty" ? (stored.pretty ?? prettyText(stored)) : stored.body).buffer;
      }
      case "release_response":
        releasedResponses.push(args.responseId);
        textBodies.delete(args.responseId);
        binaryBodies.delete(args.responseId);
        return null;
      case "copy_response_body": {
        // Like the shell: text as text, binary as base64, written through the clipboard plugin.
        const bytes = binaryBodies.get(args.responseId);
        const body = textBodies.get(args.responseId)?.body ?? (bytes && toBase64(bytes));
        if (body === undefined) throw RESPONSE_GONE;
        if (clipboardFails) throw "The clipboard can't be written";
        clipboardText = body;
        clipboardWrites.push(body);
        bodyCopies.push(args.responseId);
        return null;
      }
      case "hexdump": {
        const bytes = binaryBodies.get(args.responseId);
        if (bytes === undefined) throw RESPONSE_GONE;
        return hexdump(bytes);
      }
      case "filter_response": {
        const body = textBodies.get(args.responseId)?.body;
        if (body === undefined) throw RESPONSE_GONE;
        try {
          JSON.parse(body);
        } catch (e) {
          throw `The body isn't valid JSON: ${e instanceof Error ? e.message : e}`;
        }
        return mockFilter(body, args.expression);
      }
      case "response_shape": {
        shapeRequests.push(args.responseId);
        const body = textBodies.get(args.responseId)?.body;
        if (body === undefined) throw RESPONSE_GONE;
        return mockShape(JSON.parse(body));
      }
      case "plugin:dialog|open":
        return filePick;
      case "plugin:dialog|save":
        return `${ROOT}/${args.options?.defaultPath ?? "response"}`;
      case "save_response_body": {
        // Binary bodies are recorded as their base64.
        const bytes = binaryBodies.get(args.responseId);
        const body = textBodies.get(args.responseId)?.body ?? (bytes && toBase64(bytes));
        if (body === undefined) throw RESPONSE_GONE;
        savedBodies[args.path] = body;
        return null;
      }
      case "openapi_load":
        await delay(300);
        // A specification file that isn't there (the one an import recorded before it moved).
        if (args.source.trim() === `${ROOT}/old/openapi.yaml`) throw `Could not read ${args.source.trim()}: No such file or directory (os error 2)`;
        return {
          title: "Swagger Petstore", version: "1.0.0", openapiVersion: "3.0.3", description: null,
          servers: [
            { url: "https://petstore.example.com/v1", description: "Production" },
            { url: "http://localhost:8080/v1", description: "Local development" },
            // No description: the core names its environment after its host.
            { url: "https://eu.petstore.example.com/v1" },
          ],
          tags: ["pet", "store"],
          operations: clone(openapiOperations),
          warnings: ["Unresolved external $ref: https://example.com/common.yaml#/Error"],
        };
      case "openapi_import_source": {
        const held = openapiImports[confinedDir(args.dir)];
        if (!held) return null;
        return held.source.startsWith("/") ? held.source : `${ROOT}/${held.source}`;
      }
      case "resolve_paths":
        return (args.paths as string[]).map(resolvedPath);
      case "openapi_import_status": {
        const held = openapiImports[confinedDir(args.outputDir)];
        if (!held) return null;
        const ids = openapiOperations.map((o) => o.id);
        return {
          recorded: true,
          title: held.title,
          specVersion: "1.0.0",
          source: held.source,
          options: { grouping: "tag", baseUrlVariable: "baseUrl", singleFileName: null, paramDescriptions: true, authConfigurations: false },
          picked: ids.filter((id) => held.picked.includes(id)),
          new: ids.filter((id) => !held.picked.includes(id) && !held.unpicked.includes(id)),
          files: ["pet.http"],
          changed: held.edited.map((name) => ({ title: mockTitles[name] ?? name, file: "pet.http" })),
        };
      }
      case "openapi_generate": {
        const mode: string = args.mode ?? "generate";
        openapiCalls.push({ mode, dryRun: args.dryRun, overwrite: args.overwrite, ...(args.choices ? { choices: clone(args.choices) } : {}) });
        openapiOptions.push(clone(args.options ?? {}));
        // As the core warns for a generated authorization-code configuration (openapi/generate.rs).
        const warnings = args.options?.authConfigurations
          ? ['Auth configuration "petstore_auth" signs in through the redirect URL http://localhost:8765/callback: register it with the identity provider, or change it in the Environments modal']
          : [];
        const outputDir = confinedDir(args.outputDir);
        if (openapiWriteFails && !args.dryRun) throw `Could not write ${outputDir}/pet.http: Permission denied (os error 13)`;
        const held = openapiImports[outputDir];
        const ids = openapiOperations.map((o) => o.id);
        const selection: string[] = args.options?.operationIds?.length ? args.options.operationIds : ids;
        const unpicked = ids.filter((id) => !selection.includes(id));
        if (mode === "update" && held) {
          // Yours wins, as the core has it: picked operations with no request are added,
          // unedited requests no longer picked (or gone from the spec) are removed.
          const path = `${outputDir}/pet.http`;
          const added = selection.filter((id) => !held.picked.includes(id));
          const gone = held.picked.filter((id) => !selection.includes(id));
          const removals = gone.map((name) => ({ name, file: "pet.http", edited: held.edited.includes(name) }));
          const removeAnyway: string[] = args.choices?.removeAnyway ?? [];
          const removed = removals.filter((r) => !r.edited || removeAnyway.includes(r.name)).map((r) => r.name);
          const environments = held.newEnvironment ? [{ name: "sandbox", created: true, variables: ["baseUrl"], secrets: [], authConfigurations: [] }] : [];
          // As the core reports a write: a request one of whose conflicts took the
          // specification's side is updated, not kept as the user's.
          const takeSpec: string[] = args.choices?.takeSpec ?? [];
          const took = new Set(held.conflicts.filter((c) => takeSpec.includes(c.id)).map((c) => c.request));
          const edited = held.edited.filter((name) => selection.includes(name));
          const update = {
            updated: edited.filter((name) => took.has(name)),
            added: added.map((id) => ({ name: id, operation: id, file: "pet.http" })),
            removals,
            kept: edited.filter((name) => !took.has(name)),
            conflicts: held.conflicts.filter((c) => c.request !== null && selection.includes(c.request)),
            environments,
            serverUrls: held.serverUrls ?? [],
            newFiles: [],
            titles: mockTitles,
          };
          const changed = added.length + removed.length > 0;
          if (!args.dryRun) {
            const file = clone(fileAt(path)) as HttpFile;
            const nameOfRequest = (r: HttpFile["requests"][number]) => r.directives.find((d) => d.name === "name")?.value ?? "";
            file.requests = file.requests.filter((r) => !removed.includes(nameOfRequest(r)));
            const text = [invokeCore<string>("file_text", { file }).trimEnd() + "\n", ...added.map(generatedOperation)].join("\n");
            files[path] = invokeCore<HttpFile>("parse_file", { text });
            const keptEdited = removals.filter((r) => !removed.includes(r.name)).map((r) => r.name);
            openapiImports[outputDir] = { ...held, source: recordedSource(args.source), picked: [...selection, ...keptEdited], unpicked, newEnvironment: false, conflicts: [], serverUrls: [] };
          }
          return { files: changed ? [path] : [], conflicts: [], written: !args.dryRun, environments: environments.map((e) => e.name), newEnvironments: environments.filter((e) => e.created).map((e) => e.name), envDir: ROOT, gitignoreUpdated: false, warnings, update };
        }
        const planned = generatedFiles(selection, args.options?.grouping ?? "tag");
        const files_ = planned.map((f) => `${outputDir}/${f.name}`);
        // As the core reports: the files there already and, in an import's folder, its record.
        const conflicts = openapiConflicts ? files_.slice(0, 1) : [...files_.filter((p) => p in files), ...(held ? [`${outputDir}/openapi-import.json`] : [])];
        const written = !args.dryRun && (args.overwrite || !conflicts.length);
        // As the core generates for this petstore, which has no Secrets: with a fixed base URL,
        // the URL in each request and only a `default` environment, for the Auth configurations.
        const fixed = args.options?.baseUrlMode === "fixed";
        const base = fixed ? args.options.fixedBaseUrl.replace(/\/+$/, "") : `{{${args.options?.baseUrlVariable || "baseUrl"}}}`;
        if (written) {
          const head = ['# Generated by HttpDesk from "Swagger Petstore" 1.0.0'];
          for (const [i, file] of planned.entries()) {
            const blocks = file.ids.map((id) => generatedOperation(id).replace("{{baseUrl}}", base));
            writeDiskFile(files_[i], invokeCore("parse_file", { text: [...head, "", ...blocks].join("\n") }));
          }
        }
        // One environment per server, as the core names them (openapi/generate.rs): by description, else by host.
        // A held import's spec has a sandbox server too (`newEnvironment`), which the workspace lacks; its other environments came with that import,
        // so, as the core counts against the workspace's environments, only sandbox is new.
        const servers = ["production", "local-development", "eu.petstore.example.com", ...(held?.newEnvironment ? ["sandbox"] : [])];
        const environments = fixed ? (args.options?.authConfigurations ? ["default"] : []) : servers;
        const imported = held ? ["production", "local-development", "eu.petstore.example.com"] : [];
        const newEnvironments = environments.filter((name) => !imported.includes(name) && !envSet.environments.some((e) => e.name === name));
        if (written) {
          // As the core writes them to the workspace's env file: each server's URL in its environment
          // (with a fixed URL, `default` holds only the Auth configurations, not modelled here).
          const urls = ["https://petstore.example.com/v1", "http://localhost:8080/v1", "https://eu.petstore.example.com/v1", "https://sandbox.petstore.example.com/v1"];
          const variable = args.options?.baseUrlVariable || "baseUrl";
          environments.forEach((name, i) => {
            let env = envSet.environments.find((e) => e.name === name) as Environment | undefined;
            if (!env) envSet.environments.push((env = { name, variables: [] } as unknown as Environment));
            if (!fixed) env.variables = [...env.variables.filter((v) => v.name !== variable), { name: variable, value: urls[i], secret: false }];
          });
        }
        if (written && held) {
          // Replace: the record anew (the files of another grouping stay, as the core leaves them).
          openapiImports[outputDir] = { title: "Swagger Petstore", source: recordedSource(args.source), picked: selection, unpicked, edited: [], newEnvironment: false, conflicts: [] };
        }
        return { files: files_, conflicts, written, environments, newEnvironments, envDir: ROOT, gitignoreUpdated: false, warnings };
      }
      default:
        return null; // plugins (dialog, window title, opener), cancel, etc.
    }
  },
  { shouldMockEvents: true },
);

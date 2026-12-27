// TypeScript mirror of the Rust model (crates/httpdesk-core/src/model.rs etc.).
// Keep in sync when changing serde structs.

import type { AuthErrorDetails } from "./authErrors";

export type LineEnding = "lf" | "crlf";

export interface Variable {
  name: string;
  value: string;
}

export interface Directive {
  name: string;
  value: string;
}

/** A Prompt variable: `# @prompt name [description]` asks for a value at send. */
export interface Prompt {
  name: string;
  /** Help text for the field; empty when the line has none. */
  description: string;
}

export interface KeyValue {
  enabled: boolean;
  name: string;
  value: string;
  /** Params/headers only: saved as `# @param name: …` / `# @header Name: …`. */
  description?: string;
  /** Query params only: an empty value is written `name=` rather than `name`. */
  equals?: boolean;
}

export interface KvSection {
  enabled: boolean;
  items: KeyValue[];
}

export type AuthKind = "none" | "basic" | "bearer" | "apiKey";
export type ApiKeyLocation = "header" | "query";

export interface Auth {
  enabled: boolean;
  kind: AuthKind;
  username: string;
  password: string;
  token: string;
  keyName: string;
  keyValue: string;
  keyLocation: ApiKeyLocation;
  /** `Authorization` value as written; reused while it carries the same credentials. */
  raw: string | null;
}

export type BodyMode = "none" | "json" | "xml" | "text" | "formUrlEncoded" | "multipart" | "file" | "raw";

export interface Body {
  enabled: boolean;
  mode: BodyMode;
  text: string;
}

/**
 * How VS Code (REST Client) and Rider (JetBrains) treat a construct: both alike, only
 * one of them, or neither (HttpDesk-only lines, written as comments).
 */
export type Support = "portable" | "jetbrains-only" | "vscode-only" | "httpdesk-only";

/**
 * A construct on a line of a request's `.http` source (`request_portability`), from
 * the core's portability table (crates/httpdesk-text/src/portability.rs).
 */
export interface PortabilityMark {
  /** 1-based, in the source as the Source view shows it (`request_source`, or the text typed there). */
  line: number;
  /** The table row, e.g. `response-handler`. */
  construct: string;
  support: Support;
  /** The construct as written, e.g. `> {% %}`. */
  label: string;
  /** What each editor does with it. */
  hover: string;
}

/** An unrecognized header-area line, kept verbatim and in place. */
export interface ExtraLine {
  text: string;
  /** Header name (or `&name` for a disabled query param) the line sat above; null = after the headers. */
  before: string | null;
}

export interface Request {
  name: string;
  comments: string[];
  directives: Directive[];
  variables: Variable[];
  preScript: string | null;
  method: string;
  url: string;
  httpVersion: string | null;
  query: KvSection;
  headers: KvSection;
  auth: Auth;
  body: Body;
  extraLines: ExtraLine[];
  responseHandler: string | null;
  leading: string;
  raw: string | null;
  /** Written with at least one blank line before it (its `leading` included): a reorder put it next to other text. Not part of its text, so not an edit to it. */
  blankBefore?: boolean;
  /** Frontend-only stable identity (ignored by the backend). */
  _key?: string;
}

/** A single request's text read on its own (`parse_request`): null without a request line. */
export interface ParsedRequest {
  request: Request | null;
  problems: Problem[];
  /** The files the request's body is read from, placed in the text. */
  files: BodyFile[];
  /**
   * The text after the request's block, from the next `###` on (null: none): a request's
   * text holds one block, so it's reported (`text-after-request`), and kept: Save as
   * written puts it in the file after the request.
   */
  following: Following | null;
}

/** The text after a single request's block, read as a file reads it (`ParsedRequest.following`). */
export interface Following {
  /** Each with the text before it as its `leading`. */
  requests: Request[];
  /** The text after the last of them. */
  trailing: string;
}

/** A whole file's text read by the core (`parse_file_text`): the file and the problems found reading it. */
export interface ParsedFile {
  file: HttpFile;
  problems: Problem[];
}

export interface FileHeader {
  comments: string[];
  variables: Variable[];
  raw: string | null;
}

export interface HttpFile {
  header: FileHeader;
  requests: Request[];
  trailing: string;
  /** Most of its line breaks' ending: what text written anew gets. */
  lineEnding: LineEnding;
  /** It has both CRLF and LF breaks, so its text is kept as written, each `\r` in place (the core's `mixed_endings`). */
  mixedEndings?: boolean;
  /** The file started with a UTF-8 BOM; written back on save. */
  bom: boolean;
  /** As a request's `blankBefore`, for `trailing`. */
  blankBeforeTrailing?: boolean;
}

/** Something the core couldn't read cleanly in a request's text (`httpdesk_text::Problem`). Reading recovers anyway. */
export interface Problem {
  /** 1-based line in the text read. */
  line: number;
  /** 1-based column, in characters. */
  column: number;
  severity: "error" | "warning";
  code: ProblemCode;
  message: string;
}

export type ProblemCode = "unparseable-request-line" | "header-after-body" | "unknown-directive" | "missing-file" | "not-a-file-line" | "text-after-request" | "commented-out-body" | "commented-out-header";

/** A file a request's body is read from (`< path`): as written, and the problem to report if it doesn't exist. */
export interface BodyFile {
  path: string;
  missing: Problem;
}

/** What reading a request's source found (`request_problems`), placed in that text. */
export interface RequestProblems {
  problems: Problem[];
  files: BodyFile[];
}

/** What the Problems panel lists for one `.http` file (`workspace_problems`), by line in the file. */
export interface FileProblems {
  path: string;
  /** The parser's problems and each body file that doesn't exist, in line order. */
  problems: Problem[];
  /** The lines only one of VS Code and Rider reads (jetbrains-only or vscode-only constructs). */
  portability: PortabilityMark[];
  /** What the text reads as, when it has a `{{reference}}` or a `@name`: the page finds its Undefined variables and shared `# @name`s. */
  file?: HttpFile;
}

/** A document as the app has it, for the Problems panel: its file view's text, or else its file. */
export type OpenText = { path: string; text: string } | { path: string; file: HttpFile };

/** What a file in the Explorer is to HttpDesk (the core's `workspace::FileKind`):
 *  a Request file, an environment file (`http-client(.private).env.json`), or any other
 *  file, listed only while Show all files is on. */
export type FileKind = "request" | "environment" | "other";

export interface TreeNode {
  name: string;
  path: string;
  kind: "dir" | "file";
  /** Set on file nodes. Read it with `fileKindOf` (src/lib/tree.ts). */
  fileKind?: FileKind;
  /** On other files only: whether the OS would run the file, so Open in default app isn't offered. */
  runsAsProgram?: boolean;
  children?: TreeNode[];
  /** Set on the root only: the tree hit a cap and some files were left out. */
  truncated?: boolean;
  /** On folders only: it holds an OpenAPI import record (`openapi-import.json`), so the Explorer offers Update import…. */
  openapiImport?: boolean;
}

export interface WorkspaceInfo {
  root: string;
  tree: TreeNode;
  /** Opening added the private env file to the workspace `.gitignore`. */
  gitignoreUpdated: boolean;
}

export interface SearchHit {
  path: string;
  index: number;
  name: string;
  method: string;
  url: string;
}

/** An auth field that can hold references (core `workspace::AuthPart`): the `Auth`
 *  property of that name. `keyName` only for a query API key, whose name is resolved at send. */
export type AuthPart = "username" | "password" | "token" | "keyName" | "keyValue";

/**
 * The field of a request a `{{reference}}` is in (core `workspace::RequestField`).
 * `index` counts into `query.items`, `headers.items` or `variables`; `url` is the
 * URL without its query string; `body` is `body.text` in any mode.
 */
export type UsageField =
  | { kind: "url" }
  | { kind: "param" | "header"; index: number; name: string; part: "name" | "value" }
  | { kind: "auth"; part: AuthPart }
  | { kind: "body" }
  | { kind: "variable"; index: number; name: string };

/**
 * One `{{name}}` reference found by Find usages (core `workspace::Usage`).
 * `start`..`end` is where it sits in its field's text, braces included, in
 * UTF-16 code units (so `text.slice(start, end)` is the reference as written).
 * - `request`: in a request, identified as a `SearchHit` is; `disabled` when it isn't sent.
 * - `fileVariable`: in the value of `file.header.variables[index]` (named `name`).
 * - `environment`: in the value of variable `name` of `env` (`$shared` for the
 *   shared variables); `path` is the env file holding it (the private one for a Secret).
 */
export type Usage =
  | ({ kind: "request"; field: UsageField; disabled: boolean; start: number; end: number } & SearchHit)
  | { kind: "fileVariable"; path: string; index: number; name: string; start: number; end: number }
  | { kind: "environment"; path: string; env: string; name: string; secret: boolean; start: number; end: number };

/** JSON type an env value was read with; saving writes it back with it (missing = string). */
export type JsonType = "string" | "number" | "boolean" | "null";

export interface EnvVar {
  name: string;
  value: string;
  secret: boolean;
  jsonType?: JsonType;
}

export interface Environment {
  name: string;
  variables: EnvVar[];
  /** The folders whose files supply it, in the sets the core loads for requests; ignored on save. */
  source?: EnvSource;
  /**
   * Its Auth configurations: `Security.Auth` of the public file that supplies it, as
   * written and in file order (core `env::Environment::auth_configurations`). Saved as
   * that file's `Security.Auth`: a set that leaves one out deletes it, so whatever
   * saves a set passes on the ones it loaded.
   */
  authConfigurations?: AuthConfigurationEntry[];
}

/** One Auth configuration as the environment file has it, every key kept (core `env::AuthConfigurationEntry`). */
export interface AuthConfigurationEntry {
  name: string;
  /** Its entry, by the JetBrains key names (`"Grant Type"`, `"Token URL"`, …). */
  value: Record<string, unknown>;
}

/** Whether the Session holds an Acquired token for an Auth configuration, and until when (core `auth::TokenStatus`). */
export interface TokenStatus {
  /** Whether a token is held that the next send would use. */
  held: boolean;
  /** When the held token expires (RFC 3339, UTC); null with none held, or one that lasts for the Session. */
  expiresAt: string | null;
  /** Whether the token has expired while its refresh token is still held: the next acquisition needs no sign-in. Never with `held`. */
  refreshable: boolean;
  /** Whether a send acquires the token when no valid one is held (the configuration's `Acquire Automatically`); when not, only the Acquire actions do. */
  acquiredBySend: boolean;
}

/**
 * One Acquired token of the Session, as the Session panel lists it (core
 * `auth::actions::HeldToken`). Never the token itself.
 */
export interface HeldToken {
  /** What names it to Discard. A refreshed token has another. */
  id: number;
  /** Its Auth configuration: the shared environment file that supplied it, the environment and the name. */
  envFile: string;
  environment: string;
  name: string;
  /** Whether it hasn't expired. */
  usable: boolean;
  /** When it expires (RFC 3339, UTC); null for one that lasts for the Session. */
  expiresAt: string | null;
  /** Whether a refresh token is held with it. */
  refreshable: boolean;
  /** Whether a send uses it: the saved configuration still resolves to the values it was acquired with. */
  usedBySends: boolean;
}

/**
 * The latest token request of an Auth configuration, kept in the Session only (core
 * `auth::TokenRequestRecord`). It never holds a token: the identity provider's answer is
 * kept only when the request failed.
 */
export interface TokenRequestRecord {
  /** The status the identity provider answered with; null when it didn't answer. */
  status: number | null;
  /** The request as sent, with the client's credentials masked. */
  request: SentRequest;
  /** Why it failed: the identity provider's error body, or the network's error. Null when it gave a token. */
  error: string | null;
}

/**
 * What Test in the Environments window found (core `auth::actions::TokenTest`): a token
 * came back (kept in the Session as the configuration's), or why not; and the token
 * request it made, when it made one.
 */
export interface TokenTest {
  /** What came with the token; never the token itself. */
  token: { expiresAt: string | null; idToken: boolean } | null;
  /** Why no token came back: the error a send would give. */
  error: SendError | null;
  request: TokenRequestRecord | null;
}

/** Which Auth configuration the Auth editor's commands act on: named as the request in `filePath` names it with `environment` selected. */
export interface AuthConfigurationRef {
  /** The request's file, whose folder decides which environment file supplies the configuration (ADR-0004); null for an unsaved one. */
  filePath: string | null;
  environment: string | null;
  name: string;
}

/**
 * Which folders supply an environment (or the shared variables) to a folder's
 * requests (ADR-0004): the nearest whose public file defines it and the nearest whose
 * private file does, relative to the workspace root (`""` for the root). A Secret's
 * value comes from `private`, any other from `public` (core `env::EnvSource`).
 */
export interface EnvSource {
  public?: string | null;
  private?: string | null;
}

export interface EnvironmentSet {
  shared: EnvVar[];
  environments: Environment[];
  privateFileIgnored: boolean | null;
  /** The folders supplying the shared variables (see `Environment.source`). */
  sharedSource?: EnvSource | null;
  /**
   * What the core says about each `Security.Auth` it found where Auth configurations
   * aren't read (`$shared`, the private file): it has no effect there. Only when loaded.
   */
  authNotices?: string[];
}

/**
 * The environments of the requests in a folder below the workspace root that has env
 * files of its own (and in its subfolders that have none): core `env::FolderEnvironments`.
 */
export interface FolderEnvironments {
  /** Relative to the workspace root, `/`-separated (`api/users`). */
  dir: string;
  set: EnvironmentSet;
}

export interface SentRequest {
  method: string;
  url: string;
  headers: [string, string][];
  /**
   * Null without a body, and in a History entry recorded since #353 whose body isn't all
   * text (a binary body, or a multipart body with a file part that isn't text): History
   * keeps only its `bodyEcho`.
   */
  bodyPreview: string | null;
  /** Set on an opened History entry's request whose body History cut off at its 10 MB cap (`bodyPreview` is the live send's 64 KB preview either way). */
  bodyTruncated?: boolean;
  /**
   * The body as the Request tab and a Terminal's program (`httpdesk send`) show it: its
   * text as sent, but a file (or a body) that isn't text as one line naming it and its
   * size, cut at 64 KB like `bodyPreview`. Null without a body; absent from a History
   * entry recorded before it, whose Request tab shows `bodyPreview` instead.
   */
  bodyEcho?: string | null;
  bodySize: number;
}

/**
 * What links History entries to a request (`history::RequestLink`): its file and
 * `# @name`, or for an unnamed request its file, method and URL as written.
 */
export interface HistoryLink {
  /** The request's file, absolute. */
  filePath: string;
  /** Its `# @name`; null for an unnamed request. */
  name: string | null;
  method: string;
  url: string;
}

/** What links a History entry to its request, as it was written when sent (`history::EntryLink`). */
export interface HistoryEntryLink {
  /** The request's file, relative to the workspace. */
  file: string | null;
  /** Its `# @name`. */
  name: string | null;
  method: string;
  url: string;
}

/**
 * A status class History lists can be narrowed to (`history::StatusClass`): responses
 * with a 2xx … 5xx status, or `error`, the sends that got no response (an error or a cancel).
 */
export type HistoryStatusClass = "2xx" | "3xx" | "4xx" | "5xx" | "error";

/** Which History entries to list (`history::Query`): newest first, a page at a time. */
export interface HistoryQuery {
  /** Only this request's; the whole workspace's without one. */
  request?: HistoryLink;
  /** Only this status class's. */
  status?: HistoryStatusClass;
  /** Only those whose method, URL as sent, file or `# @name` contain this, ignoring case. */
  text?: string;
  offset?: number;
  limit?: number;
}

/** One History entry as a list shows it (`history::Summary`). */
export interface HistorySummary {
  id: number;
  /** When it was sent (RFC 3339). */
  time: string;
  /** What links it to its request: its file, `# @name`, method and URL as written. */
  link: HistoryEntryLink;
  /** The method and URL as sent (resolved, masked). */
  method: string;
  url: string;
  /** Null when no response came back. */
  status: number | null;
  statusText: string | null;
  durationMs: number;
  /** The response body's size. */
  size: number | null;
  /** Why no response came back (the send error's message). */
  error: string | null;
  cancelled: boolean;
  /** The Terminal a Terminal send came from; null for the user's own send (and entries from before sends were marked). */
  origin: SendOrigin | null;
}

/**
 * The Terminal a Terminal send came from (ADR-0016; core `history::Origin`): the
 * Terminal number its tab showed (`Terminal.number`; null if the window no longer had
 * the Terminal) and its Terminal name at the time of the send, if it had one. History
 * marks the send's entry with it.
 */
export interface SendOrigin {
  number: number | null;
  name: string | null;
}

/** One History entry, whole (`history::Entry`), as `open_history_entry` gives it. */
export interface HistoryEntry extends HistorySummary {
  /** The request's text in its file at send time. */
  source: string;
  /** The request as sent, its credentials masked. */
  request: SentRequest;
  /** Its response, under an id of its own whose body is kept until released (ADR-0006). */
  response: HttpResponse | null;
  /** Why no response came back. */
  sendError: SendError | null;
  /** How much of the response body History kept: over 10 MB, a text body is cut off and a binary one isn't kept. */
  bodyKept: HistoryBodyKept;
}

/** How much of a response body a History entry kept (core `history::BodyKept`). */
export type HistoryBodyKept = "whole" | "truncated" | "headersOnly";

/**
 * The resolved preview (`preview_request`, core `exec::RequestPreview`): what a
 * send would send, without sending. Dynamic variables that generate a value on
 * every send stay as written (`{{$uuid}}`); the body isn't included.
 */
export interface RequestPreview {
  method: string;
  /** As sent: query params encoded per ADR-0001. */
  url: string;
  /** Every header sent, including the auth header, the Content-Type the body implies and the defaults. */
  headers: [string, string][];
  /** The enabled auth's fields resolved, labelled as in the Authorization section. */
  auth: [string, string][];
  warnings: string[];
  /** Why a send would fail before reaching the network. */
  error: SendError | null;
}

export interface HttpResponse {
  id: string;
  status: number;
  statusText: string;
  httpVersion: string;
  url: string;
  headers: [string, string][];
  timeMs: number;
  ttfbMs: number;
  /** Decoded body size. */
  bodySize: number;
  /** Body bytes as received on the wire, before Content-Encoding is undone. */
  transferredSize: number;
  headersSize: number;
  contentType: string | null;
  /**
   * What the body is, decided by the core from the content type (else the text);
   * it says whether the body is text or binary. The reply carries no body: the
   * viewer fetches it by response id (`api.responseBody`).
   */
  bodyKind: ResponseKind;
  /** The response's Content-Encoding header, if any. */
  contentEncoding: string | null;
  truncated: boolean;
  request: SentRequest;
  warnings: string[];
  timings: Timings;
  /** Every Set-Cookie received, redirect hops first. The Session's jar keeps them and sends them back. */
  cookies: ResponseCookie[];
  /** The response handler's `client.test`/`client.assert` results and its own
   *  failure, if any. Empty when no handler ran (`httpdesk_core::script`). */
  tests: TestResult[];
  /** What the scripts logged with `client.log`, a line per call, in order. */
  logs: string[];
}

/**
 * A `run-progress` event (`RunProgress` in src-tauri/src/lib.rs): what happened to
 * request `index` of run `runId`. Each request reports `sending`, then one of the
 * others; a request the run never reached reports nothing. `failed` follows GLOSSARY
 * "Run": a failed test or script error, not an error status alone. A `failed` state
 * (blocked, or no response) is always a failure. `sentRequest` and `maskedError` are
 * the request as sent (null if nothing went out) and why it failed, masked as History
 * masks them: what a Terminal's program is told.
 */
export type RunProgress = { runId: string; index: number } & (
  | { state: "sending" }
  | { state: "sent"; response: HttpResponse; failed: boolean; sentRequest?: SentRequest | null }
  | { state: "failed"; error: unknown; maskedError?: SendError | null; sentRequest?: SentRequest | null }
  | { state: "cancelled" }
);

/**
 * One request of a run as an export shows it (`run::RequestReport`), from the shell
 * when the run ends: no response body, and each Secret value masked in its URL and
 * messages. `url`, `status` and `timeMs` are null when it got no response.
 */
export interface RunRequestReport {
  /** Its file from the workspace root, `/` between folders; null for a request in no file. */
  file: string | null;
  name: string;
  method: string;
  url: string | null;
  status: number | null;
  timeMs: number | null;
  outcome: "passed" | "failed" | "cancelled" | "notRun";
  /** Why it failed (GLOSSARY "Run"). */
  failure: { reason: "network" | "script" | "test" | "blocked"; message: string } | null;
  tests: TestResult[];
}

/** One `client.test`, top-level `client.assert`, or script error (`script::TestResult`). */
export interface TestResult {
  name: string;
  passed: boolean;
  /** Why it failed; null when it passed. */
  message: string | null;
  /** Set on a response handler's own error (a "Response handler" entry): a script failure, not a test. */
  scriptError?: boolean;
}

/**
 * Phase timing of the final request after redirects, in ms (`timeMs` covers
 * every hop). A phase that wasn't measured is absent, not zero: DNS and
 * connect on a reused connection, DNS for an IP address.
 */
export interface Timings {
  dns?: number;
  /** TCP connect plus the TLS handshake for https. */
  connect?: number;
  ttfb: number;
  download: number;
  reused: boolean;
  redirects: number;
}

/** One Set-Cookie header, parsed in the core (`httpdesk_core::cookies::ResponseCookie`). */
export interface ResponseCookie {
  name: string;
  value: string;
  /** Without a leading dot; null means host-only. */
  domain: string | null;
  path: string | null;
  /** RFC 3339 UTC. */
  expires: string | null;
  /** Seconds; wins over `expires` when both are set. */
  maxAge: number | null;
  secure: boolean;
  httpOnly: boolean;
  sameSite: "Strict" | "Lax" | "None" | null;
  /** The URL of the response that set it (a redirect hop or the final one). */
  url: string;
  /** The header value as received. */
  raw: string;
  /** Set when the header couldn't be read as a cookie; the other fields are then empty. */
  parseError: string | null;
}

/** A Global variable in the Session: a value a script stored with `client.global.set`. */
export interface GlobalVariable {
  name: string;
  value: string;
}

/**
 * A cookie in the Session's jar (`httpdesk_core::cookies::StoredCookie`). Its
 * domain, path and name identify it.
 */
export interface StoredCookie {
  name: string;
  value: string;
  /** The host it is sent to, without a leading dot; its subdomains too unless `hostOnly`. */
  domain: string;
  /** Set without a Domain attribute, so sent to exactly `domain`. */
  hostOnly: boolean;
  path: string;
  /** RFC 3339 UTC; absent for a cookie that lasts until the Session ends. */
  expires?: string | null;
  secure: boolean;
  httpOnly: boolean;
  sameSite: "Strict" | "Lax" | "None" | null;
}

/**
 * A named request with a latest exchange in the Session (core
 * `exchange::NamedExchange`): the Session panel's Named exchanges. Its file and
 * `# @name` identify it.
 */
export interface NamedExchange {
  file: string;
  name: string;
  status: number;
  /** When its response arrived: RFC 3339, UTC. */
  received: string;
}

/**
 * What a Request variable reads now (core `exchange::Reading`), for its hover: its
 * request not sent in this Session, the value a send would insert (shortened when
 * long), or why its path matches nothing. The last two name the exchange they read.
 */
export type RequestVariableReading =
  | { state: "unsent"; request: string }
  | { state: "value"; request: string; status: number; received: string; value: string }
  | { state: "unmatched"; request: string; status: number; received: string; reason: string };

/** The syntax `format_body` formats (core `body_format::BodyKind`). */
export type BodyKind = "json" | "xml";

/** What a response body is (core `body_format::ResponseKind`): its views, highlighting and Save extension. */
export type ResponseKind = "json" | "html" | "xml" | "image" | "pdf" | "media" | "text" | "binary";

/** Pretty: one member per line, two-space indent. Minify: no whitespace. */
export type FormatMode = "pretty" | "minify";

/** What a JSONPath filter selected (core `json_filter::FilterResult`). */
export interface FilterResult {
  matches: number;
  /** The matches as a pretty-printed JSON array, numbers as the server sent them. */
  text: string;
}

/**
 * The keys reachable at each place in a JSON body (core `json_filter::Shape`),
 * for filter key completion. `keys` are `[name, shape]` pairs in document
 * order; `items` is the merged shape of array elements (present for any array).
 */
export interface JsonShape {
  keys?: [string, JsonShape][];
  items?: JsonShape;
}

/**
 * A named request's latest exchange in the Session as completion (and its hover)
 * sees it (core `exchange::ExchangeShape`): when it arrived, its status, and each
 * side's header names and JSON body shape.
 */
export interface ExchangeShape {
  /** RFC 3339, UTC. */
  received: string;
  status: number;
  response: MessageShape;
  request: MessageShape;
}

/** One side of an exchange (core `exchange::MessageShape`). */
export interface MessageShape {
  /** Header names in order, each once. */
  headers: string[];
  /** Null when the body isn't JSON (or there's none). */
  body: JsonShape | null;
}

/** Why a send failed; mirrors the core's `ExecError` kinds. */
export type TlsReason = "selfSigned" | "expired" | "wrongHost" | "unknownIssuer" | "other";

/**
 * A failed send as `send_request` rejects with it (core `ExecError`, kinds
 * from `exec::ErrorKind`). `message` is the core's explanation (for transport
 * errors, the full error chain); `details` depends on `kind`.
 */
export type SendError = { message: string } & (
  | { kind: "dns"; details: { host: string } }
  | { kind: "refused" | "reset"; details: { host: string; port: number } }
  | { kind: "tls"; details: { reason: TlsReason } }
  | { kind: "timeoutIdle" | "timeoutConnect"; details: { timeoutMs: number } }
  | { kind: "invalidUrl"; details: { url: string; reason: string } }
  | { kind: "unresolvedVariable"; details: { names: string[] } }
  /** Each chain is the names followed from the reference to the one that repeats: `["a", "b", "a"]`. */
  | { kind: "circularVariable"; details: { chains: string[][] } }
  | { kind: "file"; details: { path: string; reason: string } }
  /** The request has a script and the workspace isn't a Trusted workspace. */
  | { kind: "untrustedWorkspace"; details: null }
  /** The pre-request script failed, so nothing was sent. `line` counts from its first `<` line. */
  | { kind: "preRequestScript"; details: { line: number | null } }
  /** Request variables read the latest exchange of these named requests, which haven't been sent in this Session. */
  | { kind: "unsentRequest"; details: { names: string[] } }
  /** Request variables whose path reads nothing from their request's latest exchange. */
  | { kind: "unmatchedPath"; details: { paths: UnmatchedPath[] } }
  /** A `{{$auth.…}}` reference can't be satisfied, or its token couldn't be acquired: `details.reason` says which. */
  | { kind: "auth"; details: AuthErrorDetails }
  /** A Terminal send would take a value only the Session holds to a server it hasn't gone to (ADR-0016). Nothing was sent. */
  | { kind: "newServer"; details: NewServer }
  | { kind: "other"; details: null }
);

/**
 * A server a Terminal send would take Session-only values to that they haven't gone to
 * (core `servers::NewServer`, ADR-0016): its host as shown, its origin (what the user
 * allows), and what would go there.
 */
export interface NewServer {
  host: string;
  origin: string;
  /** The request's remembered Prompt variable answers would. */
  prompts: boolean;
  /** The Auth configurations whose token would, by name. */
  tokens: string[];
}

/** A Request variable whose path read nothing (the core's `exchange::UnmatchedPath`). */
export interface UnmatchedPath {
  /** As written between the braces, trimmed: `login.response.body.$.tok`. */
  reference: string;
  /** The `# @name` of the request whose latest exchange it looked in. */
  request: string;
  /** When that exchange's response arrived (RFC 3339). */
  received: string;
  reason: string;
}

export type SendErrorKind = SendError["kind"];

export interface ExecSettings {
  timeoutMs: number;
  connectTimeoutMs: number;
  followRedirects: boolean;
  maxRedirects: number;
  verifyTls: boolean;
  caCertPath: string | null;
  clientCertPath: string | null;
  clientKeyPath: string | null;
  maxBodyBytes: number;
}

/** Settings of one environment that aren't variables. */
export interface EnvironmentSettings {
  /** Sending anything but GET, HEAD or OPTIONS asks for confirmation first. */
  production?: boolean;
  /** A colour name from `ENV_COLORS` (src/lib/envColors.ts) tinting the top bar. */
  color?: string | null;
}

/** Which HttpDesk this is (the shell's `app_info`). */
export interface AppInfo {
  version: string;
  /** Rust's name for the OS: "macos", "windows", "linux". */
  os: string;
  /** Rust's name for the CPU architecture: "aarch64", "x86_64". */
  arch: string;
  /** Whether this is the Standalone build (built with the shell's `standalone` feature). */
  standalone: boolean;
}

/** Where a request tab shows the response (GLOSSARY "Response position"): on the right or below. */
export type ResponsePosition = "horizontal" | "vertical";

export interface AppSettings {
  exec: ExecSettings;
  recentWorkspaces: string[];
  environments: Record<string, string>;
  /** Per workspace root, then per environment name. Kept here, never in the env
   *  files, so other tools don't see extra keys they'd treat as variables. */
  environmentSettings: Record<string, Record<string, EnvironmentSettings>>;
  /** "system" follows the OS appearance (prefers-color-scheme). */
  theme: "system" | "light" | "dark";
  /** The Response position. Stored as `layout` since before the name, so no migration. */
  layout: ResponsePosition;
  checkUpdates: boolean;
  showDescriptions: boolean;
  /** The Preview tabs switch (Settings → General): while off, every navigation opens a kept tab. On by default. */
  previewTabs: boolean;
  /** "Let programs in Terminals use HttpDesk" (Settings → General, ADR-0016): while off, the shell
   *  has no socket and Terminals get neither `HTTPDESK_SOCKET` nor `HTTPDESK_TOKEN`. On unless `false`. */
  terminalAccess?: boolean;
  /** The Show all files switch (Settings → General, the Explorer's toolbar): while on, the
   *  Explorer lists every file outside ignored folders, not only Request files. Off unless `true`. */
  showAllFiles?: boolean;
  /** The switch in Settings → Requests, "New requests take the file's shared authorization and headers":
   *  while off, a blank request added to a Request file starts blank. On unless saved `false`. */
  newRequestsTakeShared?: boolean;
  /** Sidebar width in px, kept while the sidebar is hidden. */
  sidebarWidth: number;
  /** The sidebar is hidden (View → Show Sidebar, ⌘B / Ctrl+B). */
  sidebarHidden: boolean;
  /** Height in px of the panel area below the requests (View → Show Session). */
  panelHeight: number;
  /** The zoom of the whole interface, `1` being 100% (View → Zoom In / Zoom Out / Actual Size, ⌘= / ⌘- / ⌘0). */
  zoom: number;
  /** Request pane's share (0..1) of the request/response split, per Response position. */
  splitRatio: Record<ResponsePosition, number>;
  /** Show the resolved preview under the URL bar. */
  showResolved: boolean;
  /** Show the request's `.http` source in place of its sections (the .http button, Request → Show .http Source). */
  showSource: boolean;
  /** The editors the user shares `.http` files with (Settings → Portability), by `EditorName`:
   *  Portability notes show only for those turned on. Both off by default. */
  portabilityEditors: { vscode: boolean; rider: boolean };
  /** Show the Portability notes of the editors turned on (the gutter's markers, the check strip's
   *  portability notes) as warnings, for teams whose files must work in them. Off by default; never blocks a send. */
  portabilityWarnings: boolean;
  /** How the Environments modal shows variables: every environment side by side, or one at a time. */
  envView: "matrix" | "list";
  /** Per workspace root: the Environments matrix's column widths, as resized. */
  envMatrixWidths: Record<string, MatrixWidths>;
  /** Per workspace root: the Environment order (GLOSSARY.md), names in the user's order. It keeps
   *  names missing from the files; only an in-app delete removes one. Never in the env files. */
  envOrder: Record<string, string[]>;
  /** Trusted workspaces (canonical roots): the only ones whose scripts run. Only the
   *  shell changes it (`api.trustWorkspace`/`api.revokeWorkspaceTrust`); a save keeps the shell's. */
  trustedWorkspaces: string[];
  /** Per workspace root: the Runner's options, as last set in its panel. */
  runnerOptions: Record<string, RunnerOptions>;
  /** The workspace roots whose Terminal panel hint about Agent instructions was dismissed
   *  (#364): kept here, never in the workspace. None unless saved. */
  agentHintDismissed?: string[];
  /** The Agent command (Settings → General, ADR-0018): the command line Ask agent types into a
   *  new Terminal's shell, `{prompt}` where the prompt goes. Unset until chosen. */
  agentCommand?: string | null;
  /** History's settings (Settings → History), for every workspace. */
  history: HistorySettings;
}

/** History's settings (`HistorySettings` in src-tauri/src/lib.rs). */
export interface HistorySettings {
  /** The History switch: while off, no send is recorded. On by default. */
  enabled: boolean;
  /** Retention: the most entries each request keeps, in its workspace. */
  maxPerRequest: number;
  /** Retention: how many days an entry is kept. */
  maxAgeDays: number;
  /** Retention: the most megabytes all History takes, every workspace together; the oldest entries go first. */
  maxSizeMb: number;
}

/** The Runner's options in one workspace (`RunnerOptions` in src-tauri/src/lib.rs). */
export interface RunnerOptions {
  /** Wait between requests, ms. */
  delayMs: number;
  /** End a run at its first failure (GLOSSARY "Run"); the rest don't run. */
  stopOnFailure: boolean;
}

/** Column widths of the Environments matrix in one workspace, px. A column not listed keeps its default width. */
export interface MatrixWidths {
  /** The Variable column. */
  variable?: number | null;
  /** By column: `$shared` for the shared variables, else the environment's name. */
  columns: Record<string, number>;
}

// ---- OpenAPI

export interface ServerInfo {
  url: string;
  description: string | null;
}

export interface OperationInfo {
  id: string;
  method: string;
  path: string;
  summary: string | null;
  operationId: string | null;
  tags: string[];
  deprecated: boolean;
}

export interface SpecSummary {
  title: string;
  version: string;
  openapiVersion: string;
  description: string | null;
  servers: ServerInfo[];
  operations: OperationInfo[];
  tags: string[];
  warnings: string[];
}

export type Grouping = "tag" | "path" | "single";

/** Where generated requests get `{{baseUrl}}` from: an environment per server, or an `@baseUrl` file variable in each file. */
export type BaseUrlMode = "variable" | "fixed";

export interface GenerateOptions {
  operationIds: string[];
  grouping: Grouping;
  baseUrlVariable: string;
  baseUrlMode: BaseUrlMode;
  /** The URL written straight into each request with `baseUrlMode` "fixed"; ignored otherwise. */
  fixedBaseUrl: string;
  singleFileName: string | null;
  paramDescriptions: boolean;
  /** Generate an Auth configuration for each `oauth2` scheme, used as `{{$auth.token("scheme")}}`. Off: output as before the choice existed. */
  authConfigurations: boolean;
}

/** What File → Add Agent Instructions… would write (`agent_instructions::Plan`): each file of
 *  the workspace folder it creates or changes, in order. Empty when nothing needs writing. */
export interface AgentInstructionsPlan {
  files: AgentInstructionsFile[];
  /** The Agent instructions text (`agent_instructions::TEXT`), whatever there is to write. */
  instructions: string;
}

export interface AgentInstructionsFile {
  path: string;
  /** `create`: a new file holding only `text`; `add`: `text` added at its end; `replace`: `text` in place of an older block. */
  change: "create" | "add" | "replace";
  /** The text added, with `\n` line endings. */
  text: string;
}

export interface GenerateReport {
  files: string[];
  conflicts: string[];
  written: boolean;
  /** The environments written to; for an update, those it adds something to. */
  environments: string[];
  /** Those of `environments` the workspace doesn't have yet: the ones the import creates. */
  newEnvironments: string[];
  envDir: string;
  gitignoreUpdated: boolean;
  warnings: string[];
  /** What an Update import does (ADR-0019), for its review step; absent for a Generate or a Replace. */
  update?: UpdateReport;
}

/** What `openapi_generate` does with the Output folder: "generate" writes the generated files (Replace, with `overwrite`), "update" is Update import. */
export type ImportMode = "generate" | "update";

/** The OpenAPI import an Output folder holds (the core's `openapi::update::ImportStatus`), read against the loaded specification. */
export interface ImportStatus {
  /** It has a record (`openapi-import.json`). Without one its files were generated before records existed, and the first update adopts them. */
  recorded: boolean;
  /** The title of the specification the import was made from. */
  title: string | null;
  specVersion: string | null;
  source: string | null;
  options: GenerateOptions | null;
  /** The loaded spec's operations picked last time whose request is still there. */
  picked: string[];
  /** The loaded spec's operations the import has never seen. */
  new: string[];
  /** The import's Request files in the folder, by name. */
  files: string[];
  /** The requests in the import's files that aren't as the import last wrote them (changed or added by the user): what a Replace writes over. Empty without a record. */
  changed: { title: string; file: string }[];
}

/** A part of a request (or a file's variable) both the user and the specification changed, each differently (core `openapi::update::Conflict`). */
export interface UpdateConflict {
  /** The same for the same part every time the update is planned: what a choice refers to. */
  id: string;
  /** The request's `# @name`; null for a file's own variable. */
  request: string | null;
  file: string;
  /** The part, as shown: ``Query parameter `limit`: value``. */
  part: string;
  /** The part as the user has it and as the specification now generates it; empty for an item that side doesn't have. */
  mine: string;
  spec: string;
}

/** An update's plan, by what happens to each request, named by its `# @name`. */
export interface UpdateReport {
  /** Requests the merge changes: they take changes of the specification's. */
  updated: string[];
  added: { name: string; operation: string; file: string }[];
  /** Requests whose operation is no longer picked or in the spec: an edited one is kept, an unedited one removed. */
  removals: { name: string; file: string; edited: boolean }[];
  /** Requests the update leaves as they are although the spec generates them differently: they carry the user's changes. */
  kept: string[];
  /** The parts both sides changed. Each is kept as the user's unless `UpdateChoices.takeSpec` names it. */
  conflicts: UpdateConflict[];
  /** What each environment gains. Existing values are never changed. */
  environments: { name: string; created: boolean; variables: string[]; secrets: string[]; authConfigurations: string[] }[];
  /** The server URLs the specification changed: each changes its environment only if `UpdateChoices.serverUrls` names it. */
  serverUrls: ServerUrlChange[];
  /** Those of the files it writes (`GenerateReport.files`) that aren't there yet; it rewrites the others. */
  newFiles: string[];
  /** The title of each request named above, by `# @name`, as the update leaves it. */
  titles: Record<string, string>;
}

/** A server URL the specification changed since the import, in an environment that has the base URL variable (core `openapi::update::ServerUrlChange`). */
export interface ServerUrlChange {
  environment: string;
  /** The base URL variable's name. */
  variable: string;
  /** Its value in the environment now. */
  mine: string;
  /** The specification's new URL. */
  spec: string;
}

/** The user's choices in an update's review step (core `openapi::update::UpdateChoices`). */
export interface UpdateChoices {
  /** The ids of the conflicts that take the specification's part; every other keeps the user's. */
  takeSpec?: string[];
  /** The `# @name`s of the edited removals to remove anyway; every other edited one is kept. */
  removeAnyway?: string[];
  /** The environments whose base URL takes the specification's changed server URL. */
  serverUrls?: string[];
}

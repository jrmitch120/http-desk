// The frontend's variable resolver, used for highlighting, tooltips and
// autocomplete. It gives the same answers as the core's `vars::Resolver`
// (src/lib/vars.test.ts drives both through the same cases), except that dynamic
// variables are left as written: they're generated at send time.
import type { Definition, Resolution, VarCompletion, VarInfo, VarProvider } from "./codemirror/setup";
import { fileVariables, promptMasked, segments } from "./http";
import type { EnvironmentSet, EnvSource, EnvVar, ExchangeShape, HttpFile, Prompt, Variable } from "./types";
import { requestPathCompletion, type PathCompletion } from "./requestPaths";
import { authNameCompletion } from "./authReference";
import catalogue from "../../crates/httpdesk-core/dynamic-variables.json";

/**
 * A dynamic variable the core generates, as autocomplete lists it. The list is
 * the core's (`vars::DYNAMIC_VARIABLES`; a Rust test keeps the two equal).
 */
export interface DynamicVariable {
  /** With the `$`. One ending in `.` (`$env.`) takes a name straight after it. */
  name: string;
  /** The argument hint, e.g. `[min max]`, `(length)`, `NAME`; empty without arguments. */
  args: string;
  description: string;
  /** Nothing is generated without the argument. */
  required?: boolean;
  /** It reads a value that's already there (`$processEnv`, `$dotenv`, `$env.`) instead of generating a new one on every send. */
  reads?: boolean;
}

export const DYNAMIC_VARIABLES: DynamicVariable[] = catalogue.variables;

/** How a masked value is shown (the core's `vars::MASK`). */
export const MASK = "••••••••";

/** Bracket each value a Secret went into in the resolved preview (the core's `vars::SECRET_MARKS`). */
export const SECRET_OPEN = "";
export const SECRET_CLOSE = "";
/** Splits text so every odd part is a value between the Secret marks. */
export const SECRET_RE = /(.*?)/s;

/**
 * Whether `{{reference}}` (the trimmed text between the braces) is a dynamic
 * variable: its name, before `(` or a space, is one the core generates.
 */
export function isDynamic(reference: string): boolean {
  return dynamicVariable(reference) !== undefined;
}

/** How `d` is written with its arguments: `$timestamp [offset unit]`, `$random.integer(from, to)`, `$env.NAME`. */
export function dynamicUsage(d: DynamicVariable): string {
  const glue = !d.args || d.name.endsWith(".") || d.args.startsWith("(") ? "" : " ";
  return `${d.name}${glue}${d.args}`;
}

/** The dynamic variable `{{reference}}` uses (`$timestamp -1 d` is `$timestamp`, `$env.HOME` is `$env.`), if any. */
export function dynamicVariable(reference: string): DynamicVariable | undefined {
  if (!reference.startsWith("$")) return undefined;
  const name = reference.includes("(") ? reference.slice(0, reference.indexOf("(")) : reference.split(/\s/, 1)[0];
  return DYNAMIC_VARIABLES.find((d) => (d.name.endsWith(".") ? name.length > d.name.length && name.startsWith(d.name) : name === d.name));
}

/** The env files' key for the shared variables, which stands for them wherever an environment is named. */
export const SHARED = "$shared";

/** The variables of environment `env` in `set` (`SHARED`: the shared ones); undefined if the set doesn't have it. */
export function envVarsOf(set: EnvironmentSet, env: string): EnvVar[] | undefined {
  return env === SHARED ? set.shared : set.environments.find((e) => e.name === env)?.variables;
}

export type EnvVarMap =Record<string, { value: string; secret: boolean; source: string; dir?: string }>;

/**
 * The variables of environment `envName`: the shared variables, then the
 * environment's own over them (as the core's `env::variables`). `source` is
 * `"$shared"` or the environment's name, `dir` the folder whose files supply the
 * value, when the set says (`EnvSource`). Private values were already merged into
 * the set by the core.
 */
export function envVariables(set: EnvironmentSet | null, envName: string | null): EnvVarMap {
  const out: EnvVarMap = {};
  if (!set) return out;
  const entry = (v: EnvVar, source: string, from: EnvSource | null | undefined) => {
    const dir = (v.secret ? from?.private : from?.public) ?? undefined;
    return { value: v.value, secret: v.secret, source, ...(dir !== undefined ? { dir } : {}) };
  };
  for (const v of set.shared) out[v.name] = entry(v, SHARED, set.sharedSource);
  const env = set.environments.find((e) => e.name === envName);
  for (const v of env?.variables ?? []) out[v.name] = entry(v, env!.name, env!.source);
  return out;
}

/**
 * For a `{{…}}` reference (trimmed): the request name and the path after it when it
 * is a Request variable (`name.response…` or `name.request…`), as the core's
 * `exchange::split_reference` reads it. It never falls back to a variable of that name.
 */
export function requestVariable(reference: string): { name: string; path: string } | null {
  const dot = reference.indexOf(".");
  if (dot <= 0) return null;
  const [name, path] = [reference.slice(0, dot), reference.slice(dot + 1)];
  const side = path.split(".", 1)[0];
  if (name.startsWith("$") || /\s/.test(name) || (side !== "response" && side !== "request")) return null;
  return { name, path };
}

/** What a request's `{{references}}` can see, as the core's `Resolver::for_request` takes it. */
export interface Scope {
  /** The selected environment over the shared variables (`envVariables`). */
  env: EnvVarMap;
  /** Every `@name` line in the file, in file order (`fileVariables`). */
  fileVars: Variable[];
  /** The request's own `@name` lines, which win over the rest of the file. */
  requestVars: Variable[];
  /** The Session's Global variables (`client.global.set`), by name. */
  globals?: Record<string, string>;
  /** What the request's pre-request script set with `request.variables.set`. Known only
   *  when the core sends it, so the editor has none; the shared resolution cases do. */
  preRequestVars?: Record<string, string>;
  /** The `@name` lines at the top of the file (some of `fileVars`): the ones the request's Settings edit. */
  headerVars?: Variable[];
  envName: string | null;
  /** The request's Prompt variables (`requestPrompts`). */
  prompts?: Prompt[];
  /** Values remembered for them; a prompt without one is asked when sent. */
  answers?: Record<string, string>;
  /** The `# @name`s of the file's requests (`requestNames`): what its Request variables can read. */
  requestNames?: string[];
  /** The shape of a named request's latest exchange in the Session, null if unsent: what its paths complete from. */
  exchange?: (name: string) => Promise<ExchangeShape | null>;
  /**
   * The names of the Auth configurations in scope: those of the selected environment, as
   * the request's folder gets it (`authConfigurationNames`). Left out where there is no
   * request (a value in the Environments modal): no names are offered there.
   */
  authConfigurations?: string[];
  /**
   * Where the value is written into requests of several files (`filesScope`): the names
   * some of the files define and others don't, each with the files that don't. Such a
   * name is not undefined, but its hover card says where it is.
   */
  partly?: Record<string, string[]>;
}

/**
 * The Scope of a value written into requests of several files (a Multi-request edit's
 * dialog): every file's variables, its environment `envName` as its folder gets it
 * (`envSet`, `envVariables`) and its File variables, so autocomplete offers what any of
 * them can use. Where files differ on a name, the first file's value is shown. A name is
 * an Undefined variable only where no file defines it; one that only some define is
 * `partly` defined, with the files (by `label`) that don't.
 */
export function filesScope(
  files: readonly { label?: string; envSet: EnvironmentSet | null; file: HttpFile | null }[],
  envName: string | null,
  authConfigurations: string[],
): Scope {
  const env: EnvVarMap = {};
  const fileVars: Variable[] = [];
  const headerVars: Variable[] = [];
  const defines = files.map(({ envSet, file }) => new Set([...Object.keys(envVariables(envSet, envName)), ...(file ? fileVariables(file).map((v) => v.name) : [])]));
  // Later wins in a Scope: the first file goes last.
  for (const { envSet, file } of [...files].reverse()) {
    Object.assign(env, envVariables(envSet, envName));
    if (!file) continue;
    fileVars.push(...fileVariables(file));
    headerVars.push(...file.header.variables);
  }
  const partly: Record<string, string[]> = {};
  for (const name of new Set(defines.flatMap((d) => [...d]))) {
    const without = files.flatMap((f, i) => (defines[i].has(name) ? [] : [f.label ?? `file ${i + 1}`]));
    if (without.length) partly[name] = without;
  }
  return { env, fileVars, headerVars, requestVars: [], envName, authConfigurations, partly };
}

interface Entry {
  value: string;
  secret: boolean;
  /** How the hover card says where it's from. */
  source: string;
  /** How autocomplete says it. */
  origin: VarCompletion["source"];
  definition?: Definition;
}

export function makeVarProvider({ env, fileVars, requestVars, globals = {}, preRequestVars = {}, headerVars = [], envName, prompts = [], answers = {}, requestNames = [], exchange, authConfigurations, partly = {} }: Scope): VarProvider {
  // Answered prompts are used as typed, over everything else; unanswered ones are asked when sent.
  const prompted = new Map<string, { value: string; masked: boolean } | null>();
  for (const p of prompts) prompted.set(p.name, Object.hasOwn(answers, p.name) ? { value: answers[p.name], masked: promptMasked(p.name) } : null);

  // The precedence of every variable, as the core's `Scopes::lookup` decides it: later
  // wins. The environment (private over public, over the shared variables), then Global
  // variables, then the file, then the request's own declarations, then what its
  // pre-request script set: Rider's order, measured with ijhttp (#129). An answered
  // prompt wins over all of them (`prompted`, checked first).
  const scope = new Map<string, Entry>();
  for (const [name, e] of Object.entries(env)) {
    const source = e.source === SHARED ? "shared variables" : `environment "${e.source}"`;
    const origin = e.source === SHARED ? "shared" : "environment";
    const definition: Definition = { kind: "env", env: e.source, name, ...(e.dir !== undefined ? { dir: e.dir } : {}) };
    scope.set(name, { value: e.value, secret: e.secret, source, origin, definition });
  }
  for (const [name, value] of Object.entries(globals)) scope.set(name, { value, secret: false, source: "a Global variable, set by a script", origin: "global" });
  for (const v of fileVars) {
    const definition: Definition = { kind: headerVars.includes(v) ? "file" : "request", name: v.name };
    scope.set(v.name, { value: v.value, secret: false, source: "this file", origin: "file", definition });
  }
  for (const v of requestVars) scope.set(v.name, { value: v.value, secret: false, source: "this request", origin: "file", definition: { kind: "request", name: v.name } });
  for (const [name, value] of Object.entries(preRequestVars)) scope.set(name, { value, secret: false, source: "this request's pre-request script", origin: "file" });

  function resolve(text: string): Resolution {
    const undefinedNames = new Set<string>();
    const circular: string[][] = [];
    const asked = new Set<string>();
    let secret = false;
    const walk = (text: string, chain: string[]): string =>
      segments(text)
        .map(({ text: whole, ref: name }) => {
          if (name === undefined) return whole;
          // A `$name` is generated at send time, or (unknown to the core) undefined; never looked up.
          if (isDynamic(name)) return whole;
          if (name.startsWith("$")) {
            undefinedNames.add(name);
            return whole;
          }
          // Read from the Session's exchange by the core when sent; undefined without a `# @name`.
          const requestVar = requestVariable(name);
          if (requestVar) {
            if (!requestNames.includes(requestVar.name)) undefinedNames.add(name);
            return whole;
          }
          const prompt = prompted.get(name);
          if (prompt) {
            secret ||= prompt.masked;
            return prompt.value;
          }
          if (prompt === null) {
            asked.add(name);
            return whole;
          }
          if (chain.includes(name)) {
            const cycle = [...chain, name];
            if (!circular.some((c) => c.join("\0") === cycle.join("\0"))) circular.push(cycle);
            return whole;
          }
          const entry = scope.get(name);
          if (!entry) {
            undefinedNames.add(name);
            return whole;
          }
          secret ||= entry.secret;
          return walk(entry.value, [...chain, name]);
        })
        .join("");
    const value = walk(text, []);
    return { value, undefined: [...undefinedNames].sort(), circular, asked: [...asked].sort(), secret };
  }

  function info(name: string): VarInfo {
    if (isDynamic(name)) return { state: "dyn" };
    if (name.startsWith("$")) return { state: "bad" };
    const requestVar = requestVariable(name);
    if (requestVar)
      return requestNames.includes(requestVar.name) ? { state: "request", source: `the latest exchange of ${requestVar.name}` } : { state: "bad" };
    const prompt = prompted.get(name);
    if (prompt === null) return { state: "prompt", source: "a prompt: asked when sent" };
    if (prompt) return { state: "ok", value: prompt.value, secret: prompt.masked, source: "a prompt, remembered in the Session" };
    const entry = scope.get(name);
    if (!entry) return { state: "bad", source: envName ? undefined : "no environment selected" };
    const r = resolve(`{{${name}}}`);
    if (r.circular.length) return { state: "circular", chain: r.circular[0], source: entry.source, definition: entry.definition };
    const missing = Object.hasOwn(partly, name) ? { missing: partly[name] } : {};
    return { state: "ok", value: r.value, secret: r.secret, source: entry.source, definition: entry.definition, ...missing };
  }

  function completions(): VarCompletion[] {
    // A Prompt variable overrides every other variable of its name, so it takes that name's entry.
    const sources = new Map<string, VarCompletion["source"]>([...scope].map(([name, entry]) => [name, entry.origin]));
    for (const name of prompted.keys()) sources.set(name, "prompt");
    const named = [...sources].map(([name, source]): VarCompletion => {
      const i = info(name);
      if (i.secret) return { name, source, secret: true };
      if (i.state !== "ok") return { name, source };
      return { name, source, preview: shorten(i.value ?? "") };
    });
    // A named request goes on with its path: `{{login.response…}}`.
    const requests = [...new Set(requestNames)].map((name): VarCompletion => ({ name, source: "request" }));
    const dynamic = DYNAMIC_VARIABLES.map(({ name, args, description, required }): VarCompletion => ({
      name,
      source: "dynamic",
      args,
      description,
      ...(required ? { required } : {}),
    }));
    return [...named, ...requests, ...dynamic];
  }

  // What a `{{$auth.…}}` reference can name, where the scope says (`checks.ts` flags the others).
  const auth = authConfigurations ? { envName, names: authConfigurations } : undefined;

  async function pathCompletions(typed: string): Promise<PathCompletion | null> {
    // The name of an Auth configuration, after `$auth.token(`, where the scope says which there are.
    const configuration = authConfigurations ? authNameCompletion(typed, authConfigurations, envName) : null;
    if (configuration) return configuration;
    const dot = typed.indexOf(".");
    const name = dot > 0 ? typed.slice(0, dot) : "";
    if (!name || !requestNames.includes(name)) return null;
    return requestPathCompletion(typed, name, (await exchange?.(name)) ?? null);
  }

  return { resolve, info, completions, pathCompletions, ...(auth ? { auth } : {}) };
}

/**
 * What a value of environment `env` (`SHARED`: a shared variable) in the
 * Environments modal can refer to: that environment over the shared variables as
 * edited in `set`, over `inherited` (below the root, what the folder's requests get
 * from farther folders' files, ADR-0004).
 */
export function envValueProvider(set: EnvironmentSet, inherited: EnvironmentSet | null, env: string): VarProvider {
  const name = env === SHARED ? null : env;
  return makeVarProvider({ env: { ...envVariables(inherited, name), ...envVariables(set, name) }, fileVars: [], requestVars: [], envName: env });
}

const PREVIEW_LENGTH = 40;
const shorten = (value: string) => (value.length > PREVIEW_LENGTH ? value.slice(0, PREVIEW_LENGTH - 1) + "…" : value);

/** The classes of a `{{name}}` mark: `cm-var cm-var-<state>`, plus `cm-var-secret` when a Secret went into its value. */
export function varClass(info: VarInfo): string {
  return `cm-var cm-var-${info.state}${info.secret ? " cm-var-secret" : ""}${info.missing?.length ? " cm-var-partial" : ""}`;
}

/** A run of a variable-aware field's text: plain, or a `{{name}}` reference with its name and mark classes. */
export interface VarSegment {
  text: string;
  name?: string;
  cls?: string;
}

/**
 * The text split into plain runs and `{{name}}` references (as `segments` reads them,
 * like the resolver), marked the way the editor marks them, for rendering a field
 * without an editor.
 */
export function varSegments(text: string, provider: VarProvider | null): VarSegment[] {
  if (!provider) return text ? [{ text }] : [];
  return segments(text).map(({ text, ref }) => (ref === undefined ? { text } : { text, name: ref, cls: varClass(provider.info(ref)) }));
}

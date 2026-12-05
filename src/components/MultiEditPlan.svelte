<script lang="ts" module>
  import { app, type MultiEditScope } from "../lib/store.svelte";
  import { basename, counted, displayName, joinAnd, relativePath } from "../lib/http";
  import { anyAuthConfigurationNames } from "../lib/authReference";
  import { filesScope, makeVarProvider } from "../lib/vars";
  import type { Target } from "../lib/multiEdit";
  import type { SummaryRow } from "./Summary.svelte";

  /** A row of a Multi-request edit's plan: `changes` while its requests will be written as chosen (not those left as they are, or unticked). */
  export type PlanRow = SummaryRow & { changes?: boolean };

  /** The Request files of `targets`, in order, each once. */
  export const targetFiles = (targets: readonly Target[]) => [...new Set(targets.map((t) => t.path))];

  /** What a Multi-request edit on `scope` acts on, as its form's title shows it after the action: "pets.http", "api/ and below", "3 selected requests". */
  export function targetLabel(scope: MultiEditScope, targets: readonly Target[]): string {
    if (scope.kind === "file") return basename(scope.path);
    if (scope.kind === "folder") {
      const folder = app.root ? relativePath(app.root, scope.path).replace(/^\.\/?/, "") : scope.path;
      return folder ? `${folder}/ and below` : "every request";
    }
    if (scope.requests.length === 1 && targets[0]) return displayName(targets[0].request);
    return `${counted(scope.requests.length, "selected request")}`;
  }

  /** "Set on 3 requests": the primary button of a Multi-request edit, naming what it does and to how many; with none, "Nothing to change". */
  export const actionLabel = (action: string, n: number) => (n ? `${action} ${counted(n, "request")}` : "Nothing to change");

  /** The footer's note on an edit across files (Modal's `note`): files are written at once, and there is no undo. Unsaved edits are a Summary row, only when there are some (`unsavedRow`). */
  export const SAVE_NOTE = "Saves immediately · no undo";

  /** "1 request has" / "2 requests have": a plan row's count and verb agree. */
  export const verb = (n: number, one: string, many: string) => (n === 1 ? one : many);

  /** The requests' names, by file in order: what a Summary row's count opens. */
  export function itemsOf(targets: readonly Target[]): { path: string; names: string[] }[] {
    const byFile = new Map<string, string[]>();
    for (const t of targets) byFile.set(t.path, [...(byFile.get(t.path) ?? []), displayName(t.request)]);
    return [...byFile].map(([path, names]) => ({ path, names }));
  }

  /**
   * The Summary row for the files an edit will change that have unsaved edits ("pets.http
   * has unsaved edits: it gets the change and stays unsaved."), or null when none has: an
   * edit across files saves each file at once, except those.
   */
  export function unsavedRow(paths: readonly string[]): SummaryRow | null {
    const dirty = paths.filter((p) => app.isDocDirty(p)).map(basename);
    if (!dirty.length) return null;
    const one = dirty.length === 1;
    return {
      key: "unsaved",
      tone: "info",
      count: joinAnd(dirty),
      text: one ? "has unsaved edits: it gets the change and stays unsaved." : "have unsaved edits: they get the change and stay unsaved.",
    };
  }

  /** The Auth configurations of the env files of `files`, in any environment: for several env files, the union. */
  export const filesConfigurations = (files: readonly string[]) => [...new Set(files.flatMap((path) => anyAuthConfigurationNames(app.envSetFor(path))))];

  /** A Request file as a Multi-request edit's form names it: relative to the workspace. */
  export const fileLabel = (path: string) => (app.root ? relativePath(app.root, path).replace(/^\.\//, "") : path);

  /** What `{{` completes from in a Multi-request edit's form: the variables of every one of `files` (`filesScope`); undefined only where none defines it. */
  export function filesVariables(files: readonly string[]) {
    const scope = filesScope(
      files.map((path) => ({ label: fileLabel(path), envSet: app.envSetFor(path), file: app.docs[path]?.file ?? null })),
      app.envName,
      filesConfigurations(files),
    );
    return makeVarProvider(scope);
  }
</script>

<script lang="ts">
  // The plan of a Multi-request edit (Set authorization…, Set header…), below its form, as
  // a Summary (docs/controls.md): a row per group of requests that isn't empty (`rows`,
  // the form's own, each with its option and the requests' names behind its count), a
  // row for the files with unsaved edits when there are some. No list of files: a row's
  // count opens its requests' names, by file. The total ("7 requests in 3 files will
  // change.") heads it only where several groups will change, to add up: otherwise the
  // one row that changes says it all, its count naming the files where there are several
  // ("5 requests in 3 files"), and the primary button repeats the count. The form leaves
  // it out until there is a plan to show (no header name, no Auth configuration picked yet).
  import Summary from "./Summary.svelte";

  interface Props {
    /** Every request the edit is aimed at. */
    targets: readonly Target[];
    /** The requests it will write, as chosen. */
    chosen: readonly Target[];
    /** The groups, empty ones left out. */
    rows: readonly PlanRow[];
  }
  let { targets, chosen, rows }: Props = $props();

  const files = $derived(targetFiles(targets));
  /** The files that will change, in Explorer order, with how many requests in each. */
  const changes = $derived(
    files.flatMap((path) => {
      const n = chosen.filter((t) => t.path === path).length;
      return n ? [{ path, detail: counted(n, "request") }] : [];
    }),
  );
  const heading = $derived.by(() => {
    if (rows.filter((r) => r.changes).length < 2) return null;
    const into = changes.length === 1 ? basename(changes[0].path) : counted(changes.length, "file");
    return `${counted(chosen.length, "request")} in ${into} will change.`;
  });
  /** Without a heading, the row that changes says how many files it spans, where that is several: "5 requests in 3 files". */
  const shown = $derived(heading ? rows : rows.map((r) => (r.changes && (r.items?.length ?? 0) > 1 ? { ...r, count: `${r.count} in ${counted(r.items!.length, "file")}` } : r)));
  const unsaved = $derived(unsavedRow(changes.map((c) => c.path)));
</script>

<Summary {heading} tone={!chosen.length ? "muted" : undefined} rows={unsaved ? [...shown, unsaved] : shown} label="What will change" rowsLabel="Requests" />

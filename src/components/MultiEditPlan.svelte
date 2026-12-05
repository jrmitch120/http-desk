<script lang="ts" module>
  import { app, type MultiEditScope } from "../lib/store.svelte";
  import { basename, counted, relativePath } from "../lib/http";
  import { anyAuthConfigurationNames } from "../lib/authReference";
  import { filesScope, makeVarProvider } from "../lib/vars";
  import type { Target } from "../lib/multiEdit";

  /** The Request files of `targets`, in order, each once. */
  export const targetFiles = (targets: readonly Target[]) => [...new Set(targets.map((t) => t.path))];

  /** What a Multi-request edit on `scope` is written into, as its form's help line says it. */
  export function aim(scope: MultiEditScope, targets: readonly Target[]): string {
    if (scope.kind === "file") return `every request of ${basename(scope.path)}`;
    if (scope.kind === "folder") return `every request in ${app.root ? relativePath(app.root, scope.path).replace(/^\.\//, "") : scope.path}/ and the folders below it`;
    if (scope.requests.length === 1) return `the request ${targets[0]?.request.name || targets[0]?.request.url || ""}`.trimEnd();
    return `each of the ${counted(scope.requests.length, "request")} selected`;
  }

  /** "Set on 3 requests": the primary button of a Multi-request edit, naming what it does and to how many; with none, "Nothing to change". */
  export const actionLabel = (action: string, n: number) => (n ? `${action} ${counted(n, "request")}` : "Nothing to change");

  /** The save rules and no undo, for the footer of a Multi-request edit's form (Modal's `note`). */
  export const saveNote = (files: readonly string[]) =>
    files.length === 1 ? `Saved at once, unless ${basename(files[0])} has unsaved edits. There is no undo.` : "Each file is saved at once, unless it has unsaved edits. There is no undo.";

  /** "1 request has" / "2 requests have": a plan row's count and verb agree. */
  export const verb = (n: number, one: string, many: string) => (n === 1 ? one : many);

  /** The Auth configurations of the env files of `files`, in any environment: for several env files, the union. */
  export const filesConfigurations = (files: readonly string[]) => [...new Set(files.flatMap((path) => anyAuthConfigurationNames(app.envSetFor(path))))];

  /** What `{{` completes from in a Multi-request edit's form: the variables of every one of `files` (`filesScope`). */
  export function filesVariables(files: readonly string[]) {
    const scope = filesScope(
      files.map((path) => ({ envSet: app.envSetFor(path), file: app.docs[path]?.file ?? null })),
      app.envName,
      filesConfigurations(files),
    );
    return makeVarProvider(scope);
  }
</script>

<script lang="ts">
  // The plan of a Multi-request edit (Set authorization…, Set header…), below its form, as
  // a Summary (docs/controls.md): the total, a row per group of requests that isn't empty
  // (`rows`, the form's own, each with its option), and where the targets span several
  // files the files that will change with how many requests in each. It keeps room for
  // `room` rows and for every file of the targets, so typing moves nothing below it
  // (stable layout); the form's Modal is anchored at the top, so a group that appears
  // past that room grows the window downward. While `blocked` it says why in place of
  // the total, and the rows and files are hidden, their room kept.
  import Summary, { type SummaryRow } from "./Summary.svelte";

  interface Props {
    scope: MultiEditScope;
    /** Every request the edit is aimed at. */
    targets: readonly Target[];
    /** The requests it will write, as chosen. */
    chosen: readonly Target[];
    /** The groups, empty ones left out. */
    rows: readonly SummaryRow[];
    /** How many groups it can show at most, for their room. */
    room: number;
    /** Why nothing can be worked out yet ("Enter a header name."), said in place of the total; null when it can. */
    blocked?: string | null;
  }
  let { scope, targets, chosen, rows, room, blocked = null }: Props = $props();

  const files = $derived(targetFiles(targets));
  /** The files that will change, in Explorer order, with how many requests in each. */
  const changes = $derived(
    files.flatMap((path) => {
      const n = chosen.filter((t) => t.path === path).length;
      return n ? [{ path, detail: counted(n, "request") }] : [];
    }),
  );
  const heading = $derived.by(() => {
    if (blocked) return blocked;
    if (!changes.length) return files.length === 1 ? `Nothing in ${basename(files[0])} will change.` : "Nothing will change.";
    const into = changes.length === 1 ? basename(changes[0].path) : counted(changes.length, "file");
    return `${counted(chosen.length, "request")} in ${into} will change.`;
  });
</script>

<Summary
  {heading}
  tone={blocked || !chosen.length ? "muted" : undefined}
  {rows}
  room={Math.min(room, targets.length)}
  hidden={!!blocked}
  label="What will change"
  rowsLabel="Requests"
  files={files.length < 2 ? null : { files: changes, label: "Files that will change", rows: files.length }}
  noFiles="No file will change."
/>

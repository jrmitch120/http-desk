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
  // The plan of a Multi-request edit (Set authorization…, Set header…), below its form:
  // the form's own lines about what happens to each request (`children`), then how many
  // requests in how many files will change, the files with how many in each (for a
  // folder or a selection), and the save rules with no undo. Every part keeps its place
  // as the choice changes (docs/controls.md "Stable layout"): while `blocked` the lines
  // are hidden, not removed, and the files list keeps room for every file of the targets.
  import type { Snippet } from "svelte";
  import FileCounts from "./FileCounts.svelte";

  interface Props {
    scope: MultiEditScope;
    /** Every request the edit is aimed at. */
    targets: readonly Target[];
    /** The requests it will write, as chosen. */
    chosen: readonly Target[];
    /** Why nothing can be written yet ("Enter a header name."), said in place of the total; null when it can. */
    blocked?: string | null;
    children: Snippet;
  }
  let { scope, targets, chosen, blocked = null, children }: Props = $props();

  const files = $derived(targetFiles(targets));
  /** The files that will change, in Explorer order, with how many requests in each. */
  const changes = $derived(
    files.flatMap((path) => {
      const n = chosen.filter((t) => t.path === path).length;
      return n ? [{ path, detail: counted(n, "request") }] : [];
    }),
  );
  const total = $derived.by(() => {
    if (blocked) return blocked;
    if (!changes.length) return scope.kind === "file" ? `Nothing in ${basename(scope.path)} will change.` : "Nothing will change.";
    const into = changes.length === 1 ? basename(changes[0].path) : counted(changes.length, "file");
    return `${counted(chosen.length, "request")} in ${into} will change.`;
  });
</script>

<div class="plan">
  <div class="lines" class:hidden={!!blocked}>{@render children()}</div>
  <span class="total" role="status">{total}</span>
  {#if scope.kind !== "file"}
    <FileCounts files={blocked ? [] : changes} label="Files that will change" rows={files.length} />
  {/if}
  <span class="help">
    {scope.kind === "file" ? `${basename(scope.path)} is saved at once, unless it has unsaved edits: then it gets the change and stays unsaved.` : "Each file is saved at once, unless it has unsaved edits: then it gets the change and stays unsaved."}
    There is no undo; use version control to go back.
  </span>
</div>

<style>
  .plan,
  .lines {
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: flex-start;
    font-size: 13px;
    width: 100%;
  }
  .hidden {
    visibility: hidden;
  }
  .lines :global(.help),
  .help {
    font-size: 12px;
    color: var(--muted);
    margin: 0;
  }
  .lines :global(.indent) {
    padding-left: 24px;
  }
  .total {
    font-weight: 600;
    margin-top: 4px;
  }
</style>

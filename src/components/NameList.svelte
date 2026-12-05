<script lang="ts">
  // The names behind a count, shown when its DisclosureButton opens them: one per line,
  // under the path of their file where they come from several files. It scrolls past
  // about eight lines. See docs/controls.md "Summary".
  import { app } from "../lib/store.svelte";
  import { relativePath } from "../lib/http";

  interface Props {
    id: string;
    /** The names, by file (absolute path); the files are named only when there are several. */
    groups: readonly { path: string; names: readonly string[] }[];
    /** The list's accessible name ("Requests"). */
    label: string;
  }
  let { id, groups, label }: Props = $props();

  const where = (path: string) => (app.root ? relativePath(app.root, path).replace(/^\.\//, "") : path);
</script>

<div class="names" {id} role="group" aria-label={label}>
  {#each groups as group (group.path)}
    {#if groups.length > 1}<p class="file mono ellipsis">{where(group.path)}</p>{/if}
    <ul class:under={groups.length > 1}>
      {#each group.names as name, i (i)}<li class="ellipsis">{name}</li>{/each}
    </ul>
  {/each}
</div>

<style>
  .names {
    max-height: calc(8 * 20px + var(--space-2));
    overflow: auto;
    padding-bottom: var(--space-1);
    font-size: 12px;
    line-height: 20px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .under {
    padding-left: var(--space-3);
  }
  .file {
    margin: 0;
    color: var(--muted);
  }
  li {
    color: var(--text-2);
  }
</style>

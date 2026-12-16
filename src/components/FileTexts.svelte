<script lang="ts">
  // A list of files, each with what happens to it and the exact text it gets, shown
  // before anything is written (Add Agent Instructions). Paths are shown relative to
  // the workspace. See docs/controls.md "FileTexts".
  import { app } from "../lib/store.svelte";
  import { workspaceLabel } from "../lib/http";

  interface Props {
    /** The files, in order: each `path` (absolute), what happens to it (`detail`) and the text it gets. */
    files: readonly { path: string; detail: string; text: string }[];
    /** The list's accessible name ("Files"). */
    label: string;
  }
  let { files, label }: Props = $props();
</script>

<ul class="file-texts" aria-label={label}>
  {#each files as file (file.path)}
    <li>
      <div class="file"><span class="mono name">{workspaceLabel(app.root, file.path)}</span> <span class="detail" aria-hidden="true">·</span> <span class="detail">{file.detail}</span></div>
      <pre class="selectable mono">{file.text}</pre>
    </li>
  {/each}
</ul>

<style>
  .file-texts {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .file {
    font-size: 12px;
  }
  .name {
    color: var(--text);
  }
  .detail {
    color: var(--muted);
  }
  pre {
    margin: var(--space-1) 0 0;
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 12px;
    max-height: 30vh;
    overflow: auto;
    /* The file's own characters: JetBrains Mono's ligatures would draw `<!--` and `-->`
       as arrows. As in the code editor (src/lib/codemirror/setup.ts). */
    font-variant-ligatures: none;
    font-feature-settings: "calt" 0, "liga" 0;
  }
</style>

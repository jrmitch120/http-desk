<!--
  A row of the Session, Terminal and Problems previews (PanelPreview.svelte), in a
  `role="list"`: its text, with an optional number before it, a muted second line, and
  what follows at the right end, a muted word (`state`) or a badge (`children`).
-->
<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    text: string;
    /** In the monospace font: a name from a file. */
    mono?: boolean;
    number?: number;
    /** A second line, muted. */
    note?: string;
    state?: string;
    children?: Snippet;
  }
  let { text, mono = false, number, note, state, children }: Props = $props();
</script>

<div class="line" class:tall={note} role="listitem">
  {#if number !== undefined}<span class="number">{number}</span>{/if}
  <span class="text" class:mono>{text}{#if note}<small>{note}</small>{/if}</span>
  {#if state}<span class="state">{state}</span>{/if}
  {@render children?.()}
</div>

<style>
  .line {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 28px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    color: var(--text);
  }
  .tall {
    padding-block: 5px;
  }
  .text {
    flex: 1;
    min-width: 0;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .number,
  .state,
  small {
    color: var(--muted);
    font-size: 11px;
  }
  .state {
    flex: none;
  }
  small {
    display: block;
  }
</style>

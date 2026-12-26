<!--
  A row of the Session, Terminal and Problems Panel previews (PanelPreview.svelte), in a
  `role="list"`: a button with its text, an optional number before it, a muted second line,
  and what follows at the right end, a muted word (`end`, after an optional icon) or a badge
  (`children`). `label` is its accessible name: what it shows, then what a click does
  ("createPet 201: Open Session panel"). It is a button in a card, not a row of a list
  (docs/controls.md, Panel preview): it looks like one, and each is a Tab stop.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";

  interface Props {
    text: string;
    label: string;
    onclick: () => void;
    /** In the monospace font: a name from a file. */
    mono?: boolean;
    number?: number;
    /** A second line, muted. */
    note?: string;
    end?: string;
    icon?: string;
    children?: Snippet;
  }
  let { text, label, onclick, mono = false, number, note, end, icon, children }: Props = $props();
</script>

<div role="listitem">
  <button class="line" class:tall={note} aria-label={label} {onclick}>
    {#if number !== undefined}<span class="number">{number}</span>{/if}
    <span class="text" class:mono>{text}{#if note}<small>{note}</small>{/if}</span>
    {#if end}<span class="end">{#if icon}<Icon name={icon} size={12} />{/if}{end}</span>{/if}
    {@render children?.()}
  </button>
</div>

<style>
  .line {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    min-height: 28px;
    padding: 0 var(--space-2);
    border: none;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .line:hover {
    background: var(--hover);
  }
  :global(:root[data-focus-marks]) .line:focus {
    outline: var(--focus-ring);
    outline-offset: var(--focus-ring-inset);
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
  .end,
  small {
    color: var(--muted);
    font-size: 11px;
  }
  .end {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }
  .line:hover .end {
    color: var(--text);
  }
  small {
    display: block;
  }
</style>

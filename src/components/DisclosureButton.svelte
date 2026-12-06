<script lang="ts">
  // A button that shows or hides the part it controls (`aria-expanded`, `aria-controls`),
  // with a chevron before its label: right while hidden, down while shown. Inline, so it
  // can start a line of text (a Summary row's count, a FileCounts file), and the whole of
  // that line is its click target: the line is a `.disclosure-row` (app.css), which gets
  // the list rows' hover fill and, focused, their ring. See docs/controls.md
  // "DisclosureButton".
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";

  interface Props {
    expanded: boolean;
    /** The id of the part it shows. */
    controls: string;
    ontoggle: (expanded: boolean) => void;
    /** Accessible name, when the label alone doesn't say what it shows ("Requests of api/pets.http"). */
    label?: string;
    children: Snippet;
  }
  let { expanded, controls, ontoggle, label, children }: Props = $props();
</script>

<button type="button" class="disclosure" aria-expanded={expanded} aria-controls={controls} aria-label={label} onclick={() => ontoggle(!expanded)}><Icon name={expanded ? "chevron-down" : "chevron-right"} size={12} />{@render children()}</button>

<style>
  .disclosure {
    display: inline-flex;
    align-items: baseline;
    gap: var(--space-1);
    max-width: 100%;
    min-width: 0;
    padding: 0;
    border: none;
    background: none;
    color: inherit;
    font: inherit;
    line-height: inherit;
    cursor: pointer;
    vertical-align: baseline;
    /* Its ring is the row's (below), drawn only while focus marks are on. */
    outline: none;
  }
  .disclosure :global(svg) {
    flex: none;
    color: var(--muted);
    align-self: center;
  }
  /* Its row (`.disclosure-row`, app.css) is its click target: this covers the row, under
     the row's own controls, and draws the row's focus ring. */
  .disclosure::after {
    content: "";
    position: absolute;
    inset: 0;
  }
  :global(:root[data-focus-marks]) .disclosure:focus::after {
    outline: var(--focus-ring-row);
    outline-offset: var(--focus-ring-row-offset);
  }
</style>

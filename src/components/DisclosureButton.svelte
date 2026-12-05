<script lang="ts">
  // A button that shows or hides the part it controls (`aria-expanded`, `aria-controls`),
  // with a chevron before its label: right while hidden, down while shown. Inline, so it
  // can start a line of text (a Summary row's count, a FileCounts file). See
  // docs/controls.md "DisclosureButton".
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
    margin: 0 0 0 calc(-1 * var(--space-1));
    padding: 0 0 0 var(--space-1);
    border: none;
    border-radius: var(--radius-sm);
    background: none;
    color: inherit;
    font: inherit;
    line-height: inherit;
    cursor: pointer;
    vertical-align: baseline;
  }
  .disclosure :global(svg) {
    flex: none;
    color: var(--muted);
    align-self: center;
  }
  .disclosure:hover {
    background: var(--hover);
  }
  :global(:root[data-focus-marks]) .disclosure:focus {
    outline: var(--focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>

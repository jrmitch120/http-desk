<script module lang="ts">
  export interface ChoiceCard<V extends string = string> {
    value: V;
    label: string;
    /** A line under the label saying what picking it does. */
    description: string;
    /** An Icon name shown before the label. */
    icon?: string;
    /** The card's colour while checked (a CSS colour, e.g. `var(--danger)`): its edge, tint and icon. The accent if left out. */
    tone?: string;
  }
</script>

<script lang="ts" generics="T extends string">
  // Pick one of a few options that each need a line of explanation (an environment's
  // Sending: Standard or Protected). Like SegmentedControl, an ARIA radiogroup with
  // roving focus: Tab reaches the checked card, arrow keys (and Home/End) move and select.
  import Icon from "./Icon.svelte";

  interface Props {
    options: readonly ChoiceCard<T>[];
    value: T;
    onchange: (value: T) => void;
    /** Accessible name of the group. */
    label: string;
  }

  let { options, value, onchange, label }: Props = $props();
  const id = $props.id();

  const buttons: HTMLButtonElement[] = $state([]);
  const tabStop = $derived(Math.max(0, options.findIndex((o) => o.value === value)));
  const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

  function onkeydown(e: KeyboardEvent) {
    const n = options.length;
    if (!n) return;
    const from = options.findIndex((o) => o.value === value);
    let to: number;
    if (e.key in STEP) to = ((((from < 0 ? 0 : from) + STEP[e.key]) % n) + n) % n;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = n - 1;
    else return;
    e.preventDefault();
    buttons[to]?.focus();
    if (options[to].value !== value) onchange(options[to].value);
  }
</script>

<div class="cards" role="radiogroup" aria-label={label} tabindex="-1" {onkeydown}>
  {#each options as o, i (o.value)}
    <button
      type="button"
      role="radio"
      aria-checked={o.value === value}
      tabindex={i === tabStop ? 0 : -1}
      style:--tone={o.tone ?? "var(--accent)"}
      bind:this={buttons[i]}
      aria-labelledby="{id}-{i}"
      aria-describedby="{id}-{i}-d"
      onclick={() => o.value !== value && onchange(o.value)}
    >
      <span class="label" id="{id}-{i}">
        {#if o.icon}<span class="icon"><Icon name={o.icon} size={14} /></span>{/if}{o.label}
      </span>
      <span class="description" id="{id}-{i}-d">{o.description}</span>
    </button>
  {/each}
</div>

<style>
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: var(--space-2);
    max-width: 560px;
  }
  button {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-1);
    padding: var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: none;
    color: var(--text);
    text-align: left;
    cursor: pointer;
  }
  button:hover {
    border-color: var(--border-strong);
  }
  button[aria-checked="true"] {
    border-color: var(--tone);
    box-shadow: inset 0 0 0 1px var(--tone);
    background: color-mix(in srgb, var(--tone) 7%, transparent);
  }
  .label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-weight: 600;
  }
  .icon {
    display: flex;
    color: var(--tone);
  }
  .description {
    font-size: 12px;
    color: var(--muted);
  }
  :global(:root[data-focus-marks]) button:focus {
    outline: var(--focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>

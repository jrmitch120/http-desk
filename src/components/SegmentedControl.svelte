<script module lang="ts">
  export interface SegmentedOption<V extends string = string> {
    value: V;
    label: string;
    /** An Icon name shown before the label. */
    icon?: string;
    /** A number shown after the label (how many items the option holds). Left
     *  out, nothing shows; pass 0 only where "none" is worth saying. */
    count?: number;
    /** A tooltip on the option (a shortcut that picks it). */
    tooltip?: string;
  }
</script>

<script lang="ts" generics="T extends string">
  // Pick one of a few options (ADR 0002). An ARIA radiogroup with roving focus:
  // Tab reaches the checked option, arrow keys (and Home/End) move and select.
  import Icon from "./Icon.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";

  interface Props {
    options: readonly SegmentedOption<T>[];
    value: T;
    onchange: (value: T) => void;
    /** An option clicked (or pressed with Enter or Space), the checked one too; after `onchange`. Arrow keys don't call it. */
    onpick?: (value: T) => void;
    /** Accessible name of the group. */
    label: string;
    /** Shows the choice but doesn't let it change (e.g. while a filter fixes the view). */
    disabled?: boolean;
  }

  let { options, value, onchange, onpick, label, disabled = false }: Props = $props();

  const buttons: HTMLButtonElement[] = $state([]);
  // The one option reachable by Tab: the checked one, or the first if none is.
  const tabStop = $derived(Math.max(0, options.findIndex((o) => o.value === value)));

  const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

  function onkeydown(e: KeyboardEvent) {
    const n = options.length;
    if (!n || disabled) return;
    const from = options.findIndex((o) => o.value === value);
    let to: number;
    if (e.key in STEP) to = (((from < 0 ? 0 : from) + STEP[e.key]) % n + n) % n;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = n - 1;
    else return;
    e.preventDefault();
    buttons[to]?.focus();
    if (options[to].value !== value) onchange(options[to].value);
  }
</script>

<div class="segmented" role="radiogroup" aria-label={label} aria-disabled={disabled || undefined} tabindex="-1" {onkeydown}>
  {#each options as o, i (o.value)}
    <button
      type="button"
      role="radio"
      aria-checked={o.value === value}
      tabindex={i === tabStop ? 0 : -1}
      {disabled}
      bind:this={buttons[i]}
      onclick={() => (o.value !== value && onchange(o.value), onpick?.(o.value))}
      use:tooltip={o.tooltip ?? null}
    >
      {#if o.icon}<Icon name={o.icon} size={13} />{/if}{o.label}
      <!-- The space keeps the name "Headers 4" for screen readers; flex layout drops it visually. -->
      {#if o.count !== undefined}{" "}<span class="count">{o.count}</span>{/if}
    </button>
  {/each}
</div>

<style>
  .segmented {
    display: inline-flex;
    flex-wrap: wrap;
    align-self: flex-start;
    max-width: 100%;
    gap: 2px;
    padding: 2px;
    border-radius: var(--radius);
    background: var(--panel-3);
    border: 1px solid var(--border);
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    height: var(--control-h-sm);
    padding: 0 var(--space-3);
    border: none;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--muted);
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }
  button:hover:not(:disabled) {
    color: var(--text);
  }
  button:disabled {
    cursor: default;
    opacity: 0.55;
  }
  button[aria-checked="true"] {
    background: var(--panel);
    color: var(--text);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  }
  .count {
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: var(--success);
  }
  :global(:root[data-focus-marks]) button:focus {
    outline: var(--focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>

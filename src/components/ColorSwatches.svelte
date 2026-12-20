<script lang="ts">
  // An environment's colour as a row of swatches, "No color" first: an ARIA radiogroup
  // with roving focus, like SegmentedControl. Each swatch's name is its tooltip too.
  import { ENV_COLORS, envColorShade, type EnvColor } from "../lib/envColors";
  import { tooltip } from "../lib/popup/tooltip.svelte";

  interface Props {
    /** The colour picked, or null for none. */
    value: EnvColor | null;
    onchange: (value: EnvColor | null) => void;
    theme: "light" | "dark";
    /** Accessible name of the group. */
    label?: string;
  }

  let { value, onchange, theme, label = "Color" }: Props = $props();

  const options = $derived([
    { value: null, label: "No color", shade: null },
    ...ENV_COLORS.map((c) => ({ value: c.value as EnvColor, label: c.label, shade: envColorShade(c.value, theme) })),
  ]);
  const buttons: HTMLButtonElement[] = $state([]);
  const checkedIndex = $derived(options.findIndex((o) => o.value === value));
  const tabStop = $derived(Math.max(0, checkedIndex));
  const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

  function onkeydown(e: KeyboardEvent) {
    const n = options.length;
    let to: number;
    if (e.key in STEP) to = ((((checkedIndex < 0 ? 0 : checkedIndex) + STEP[e.key]) % n) + n) % n;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = n - 1;
    else return;
    e.preventDefault();
    buttons[to]?.focus();
    if (options[to].value !== value) onchange(options[to].value);
  }
</script>

<div class="swatches" role="radiogroup" aria-label={label} tabindex="-1" {onkeydown}>
  {#each options as o, i (o.label)}
    <button
      type="button"
      role="radio"
      class="swatch"
      class:none={o.shade === null}
      aria-checked={o.value === value}
      aria-label={o.label}
      tabindex={i === tabStop ? 0 : -1}
      style:--swatch={o.shade}
      bind:this={buttons[i]}
      use:tooltip
      onclick={() => o.value !== value && onchange(o.value)}
    ></button>
  {/each}
</div>

<style>
  .swatches {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px;
    margin: -4px;
  }
  .swatch {
    width: 20px;
    height: 20px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: var(--swatch);
    cursor: pointer;
  }
  /* No color: an empty circle, struck through. */
  .swatch.none {
    background: linear-gradient(135deg, transparent calc(50% - 0.75px), var(--muted) calc(50% - 0.75px), var(--muted) calc(50% + 0.75px), transparent calc(50% + 0.75px));
    box-shadow: inset 0 0 0 1.5px var(--muted);
  }
  /* The checked ring is a shadow, not an outline, so the focus ring can show with it. */
  .swatch[aria-checked="true"] {
    box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--text);
  }
  .swatch.none[aria-checked="true"] {
    box-shadow: inset 0 0 0 1.5px var(--muted), 0 0 0 2px var(--bg), 0 0 0 4px var(--text);
  }
  :global(:root[data-focus-marks]) .swatch:focus {
    outline: var(--focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>

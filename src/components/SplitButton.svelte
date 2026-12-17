<script lang="ts">
  // A dialog's primary action with a ▾ joined to it that opens a menu of how it's done (the
  // Ask agent popover's "Ask Claude Code ▾": which agent). One control, the footer's one
  // primary (docs/controls.md "Buttons"). Its label is a SizedLabel, so a pick that renames
  // the action moves nothing (docs/controls.md "Stable layout"). The ▾ is a menu button:
  // `onmenu` shows the menu anchored on it; a second click closes it.
  import { menu } from "../lib/menu.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import Icon from "./Icon.svelte";
  import SizedLabel from "./SizedLabel.svelte";

  interface Props {
    /** The action's label ("Ask Claude Code"). */
    text: string;
    /** Every other label it can show. */
    widest: readonly string[];
    onclick: () => void;
    /** The ▾'s name and tooltip ("Choose the agent"). */
    menuLabel: string;
    /** Shows the menu, anchored on the ▾ (`menu.show(e, items, { anchor })`). */
    onmenu: (e: MouseEvent, anchor: HTMLButtonElement) => void;
  }
  let { text, widest, onclick, menuLabel, onmenu }: Props = $props();
  let chevron = $state<HTMLButtonElement>();

  function toggleMenu(e: MouseEvent) {
    if (menu.isOpenFrom(chevron)) return menu.close(false);
    if (chevron) onmenu(e, chevron);
  }
</script>

<span class="split">
  <button class="btn primary action" {onclick}><SizedLabel {text} {widest} /></button>
  <button
    bind:this={chevron}
    class="btn primary chevron"
    aria-label={menuLabel}
    aria-haspopup="menu"
    aria-expanded={menu.isOpenFrom(chevron)}
    use:tooltip={menuLabel}
    onclick={toggleMenu}><Icon name="chevron-down" size={14} /></button
  >
</span>

<style>
  .split {
    display: inline-flex;
  }
  .action {
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }
  /* Joined to the action: a hairline of the text colour on the accent between the two. */
  .chevron {
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
    border-left-color: color-mix(in srgb, var(--on-accent) 35%, var(--accent));
    padding-inline: var(--space-2);
  }
</style>

<!--
  A Panel preview (GLOSSARY): the card above its slot in the bottom bar.
  This is what every Panel preview shares: its place and look, the panel's name with a short
  state (`status`), and the bottom row with Open panel at its right end, then the button that
  opens it as a Filled panel (none while a panel already fills the content area). A panel's own
  component (SessionPreview and so on) gives the contents, and may give `actions`: its
  buttons, at the row's left end. When it shows and closes is `panelPreview`
  (src/lib/panelPreview.svelte.ts); an action that goes somewhere calls `panelPreview.close()` first,
  and one that opens the panel `panelPreview.openPanel()`.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { PANEL } from "../lib/panels";
  import { panelPreview } from "../lib/panelPreview.svelte";
  import { popup } from "../lib/popup/popup";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import { app, type PanelId } from "../lib/store.svelte";
  import Icon from "./Icon.svelte";

  interface Props {
    id: PanelId;
    /** Its state in a few characters, at the top right. */
    status?: string;
    children: Snippet;
    actions?: Snippet;
  }
  let { id, status = "", children, actions }: Props = $props();

  const label = $derived(PANEL[id].label);

  // The slot it opened from: another slot's preview is another card.
  const slot = panelPreview.shown!.slot;

  function register(card: HTMLElement) {
    panelPreview.card = card;
    return { destroy: () => panelPreview.card === card && (panelPreview.card = null) };
  }

  function openFilled() {
    panelPreview.openPanel(id);
    app.panelFilled = true;
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_no_noninteractive_element_interactions: its buttons are the controls; this follows the pointer and Tab. -->
<div
  class="popup-surface panel-preview"
  role="group"
  aria-label="{label} preview"
  use:popup={{ anchor: slot, gap: 6, onclose: () => panelPreview.close() }}
  use:register
  onpointerenter={() => panelPreview.stay()}
  onpointerleave={(e) => panelPreview.leave(e)}
  onfocusout={(e) => panelPreview.focusLeft(e)}
  onkeydown={(e) => panelPreview.tab(e)}
>
  <div class="head"><strong>{label}</strong><span class="muted">{status}</span></div>
  <div class="contents">{@render children()}</div>
  <div class="foot">
    {@render actions?.()}
    <button class="btn small ghost open" onclick={() => panelPreview.openPanel(id)}>Open panel</button>
    {#if !app.panelFilled}
      <button class="icon-btn" aria-label="Open panel at full size" use:tooltip onclick={openFilled}><Icon name="fill" size={14} /></button>
    {/if}
  </div>
</div>

<style>
  .panel-preview {
    --popup-radius: 10px;
    --popup-shadow: 0 14px 40px rgb(0 0 0 / 0.35);
    width: 370px;
    max-width: calc(100vw - var(--space-3));
    padding: 10px 14px var(--space-3);
    animation: rise 0.14s ease-out;
  }
  /* The gap to the slot is part of the card, so the pointer never leaves on its way in. */
  .panel-preview::after {
    content: "";
    position: absolute;
    inset: 100% 0 auto;
    height: 7px;
  }
  .head {
    display: flex;
    justify-content: space-between;
    margin-bottom: 6px;
    font-size: 12.5px;
  }
  /* Rows are 8 px wider than the text around them at each side, for their hover background. */
  .contents {
    max-height: calc(100vh - 140px);
    margin: 0 calc(-1 * var(--space-2));
    overflow-y: auto;
    font-size: 12px;
  }
  /* What the panel is for, while it is empty. */
  .contents :global(.about) {
    margin: 0;
    padding: 0 var(--space-2);
    line-height: 1.5;
    color: var(--text-2);
  }
  .foot {
    display: flex;
    gap: 6px;
    margin-top: 10px;
  }
  .open {
    margin-left: auto;
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .panel-preview {
      animation: none;
    }
  }
</style>

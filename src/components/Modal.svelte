<script lang="ts">
  import { onDestroy, type Snippet } from "svelte";
  import Icon from "./Icon.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import { returnFocus, trackModal } from "../lib/modal.svelte";
  import { matchesShortcut, plainEnter } from "../lib/platform";

  interface Props {
    title: string;
    /**
     * What the dialog acts on, shown after the title ("Set header · api/ and below") and
     * read out as the dialog's description; the title alone stays its name.
     */
    target?: string;
    /** What the header shows in place of `title`, which still names the dialog. */
    heading?: Snippet;
    onclose: () => void;
    width?: string;
    /** `form`: the one width of the forms that edit across files (`--modal-w-form`); wins over `width`. */
    size?: "form";
    height?: string;
    children: Snippet;
    footer?: Snippet;
    /** A short muted line at the footer's start, beside the buttons it qualifies ("No undo"). */
    note?: string;
    /**
     * `top` holds the window's top edge in place, so what appears below a control as the
     * user chooses or types grows the window downward and moves nothing above it (the
     * Multi-request edits' and renames' forms, whose summary changes with the choice).
     * `center` (the default) keeps it centred.
     */
    anchor?: "center" | "top";
    /**
     * The form's primary action: ⌘Enter / Ctrl+Enter anywhere in it, and Enter in a text
     * field that didn't take the key itself (a suggestion list's pick), call it. It
     * checks for itself whether it can apply.
     */
    onsubmit?: () => void;
    /**
     * Called as it closes, for a form whose action opened something to work on next (the
     * OpenAPI import's opened request): it moves focus there and returns true, so focus
     * doesn't go back to the button that opened the form. Returning false, or unset, focus
     * returns to where it was.
     */
    focusOnClose?: () => boolean;
  }
  let { title, target, heading, onclose, width = "560px", size, height, children, footer, note, anchor = "center", onsubmit, focusOnClose }: Props = $props();
  const targetId = $props.id();

  let box: HTMLDivElement | undefined = $state();

  // App commands don't run, and are greyed out in the native menu, while it's open.
  $effect(trackModal);

  // Focus goes back to where it was when the modal opened, or to the stand-in of an
  // element that has left the page meanwhile (`handFocusOver`); or where `focusOnClose` says.
  const returnTo = document.activeElement;
  onDestroy(() => {
    if (!focusOnClose?.()) returnFocus(returnTo);
  });

  /**
   * Blurs a focused field inside the modal before closing, so a field that
   * applies on blur (NumberField) keeps what was typed. WebKit
   * fires no blur when the focused element is removed with the modal.
   */
  function close() {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && box?.contains(focused)) focused.blur();
    onclose();
  }

  const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [contenteditable="true"], [tabindex]';

  const topmost = () => {
    const modals = document.querySelectorAll('[aria-modal="true"]');
    return !!box && modals[modals.length - 1] === box;
  };

  /**
   * ⌘Enter / Ctrl+Enter applies the form (`onsubmit`), wherever focus is: caught on the
   * way down, before a field or the app's shortcuts (⌘Enter sends) can take it.
   */
  function submitShortcut(e: KeyboardEvent) {
    if (!onsubmit || e.isComposing || !matchesShortcut(e, { mod: true, key: "Enter" }) || !topmost()) return;
    e.preventDefault();
    e.stopPropagation();
    onsubmit();
  }

  /** Enter in a text field of the form applies it (`onsubmit`), unless the field took the key itself (a suggestion list's pick). */
  function submitKey(e: KeyboardEvent) {
    if (!onsubmit || !plainEnter(e) || e.shiftKey || e.altKey || e.defaultPrevented || e.isComposing || !topmost()) return;
    const field = box!.contains(e.target as Node) && (e.target instanceof HTMLInputElement || (e.target instanceof HTMLElement && e.target.isContentEditable));
    if (!field) return;
    e.preventDefault();
    onsubmit();
  }

  /** Keeps Tab / Shift+Tab cycling inside the topmost modal. */
  function trapTab(e: KeyboardEvent) {
    if (e.key !== "Tab" || e.defaultPrevented || !box) return;
    const modals = document.querySelectorAll('[aria-modal="true"]');
    if (modals[modals.length - 1] !== box) return;
    // Tab stops only: roving widgets (SegmentedControl, grids) hold tabindex=-1 buttons.
    const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const inside = box.contains(document.activeElement);
    if (e.shiftKey && (!inside || document.activeElement === first)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
      e.preventDefault();
      first.focus();
    }
  }
</script>

<svelte:window
  onkeydowncapture={submitShortcut}
  onkeydown={(e) => {
    // Not when a field in the modal took the Escape (e.g. to close its autocomplete list),
    // nor when another modal is over this one (a form opened from it): that one closes.
    if (e.key === "Escape") {
      if (!(e.defaultPrevented && box?.contains(e.target as Node)) && topmost()) close();
    }
    else if (e.key === "Enter") submitKey(e);
    else trapTab(e);
  }}
/>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="backdrop" class:top={anchor === "top"} onmousedown={(e) => e.target === e.currentTarget && close()}>
  <div class="modal" bind:this={box} style:width={size ? `var(--modal-w-${size})` : width} style:height role="dialog" aria-modal="true" aria-label={title} aria-describedby={target ? targetId : undefined}>
    <header>
      <h2>{#if heading}{@render heading()}{:else}{title}{#if target}{" "}<span class="target" aria-hidden="true">·</span>{" "}<span class="target" id={targetId}>{target}</span>{/if}{/if}</h2>
      <button class="icon-btn" onclick={close} aria-label="Close" use:tooltip><Icon name="x" /></button>
    </header>
    <div class="content">{@render children()}</div>
    {#if footer}<footer>{#if note}<span class="note">{note}</span>{/if}{@render footer()}</footer>{/if}
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 100;
    animation: fade 0.12s ease-out;
  }
  .backdrop.top {
    align-items: flex-start;
    padding-top: 12vh;
  }
  .top .modal {
    max-height: calc(88vh - 24px);
  }
  .modal {
    max-width: calc(100vw - 48px);
    max-height: calc(100vh - 48px);
    background: var(--panel);
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    box-shadow: var(--shadow);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    animation: pop 0.14s ease-out;
  }
  /* The ✕ stays in the top corner, centred on the title's first line, however many lines a
     heading takes (the Ask agent popover's wrapping request name). */
  header {
    display: flex;
    align-items: flex-start;
    padding: 12px 14px 12px 18px;
    border-bottom: 1px solid var(--border);
    flex: none;
  }
  h2 {
    font-size: 14px;
    font-weight: 600;
    line-height: var(--control-h-icon);
    margin: 0;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .target {
    font-weight: 400;
    color: var(--muted);
  }
  .content {
    flex: 1;
    overflow: auto;
    min-height: 0;
  }
  footer {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
    border-top: 1px solid var(--border);
    flex: none;
  }
  .note {
    margin-right: auto;
    min-width: 0;
    padding-right: var(--space-2);
    font-size: 12px;
    line-height: 16px;
    color: var(--muted);
  }
  @keyframes fade {
    from { opacity: 0; }
  }
  @keyframes pop {
    from { transform: scale(0.97); opacity: 0; }
  }
</style>

<script lang="ts">
  import { app } from "../lib/store.svelte";
  import Icon from "./Icon.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import { openModals } from "../lib/modal.svelte";
  import { untrack } from "svelte";

  // A toast stays while hovered or while text in it is selected.
  const hovered = new Set<string>();
  const selected = new Set<string>();
  const sync = (id: string) => app.holdToast(id, hovered.has(id) || selected.has(id));
  const dismiss = (id: string) => (app.toasts = app.toasts.filter((x) => x.id !== id));

  function hover(id: string, on: boolean) {
    if (on) hovered.add(id);
    else hovered.delete(id);
    sync(id);
  }

  // Toasts never cover an open modal's footer (docs/controls.md "Toasts"): a modal that
  // opens clears the success and info toasts shown before it (they report what came
  // before it; errors and warnings stay), and while one is open the stack sits above the
  // topmost modal's footer, where its buttons are, when it would overlap it.
  const BOTTOM = 36;
  const RIGHT = 16;
  const WIDTH = 440;
  let lift = $state<number | null>(null);
  let modals = 0;
  $effect(() => {
    const n = openModals();
    const opened = n > modals;
    modals = n;
    if (opened) untrack(() => (app.toasts = app.toasts.filter((t) => t.kind === "error" || t.kind === "warning")));
    if (!n) {
      lift = null;
      return;
    }
    const all = document.querySelectorAll<HTMLElement>('[aria-modal="true"]');
    const box = all[all.length - 1];
    if (!box) return;
    const measure = () => {
      const footer = box.querySelector(":scope > footer");
      const r = footer?.getBoundingClientRect();
      const overlaps = !!r && r.right > window.innerWidth - RIGHT - WIDTH && r.bottom > window.innerHeight - BOTTOM - 1;
      lift = overlaps ? Math.max(BOTTOM, window.innerHeight - r!.top + 12) : null;
    };
    measure();
    // Again once the modal's opening animation (a scale) is over, as it grows, and with the window.
    const resized = new ResizeObserver(measure);
    resized.observe(box);
    box.addEventListener("animationend", measure);
    window.addEventListener("resize", measure);
    return () => {
      resized.disconnect();
      box.removeEventListener("animationend", measure);
      window.removeEventListener("resize", measure);
    };
  });

  function onSelectionChange() {
    const sel = document.getSelection();
    for (const el of document.querySelectorAll<HTMLElement>(".toast[data-id]")) {
      const id = el.dataset.id!;
      const inside = !!sel && !sel.isCollapsed && (el.contains(sel.anchorNode) || el.contains(sel.focusNode));
      if (inside === selected.has(id)) continue;
      if (inside) selected.add(id);
      else selected.delete(id);
      sync(id);
    }
  }
</script>

<svelte:document onselectionchange={onSelectionChange} />

<div class="toasts" style:bottom={lift === null ? undefined : `${lift}px`}>
  {#each app.toasts as t (t.id)}
    <div
      class="toast {t.kind}"
      data-id={t.id}
      role={t.kind === "error" ? "alert" : "status"}
      onmouseenter={() => hover(t.id, true)}
      onmouseleave={() => hover(t.id, false)}
    >
      <Icon name={t.kind === "error" || t.kind === "warning" ? "alert" : "check"} />
      <span class="selectable">{t.message}</span>
      {#if t.action}
        <button class="btn small action" onclick={() => (t.action!.run(), dismiss(t.id))}>{t.action.label}</button>
      {/if}
      <button class="icon-btn" aria-label="Dismiss" use:tooltip onclick={() => dismiss(t.id)}>
        <Icon name="x" size={14} />
      </button>
    </div>
  {/each}
</div>

<style>
  .toasts {
    position: fixed;
    right: 16px;
    bottom: 36px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    z-index: 200;
    max-width: 440px;
  }
  .toast {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    padding: 10px 8px 10px 12px;
    border-radius: 8px;
    background: var(--panel-2);
    border: 1px solid var(--border-strong);
    box-shadow: var(--shadow);
    line-height: 1.45;
    /* The first line's height: the Dismiss button's. The icon and the text's first line are
       centred in it, so a one-line toast's icon, text and ✕ share one centre, and a longer
       message keeps its icon beside its first line. */
    --row: var(--control-h-icon);
    animation: slide 0.16s ease-out;
    word-break: break-word;
  }
  .toast span {
    flex: 1;
    padding-top: calc((var(--row) - 1.45em) / 2);
  }
  .toast > :global(svg) {
    flex: none;
    margin-top: calc((var(--row) - 16px) / 2);
  }
  .toast .action {
    flex: none;
    align-self: center;
  }
  .toast.error { border-left: 3px solid var(--danger); }
  /* The leading icon only (a child of the toast), not Dismiss's. */
  .toast.error > :global(svg) { color: var(--danger); }
  .toast.success { border-left: 3px solid var(--success); }
  .toast.success > :global(svg), .toast.info > :global(svg) { color: var(--success); }
  .toast.info { border-left: 3px solid var(--info); }
  /* Something to act on, not a failure (an import's warnings). */
  .toast.warning { border-left: 3px solid var(--warning); }
  .toast.warning > :global(svg) { color: var(--warning); }
  @keyframes slide {
    from { transform: translateY(8px); opacity: 0; }
  }
</style>

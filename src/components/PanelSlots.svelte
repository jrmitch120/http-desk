<!--
  The panels' slots, at the left end of the bottom bar (BottomBar.svelte): Session,
  Runner, Terminal and Problems, always there, before any Run and with no Terminal too.
  Each is a pressed toggle that shows or hides its panel, with the panel's state after
  its name: the Runner's compact text, how many Terminals there are, the Problems count.
  The open panel's slot has an accent edge and background.

  Pointing at a slot, or focusing it from the keyboard, shows its panel's preview above it
  (GLOSSARY "Panel preview"; `panelPreview`, src/lib/panelPreview.svelte.ts), but for the
  open panel's. It has no tooltip.

  Its accessible name says the panel, its state in words and its shortcut.
  Its width is that of its widest text (`data-widest`, laid out invisibly under the shown
  text), so nothing in the bar moves as a state changes; longer text is cut off.
-->
<script lang="ts">
  import { onDestroy, untrack, type Component } from "svelte";
  import { app, type PanelId } from "../lib/store.svelte";
  import { runCommand, shortcutHint } from "../lib/commands";
  import { panelPreview } from "../lib/panelPreview.svelte";
  import { shownProblemCount } from "../lib/problemCount";
  import { runSummary } from "../lib/runSummary";
  import { terminalSummary } from "../lib/terminalSummary";
  import Icon from "./Icon.svelte";
  import ProblemsPreview from "./ProblemsPreview.svelte";
  import RunnerPreview from "./RunnerPreview.svelte";
  import SessionPreview from "./SessionPreview.svelte";
  import TerminalPreview from "./TerminalPreview.svelte";

  // The Runner's: the current Run, until the next, Clear in the Runner panel, or another workspace.
  const run = $derived(app.runner);
  const summary = $derived(run && runSummary(run.items, run.running));
  // Once an ended Run's results have been seen in the Runner panel (shown after it
  // ended, or open as it ended), they are muted until the next Run. In memory.
  let seenRun = $state("");
  $effect(() => {
    if (run && !run.running && app.panel === "runner") seenRun = run.runId;
  });
  const runSeen = $derived(!!run && !run.running && seenRun === run.runId);

  // The Terminal's tells of every Terminal, from what each last said it runs: the Terminals
  // keep that current themselves, hidden ones too (`Terminals.watch`, src/lib/terminals.svelte.ts).
  const terminals = $derived(terminalSummary(app.terminals.list.map((t) => t.program)));

  // The settled count, so it doesn't flicker while you type.
  const problems = $derived(app.problems.count);

  interface Slot {
    id: PanelId;
    label: string;
    icon: string;
    /** Its widest text. */
    widest: string;
    /** What follows the name in the slot, when there's something to tell. (The Runner's is in the markup, in parts.) */
    state?: string;
    /** The state in words. */
    says: string;
    /** `live`: something at work or to look at, in the text colour. */
    tone?: "live" | "warning" | false;
  }
  const slots = $derived<Slot[]>([
    { id: "session", label: "Session", icon: "session", widest: "Session", says: "variables, cookies and tokens kept between sends" },
    { id: "runner", label: "Runner", icon: "play", widest: "Runner ■ 99/99 ✕ 99", says: summary?.text ?? "no run yet", tone: !!run && !runSeen && "live" },
    {
      id: "terminal",
      label: "Terminal",
      icon: "terminal",
      widest: "Terminal 99",
      state: app.terminals.list.length ? String(app.terminals.list.length) : undefined,
      says: terminals?.text ?? "opens a shell in the workspace folder",
      tone: !!terminals?.running && "live",
    },
    {
      id: "problems",
      label: "Problems",
      icon: "alert",
      widest: "Problems 99+",
      state: problems ? shownProblemCount(problems) : undefined,
      says: problems ? `${problems} in the workspace` : "none",
      tone: problems > 0 && "warning",
    },
  ]);

  function name({ id, label, says }: Slot): string {
    const keys = shortcutHint(`toggle-${id}`);
    return `${label}: ${says}${keys ? ` (${keys})` : ""}`;
  }

  // A click on the open panel's slot hides it wherever focus is. (Its command, e.g. ⌘⇧M,
  // hides it only with focus in it, else focuses it.)
  function toggle(id: PanelId) {
    if (app.panel === id) app.hidePanel(id);
    else runCommand(`toggle-${id}`);
  }

  const PREVIEWS: Record<PanelId, Component> = { session: SessionPreview, runner: RunnerPreview, terminal: TerminalPreview, problems: ProblemsPreview };
  const Preview = $derived(panelPreview.shown && PREVIEWS[panelPreview.shown.id]);

  function click(e: MouseEvent & { currentTarget: HTMLElement }, id: PanelId) {
    // A finger can't point: its first tap shows the preview, which has Open panel.
    const tapped = e instanceof PointerEvent && e.pointerType === "touch";
    if (tapped && app.panel !== id && panelPreview.shown?.id !== id) return panelPreview.show(id, e.currentTarget);
    panelPreview.close();
    toggle(id);
  }

  // Its panel opened another way (a shortcut, the menu).
  $effect(() => {
    if (panelPreview.shown && panelPreview.shown.id === app.panel) panelPreview.close();
  });
  // A modal opened over it: only a Run's up-front dialog gives it back.
  $effect(() => {
    if (panelPreview.shown && panelPreview.behindModal && !untrack(() => app.runWaitsOn())) panelPreview.close();
  });
  onDestroy(() => panelPreview.close());
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions: the slots are the controls; this follows the pointer and focus between them and the preview. -->
<div
  class="panel-slots"
  role="group"
  aria-label="Panels"
  bind:this={panelPreview.slots}
  onpointerenter={() => panelPreview.stay()}
  onpointerleave={(e) => panelPreview.leave(e)}
  onfocusout={(e) => panelPreview.focusLeft(e)}
>
  {#each slots as slot (slot.id)}
    <button
      class="panel-slot {slot.tone || ''}"
      class:open={app.panel === slot.id}
      class:previewed={panelPreview.shown?.id === slot.id}
      aria-label={name(slot)}
      aria-pressed={app.panel === slot.id}
      onpointerenter={(e) => e.pointerType !== "touch" && panelPreview.point(slot.id, e.currentTarget)}
      onfocus={(e) => panelPreview.focused(slot.id, e.currentTarget)}
      onkeydown={(e) => panelPreview.tab(e)}
      onclick={(e) => click(e, slot.id)}
    >
      <Icon name={slot.icon} size={12} />
      <span class="text" data-widest={slot.widest}>
        <span class="shown">
          {slot.label}
          {#if slot.id === "runner" && summary}
            <span class="result" class:seen={runSeen}>{summary.compact.label}</span>
            {#if summary.compact.failed}<span class="failed-count">{summary.compact.failed}</span>{/if}
          {:else if slot.state}{slot.state}{/if}
        </span>
      </span>
      {#if slot.id === "runner" && summary}
        <span class="run-line" class:seen={runSeen} aria-hidden="true">
          <span class="passed" style:width="{summary.passedShare * 100}%"></span>
          <span class="failed" style:width="{summary.failedShare * 100}%"></span>
          <span class="sending" style:width="{summary.sendingShare * 100}%"></span>
        </span>
      {/if}
    </button>
  {/each}
</div>
{#if Preview && !panelPreview.behindModal}<Preview />{/if}

<style>
  .panel-slots {
    display: flex;
    flex: none;
    height: 100%;
    padding-right: var(--space-2);
    border-right: 1px solid var(--border);
  }
  .panel-slot {
    position: relative;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 0 8px;
    border: none;
    background: none;
    color: var(--text-2);
    font: inherit;
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    cursor: pointer;
  }
  .panel-slot:hover,
  .panel-slot.previewed,
  .panel-slot.open {
    background: var(--hover);
    color: var(--text);
  }
  /* The open panel's: an accent edge along the top. */
  .panel-slot.open::before {
    content: "";
    position: absolute;
    inset: 0 0 auto;
    height: 2px;
    background: var(--accent);
  }
  .panel-slot.live {
    color: var(--text);
  }
  .panel-slot.warning {
    color: var(--warning);
  }
  :global(:root[data-focus-marks]) .panel-slot:focus {
    outline: var(--focus-ring);
    outline-offset: var(--focus-ring-inset);
  }
  /* As wide as its widest text; the shown text lies over it. */
  .text {
    position: relative;
    text-align: left;
  }
  .text::before {
    content: attr(data-widest);
    visibility: hidden;
  }
  .text > .shown {
    position: absolute;
    inset: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .panel-slot:not(:hover, .previewed, .open) .result.seen {
    color: var(--muted);
  }
  .failed-count {
    color: var(--warning);
  }
  /* The Run's progress, 2 px along the slot's bottom edge and as wide as it: finished
     requests (passed in the success colour, then failed in the warning colour) out of all,
     then the request being sent, pulsing slowly. Dimmed once its Run has been seen.
     Nothing else in the bar animates, and nothing does under reduced motion. */
  .run-line {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 2px;
    display: flex;
  }
  .panel-slot:not(:hover, .previewed) .run-line.seen {
    opacity: 0.45;
  }
  .run-line .passed {
    background: var(--success);
  }
  .run-line .failed {
    background: var(--warning);
  }
  .run-line .sending {
    background: var(--text);
    opacity: 0.35;
    animation: run-pulse 1.6s ease-in-out infinite alternate;
  }
  @keyframes run-pulse {
    from {
      opacity: 0.15;
    }
    to {
      opacity: 0.6;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .run-line .sending {
      animation: none;
    }
  }
</style>

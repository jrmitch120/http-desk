<!--
  The panel area below the requests: one panel at a time (`app.panel`), picked
  from a switcher, with a button hiding the area. App.svelte docks it in a
  resizable split. A new panel is a `PanelId`, a line in PANELS and a command
  that shows it (src/lib/commands.ts). A panel's command asks for focus
  (`app.panelFocusWanted`): it goes where the panel's line says (`focus`), else to
  the panel's list (`focusList`), else to the panel's body. Clicking a panel in the
  panel switcher asks for focus too when its line says so (`focusOnClick`: the
  Terminal panel, so its active Terminal takes the keyboard), even if it already
  shows; arrow keys in the switcher leave focus there. The header's button, or a double-click
  on its empty part, makes the panel a Filled panel and restores it (`app.panelFilled`);
  what else restores it is in the store (`restorePanel`). It's marked
  `data-panel-area`, for code that asks whether focus is in it.
-->
<script lang="ts">
  import { tick, type Component } from "svelte";
  import { app, type PanelId } from "../lib/store.svelte";
  import { shortcutHint, type CommandId } from "../lib/commands";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import Icon from "./Icon.svelte";
  import SegmentedControl from "./SegmentedControl.svelte";
  import SessionPanel from "./SessionPanel.svelte";
  import RunnerPanel from "./RunnerPanel.svelte";
  import ProblemsPanel from "./ProblemsPanel.svelte";
  import TerminalPanel from "./TerminalPanel.svelte";
  import TerminalTabs from "./TerminalTabs.svelte";
  import { focusList } from "../lib/rovingList";

  const problems = $derived(app.problems.count);
  const PANELS: { value: PanelId; label: string; component: Component; command: CommandId; count?: number; focus?: () => void; focusOnClick?: boolean }[] = $derived([
    { value: "session", label: "Session", component: SessionPanel, command: "toggle-session" },
    { value: "runner", label: "Runner", component: RunnerPanel, command: "toggle-runner" },
    { value: "problems", label: "Problems", component: ProblemsPanel, command: "toggle-problems", count: problems || undefined },
    { value: "terminal", label: "Terminal", component: TerminalPanel, command: "toggle-terminal", focus: () => app.terminals.focus(), focusOnClick: true },
  ]);

  const shown = $derived(PANELS.find((p) => p.value === app.panel) ?? PANELS[0]);

  let spacer: HTMLElement | undefined = $state();
  const toggleFilled = () => (app.panelFilled = !app.panelFilled);

  let body: HTMLElement | undefined = $state();
  // Once the panel asked for has rendered (it mounts with this area, or replaces the one shown).
  $effect(() => {
    if (!app.panelFocusWanted || !body) return;
    app.panelFocusWanted = false;
    const area = body;
    const focus = shown.focus;
    void tick().then(() => (focus ? focus() : focusList(area) || area.focus()));
  });
</script>

<div class="panel-area" data-panel-area>
  <!-- svelte-ignore a11y_no_static_element_interactions: a bigger target for the button at its end. -->
  <div class="head" ondblclick={(e) => (e.target === e.currentTarget || e.target === spacer) && toggleFilled()}>
    <SegmentedControl options={PANELS} value={shown.value} label="Panels" onchange={(p) => (app.panel = p)}
      onpick={(p) => PANELS.find((line) => line.value === p)?.focusOnClick && (app.panelFocusWanted = true)}
    />
    <!-- The Terminal panel's own header: a tab per Terminal, and New Terminal. -->
    {#if shown.value === "terminal"}<TerminalTabs />{/if}
    <span class="spacer" bind:this={spacer}></span>
    <button class="icon-btn" aria-label={app.panelFilled ? "Restore panel size" : "Fill the content area"} use:tooltip onclick={toggleFilled}>
      <Icon name={app.panelFilled ? "restore" : "fill"} size={13} />
    </button>
    <button class="icon-btn" aria-label="Hide panel ({shortcutHint(shown.command)})" use:tooltip onclick={() => (app.panel = null)}>
      <Icon name="x" size={12} />
    </button>
  </div>
  <section class="body" aria-label={shown.label} tabindex="-1" bind:this={body}>
    <shown.component />
  </section>
</div>

<style>
  .panel-area {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--panel);
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px 0 12px;
    flex: none;
  }
  .head > :global(*) {
    flex: none;
  }
  /* The Terminal tabs give way (and scroll) before the buttons do. */
  .head > :global([role="tablist"]) {
    flex: 0 1 auto;
  }
  .head > .spacer {
    flex: 1;
  }
  .body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  /* Focused only to hold focus in a panel with no list (an empty one): no ring. */
  .body:focus {
    outline: none;
  }
</style>

<!--
  The bottom bar: a thin strip along the bottom of the window, below the panel area and
  as wide as it (the sidebar runs down beside it), always shown. (Not the response pane's
  response status bar, in ResponseViewer.)

  Its rule: an item only opens or shows something (a panel, a Settings section, a
  prompt, a Panel preview). No item changes anything by itself.

  Left to right:
  - The panels' slots (`PanelSlots`): Session, Terminal, Problems, Runner, under the panels
    they open.
  - Next to the right end, the active tab's file, for a request tab or a File view: in a
    File view the caret's "Ln l, Col c" (`caretFact`, published by the view's editor),
    then its line endings and encoding (`fileFacts`), display only. Empty with no tab
    open, or while something not backed by a file covers the tabs (a History entry, a
    named exchange, the environment editor).
  - At the right end, workspace-wide: Portability, History, Scripts. Each has a permanent
    slot of fixed width (#235): a condition changes only what's inside it. The width comes
    from its widest text (`data-widest`, laid out invisibly under the shown text), so it
    follows the font rather than a guessed pixel width.

  In a narrow content area the file's facts are cut off first, then the right end from
  its left, and the panels' slots never.
-->
<script lang="ts">
  import { app } from "../lib/store.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import { portabilityLabel, portabilityOff } from "../lib/portabilityLabel";
  import { fileFacts, type FileFact } from "../lib/fileFacts";
  import { WORKSPACE_HISTORY } from "../lib/history.svelte";
  import PanelSlots from "./PanelSlots.svelte";

  const portability = $derived(portabilityLabel(app.portability.editors));
  const noEditors = $derived(portabilityOff(app.portability.editors));

  // The tab whose file the facts describe: the active one, unless a view not
  // backed by a file covers it.
  const fileTab = $derived(app.modal === "env" || app.history.openedIn(WORKSPACE_HISTORY) || app.shownExchange ? null : app.activeTab);
  const file = $derived(fileTab ? app.docs[fileTab.path]?.file : undefined);
  const facts = $derived(file && fileFacts(file));
  // In a File view, the caret's "Ln l, Col c" (#232). Last, with a minimum width, so a changing position moves nothing.
  const caret = $derived(fileTab?.kind === "file" ? app.fileCaret(fileTab.id) : undefined);

  // The Scripts slot. Skipped: clicking asks again to trust the workspace. Otherwise
  // (trusted, or not asked yet) it opens Settings at Trusted workspaces, where the trust
  // is kept and revoked: the open workspace is listed there once trusted, and the
  // section says HttpDesk asks the first time a send would run a script.
  const skipped = $derived(app.trust.skipped);
  const trusted = $derived(app.trust.trusted);
  const scriptsTooltip = $derived(
    skipped
      ? "Scripts skipped: sends in this workspace skip their scripts. Click to trust it, or keep skipping."
      : trusted
        ? "Scripts run: this workspace is trusted. Click to see it in Settings → Trusted workspaces."
        : "Scripts: this workspace isn't trusted yet; HttpDesk asks the first time a send would run a script. Click to open Settings → Trusted workspaces.",
  );
  function openScripts() {
    if (skipped) app.trust.askAgain();
    else app.openSettings("trust");
  }

  const historyOn = $derived(app.history.enabled);
</script>

<footer class="bottom-bar" aria-label="Bottom bar">
  <PanelSlots />
  <div class="group file" role="group" aria-label="Active file">
    <!-- The active tab's file: in a File view the caret, then line endings and encoding. -->
    {#if facts}
      {#if caret}{@render shownFact(caret, "Ln 9999, Col 999")}{/if}
      {@render shownFact(facts.endings)}
      {@render shownFact(facts.encoding)}
    {/if}
  </div>
  {#snippet shownFact(fact: FileFact, atLeast?: string)}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex: focusable so keyboard users reach its tooltip (controls.md, Bottom bar) -->
    <span class="fact" class:at-least={atLeast} data-widest={atLeast} tabindex="0" use:tooltip={fact.tooltip}>{#if atLeast}<span class="shown">{fact.label}</span>{:else}{fact.label}{/if}</span>
  {/snippet}
  <div class="group workspace">
    <!-- Portability: the editors whose Portability notes show (Settings → Portability). -->
    <button
      class="icon-btn quiet label-item portability"
      aria-label={`Portability: ${portability}`}
      use:tooltip={noEditors
        ? "Portability notes are off: turn on the editors you share .http files with in Settings"
        : `Portability notes show for ${portability}. Change the editors in Settings`}
      onclick={() => app.openSettings("portability")}
    >
      <span class="slot" data-widest="VS Code · Rider"><span class="shown">{portability}</span></span>
    </button>
    <!-- History: muted "History on" while the switch is on, "History off" while it's off. -->
    <button
      class="icon-btn quiet label-item history"
      class:off={!historyOn}
      aria-label={historyOn ? "History: on" : "History off"}
      use:tooltip={historyOn
        ? "History is on: sends are recorded in History. Click to open the setting."
        : "History is off: sends aren't recorded in History. Click to open the setting."}
      onclick={() => app.openSettings("history")}
    >
      <span class="slot" data-widest="History off"><span class="shown">{historyOn ? "History on" : "History off"}</span></span>
    </button>
    <!-- Scripts: muted "Scripts trusted" or "Scripts ask" (the first send with a script asks),
         or "Scripts skipped" warning-toned while the skip is in force. -->
    <button
      class="icon-btn quiet label-item scripts"
      class:skipped
      aria-label={skipped ? "Scripts skipped" : trusted ? "Scripts: trusted" : "Scripts: not trusted yet"}
      use:tooltip={scriptsTooltip}
      onclick={openScripts}
    >
      <span class="slot" data-widest="Scripts skipped" data-also="Scripts trusted"><span class="shown">{skipped ? "Scripts skipped" : trusted ? "Scripts trusted" : "Scripts ask"}</span></span>
    </button>
  </div>
</footer>

<style>
  .bottom-bar {
    height: var(--bottom-strip-h);
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: 0 var(--space-1);
    background: var(--panel);
    border-top: 1px solid var(--border);
  }
  .group {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-width: 0;
  }
  /* The file's facts take what the slots and the right group leave, and are cut off first. */
  .group.file {
    flex: 1 1 0;
    justify-content: flex-end;
    overflow: hidden;
  }
  /* Cut off from its left end, only once there's no room for a fact. The padding leaves
     its focus rings whole. */
  .group.workspace {
    flex: 0 1 auto;
    justify-content: flex-end;
    padding: var(--space-1);
    margin: calc(-1 * var(--space-1));
    overflow: hidden;
  }
  /* A display-only fact: muted text, a focus ring for keyboard users reaching its tooltip. */
  .fact {
    flex: none;
    padding: 0 var(--space-1);
    border-radius: var(--radius-sm);
    color: var(--muted);
    font-size: 11.5px;
    line-height: 20px;
    white-space: nowrap;
  }
  :global(:root[data-focus-marks]) .fact:focus {
    outline: var(--focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
  /* At least as wide as its widest text (the caret: "Ln 9999, Col 999"), with tabular numerals. */
  .fact.at-least {
    display: inline-grid;
    font-variant-numeric: tabular-nums;
  }
  .fact.at-least::before,
  .fact.at-least > .shown {
    grid-area: 1 / 1;
  }
  .fact.at-least::before {
    content: attr(data-widest);
    visibility: hidden;
  }
  .bottom-bar .icon-btn {
    height: 20px;
  }
  /* Text labels, not icons. */
  .bottom-bar .label-item {
    flex: none;
    width: auto;
    padding: 0 var(--space-1);
    font-size: 11.5px;
    white-space: nowrap;
  }
  /* A fixed-width slot: exactly as wide as its widest text, laid out invisibly; the
     shown text sits centred over it, cut off with an ellipsis if it's ever longer. */
  .slot {
    position: relative;
    display: inline-block;
    white-space: nowrap;
  }
  /* Room for the widest text, and for `data-also` where the widest of two depends on the
     font: both laid out invisibly in the same cell. */
  .slot {
    display: inline-grid;
  }
  .slot::before,
  .slot::after {
    grid-area: 1 / 1;
    visibility: hidden;
  }
  .slot::before {
    content: attr(data-widest);
  }
  .slot::after {
    content: attr(data-also);
  }
  .slot > .shown {
    position: absolute;
    inset: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: center;
  }
  .bottom-bar .history.off {
    color: var(--text);
  }
  .bottom-bar .scripts.skipped {
    color: var(--warning);
  }
</style>

<script lang="ts">
  // The Ask agent popover (ADR-0018), the one every place Ask agent is offered opens
  // (`app.askAgentAbout`). The heading names what it's about; the user's own ask,
  // prefilled for the place, is the one field; "See what it's told" shows the prompt's
  // context, read-only, with the Agent instructions folded inside when the workspace has
  // none. The primary button names the agent it starts ("Ask Claude Code"), and its ▾
  // picks another (a known agent, Custom…, or the setting). The agent picked here is saved
  // only when the user starts it; Escape and Cancel start and save nothing. Remounted for
  // each context.
  // The prompt adapts to the window (`app.askWindow`): with Terminal access off or
  // unavailable it points at the file, and says so; in a workspace without the Agent
  // instructions it starts with them.
  import { onMount } from "svelte";
  import { app } from "../lib/store.svelte";
  import { AGENT_PRESETS, agentPrompt, askContext, chosenAgent, DEFAULT_AGENT_COMMAND, defaultAsk, type AskContext, type AskWindow } from "../lib/askAgent";
  import { menu, type MenuItem } from "../lib/menu.svelte";
  import Banner from "./Banner.svelte";
  import Icon from "./Icon.svelte";
  import { textFieldAttrs } from "../lib/textField";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import Modal from "./Modal.svelte";

  let { context }: { context: AskContext } = $props();
  const uid = $props.id();

  // svelte-ignore state_referenced_locally
  let ask = $state(defaultAsk(context));
  let field = $state<HTMLInputElement>();
  // The Agent command this popover starts: the saved one, or Claude Code until one is saved.
  // Saved, when it differs, only once the user starts it.
  let command = $state(app.agent?.command ?? DEFAULT_AGENT_COMMAND);
  const agent = $derived(chosenAgent(command));
  // Custom…: a field for a command line of the user's own, shown once picked.
  let custom = $state(false);
  let customField = $state<HTMLInputElement>();
  // Until the shell answers, as with access and the Agent instructions; Enter waits for it.
  let shown = $state<AskWindow>({ terminalAccess: true, agentInstructions: null });
  const known = app.askWindow().then((w) => (shown = w));
  let toldOpen = $state(false);
  let instructionsOpen = $state(false);
  let more = $state<HTMLButtonElement>();

  // The usual ask is selected: typing replaces it, Enter sends it as it is.
  onMount(() => {
    field?.focus();
    field?.select();
  });

  // The heading: what it's about as its title (the request's name, or the problem's file and
  // line), wrapping to two lines at most; under it, muted, the file and the environment (a
  // problem: its code), the file's path in the tooltip.
  const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const title = $derived(context.place === "problem" ? `${base(context.file)}, line ${context.line}` : context.request);
  const where = $derived(context.place === "problem" ? context.code : base(context.file));
  const detail = $derived(context.place === "problem" ? null : (context.environment ?? "no environment"));

  const cancel = () => (app.askingAgent = null);
  const start = async () => {
    const w = await known;
    if (app.askingAgent !== context) return;
    const typed = command.trim();
    if (!typed) return customField?.focus();
    if (typed !== app.agent?.command) void app.setAgentCommand(typed);
    app.startAgent(agentPrompt(context, ask, w), typed);
  };
  /** Closes the popover and opens Settings → General: at the Agent command, else as it opens (the access switch). */
  function openSetting(agentCommand: boolean) {
    cancel();
    app.openSettings("general");
    if (agentCommand) app.agentCommandWanted = true;
  }

  // After a pick, focus goes back to the ask, so Enter starts the agent picked.
  function pick(next: string) {
    custom = false;
    command = next;
    field?.focus();
  }
  function pickCustom() {
    custom = true;
    queueMicrotask(() => {
      customField?.focus();
      customField?.select();
    });
  }
  function agentMenu(e: MouseEvent) {
    if (menu.isOpenFrom(more)) return menu.close(false);
    const items: MenuItem[] = [
      ...AGENT_PRESETS.map((p) => ({ label: p.name, note: p.command.replace(/\s*\{prompt\}$/, ""), checked: !custom && agent?.preset?.id === p.id, action: () => pick(p.command) })),
      { separator: true },
      { label: "Custom…", checked: custom || (agent !== null && agent.preset === null), action: pickCustom },
      { label: "Agent settings…", action: () => openSetting(true) },
    ];
    menu.show(e, items, { anchor: more, align: "end", label: "Agent" });
  }
  // A link that shows or hides: focus stays in the ask, so Enter still starts the agent.
  const keepFocus = (e: MouseEvent) => e.preventDefault();
</script>

<Modal title="Ask agent" width="480px" anchor="top" onclose={cancel} onsubmit={start}>
  {#snippet heading()}
    <span class="heading">
      <span class="bot"><Icon name="bot" /></span>
      <span class="titles">
        <span class="title">{title}</span>
        <span class="sub muted"><code use:tooltip={context.file}>{where}</code>{#if detail}{" "}· {detail}{/if}</span>
      </span>
    </span>
  {/snippet}
  <div class="body">
    {#if (context.place === "request" || context.place === "problem") && context.unsaved}
      <Banner severity="warning" inline>{context.file} has unsaved edits. Save it first so the agent sees them.</Banner>
    {/if}
    {#if !shown.terminalAccess}
      <Banner severity="warning" inline>
        The agent can read files but not responses: programs in Terminals can't use HttpDesk.
        <button class="link" onclick={() => openSetting(false)}>Let programs in Terminals use HttpDesk</button>
      </Banner>
    {/if}
    <input
      {...textFieldAttrs}
      class="input ask"
      aria-label="What do you want done?"
      bind:this={field}
      bind:value={ask}
      placeholder="What do you want done? (optional)"
    />
    {#if custom}
      <input
        {...textFieldAttrs}
        class="input mono"
        aria-label="Custom Agent command"
        placeholder={"my-agent {prompt}"}
        bind:this={customField}
        bind:value={command}
      />
    {/if}
    <div id="{uid}-told" class="told" hidden={!toldOpen}>
      {#if shown.agentInstructions}
        <div id="{uid}-instructions" class="instructions" role="group" aria-label="Agent instructions" hidden={!instructionsOpen}>{shown.agentInstructions}</div>
      {/if}
      <div role="group" aria-label="What the agent is told">{askContext(context, shown)}</div>
      {#if shown.agentInstructions}
        <!-- No Agent instructions in this workspace: they go first, folded since they're always the same. -->
        <p class="preceded muted">
          Preceded by the Agent instructions (this workspace has none) ·
          <button
            class="link"
            aria-label={instructionsOpen ? "Hide the Agent instructions" : "Show the Agent instructions"}
            aria-expanded={instructionsOpen}
            aria-controls="{uid}-instructions"
            onmousedown={keepFocus}
            onclick={() => (instructionsOpen = !instructionsOpen)}>{instructionsOpen ? "hide" : "show"}</button
          >
        </p>
      {/if}
    </div>
  </div>
  {#snippet footer()}
    <button class="link told-toggle" aria-expanded={toldOpen} aria-controls="{uid}-told" onmousedown={keepFocus} onclick={() => (toldOpen = !toldOpen)}
      >{toldOpen ? "Hide what it's told" : "See what it's told"}</button
    >
    <div class="spacer"></div>
    <button class="btn" onclick={cancel}>Cancel</button>
    <span class="split">
      <button class="btn primary main" onclick={start}>Ask {agent?.preset ? agent.name : "agent"}</button>
      <button
        bind:this={more}
        class="btn primary more"
        aria-label="Choose the agent"
        aria-haspopup="menu"
        aria-expanded={menu.isOpenFrom(more)}
        onclick={agentMenu}><Icon name="chevron-down" size={14} /></button
      >
    </span>
  {/snippet}
</Modal>

<style>
  /* Its first line centred in the header's line, as the ✕ is (Modal: one line is as tall as an icon button). */
  .heading {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
    min-width: 0;
    white-space: normal;
    line-height: 20px;
    padding-top: 3px;
  }
  .bot {
    display: inline-flex;
    padding-top: 2px;
    color: var(--text-2);
  }
  .titles {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  /* A long request name wraps, to two lines at most. */
  .title {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .sub {
    font-size: 12px;
    font-weight: 400;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sub code {
    font-size: 11.5px;
    color: inherit;
  }
  .body {
    padding: var(--space-4);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .input {
    width: 100%;
  }
  .ask {
    font-size: 14px;
    padding: 10px 12px;
  }
  /* Read-only: the references the agent is given, as they will be typed. */
  .told {
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel-2);
    color: var(--text);
    font-family: var(--mono);
    font-size: 12px;
    line-height: 1.5;
    overflow-wrap: anywhere;
    user-select: text;
  }
  .told[hidden] {
    display: none;
  }
  .instructions {
    color: var(--muted);
    margin-bottom: var(--space-2);
  }
  .preceded {
    margin: var(--space-2) 0 0;
    padding-top: var(--space-2);
    border-top: 1px dashed var(--border);
    font-family: var(--font);
    font-size: 11.5px;
  }
  .told-toggle {
    font-size: 12px;
  }
  .split {
    display: inline-flex;
  }
  .split .main {
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }
  .split .more {
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
    border-left: 1px solid rgba(0, 0, 0, 0.25);
    padding-left: 6px;
    padding-right: 6px;
  }
</style>

<script lang="ts">
  // The Ask agent popover (ADR-0018), the one every place Ask agent is offered opens
  // (`app.askAgentAbout`): what HttpDesk will tell the agent, read-only; the user's own
  // ask, prefilled for the place; and the agent it starts, which links to its setting.
  // While no Agent command is chosen, it asks for one there first; Enter saves the one
  // chosen and starts it in a new Terminal (`app.startAgent`); Escape starts and saves
  // nothing. Remounted for each context.
  // The prompt adapts to the window (`app.askWindow`): with Terminal access off or
  // unavailable it points at the file, and says so; in a workspace without the Agent
  // instructions it starts with them.
  import { onMount } from "svelte";
  import { app } from "../lib/store.svelte";
  import { agentPrompt, askContext, DEFAULT_AGENT_COMMAND, defaultAsk, type AskContext, type AskWindow } from "../lib/askAgent";
  import Banner from "./Banner.svelte";
  import { textFieldAttrs } from "../lib/textField";
  import AgentCommandChoice from "./AgentCommandChoice.svelte";
  import Modal from "./Modal.svelte";

  let { context }: { context: AskContext } = $props();
  const uid = $props.id();

  // svelte-ignore state_referenced_locally
  let ask = $state(defaultAsk(context));
  let field = $state<HTMLInputElement>();
  // First use: the Agent command being chosen here, saved only when the user starts it.
  const choosing = app.agent === null;
  let chosen = $state(DEFAULT_AGENT_COMMAND);
  // Until the shell answers, as with access and the Agent instructions; Enter waits for it.
  let shown = $state<AskWindow>({ terminalAccess: true, agentInstructions: null });
  const known = app.askWindow().then((w) => (shown = w));

  // The usual ask is selected: typing replaces it, Enter sends it as it is.
  onMount(() => {
    field?.focus();
    field?.select();
  });

  const cancel = () => (app.askingAgent = null);
  const start = async () => {
    const w = await known;
    if (app.askingAgent !== context) return;
    if (choosing) void app.setAgentCommand(chosen);
    app.startAgent(agentPrompt(context, ask, w));
  };
  /** Closes the popover and opens Settings → General: at the Agent command for "Starts: …", else as it opens (the access switch). */
  function openSetting(agentCommand: boolean) {
    cancel();
    app.openSettings("general");
    if (agentCommand) app.agentCommandWanted = true;
  }
</script>

<Modal title="Ask agent" width="520px" anchor="top" onclose={cancel} onsubmit={start}>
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
    {#if shown.agentInstructions}
      <p class="note muted">This workspace has no Agent instructions, so the agent is told them first:</p>
      <div class="told" role="group" aria-label="Agent instructions">{shown.agentInstructions}</div>
    {/if}
    <div class="told" role="group" aria-label="What the agent is told">{askContext(context, shown)}</div>
    <div class="field">
      <label for="{uid}-ask">What do you want done?</label>
      <input {...textFieldAttrs} id="{uid}-ask" class="input" bind:this={field} bind:value={ask} placeholder="Leave empty to start the agent with the above alone" />
    </div>
    {#if choosing}
      <div class="field">
        <span class="muted">Choose the agent to start, in a new Terminal. You can change it in Settings → General.</span>
        <AgentCommandChoice value={chosen} onchange={(command) => (chosen = command)} />
      </div>
    {:else if app.agent}
      <p class="starts muted"><button class="link" onclick={() => openSetting(true)}>Starts: {app.agent.name}</button>, in a new Terminal</p>
    {/if}
  </div>
  {#snippet footer()}
    <div class="spacer"></div>
    <button class="btn" onclick={cancel}>Cancel</button>
    <button class="btn primary" onclick={start}>Ask agent</button>
  {/snippet}
</Modal>

<style>
  .body {
    padding: var(--space-4);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  /* Read-only: the references the agent is given, as they will be typed. */
  .told {
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel-2);
    color: var(--text-2);
    font-family: var(--mono);
    font-size: 12px;
    line-height: 1.5;
    overflow-wrap: anywhere;
    user-select: text;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  .input {
    width: 100%;
  }
  .note {
    margin: 0 0 calc(-1 * var(--space-2));
    font-size: 12px;
  }
  .starts {
    margin: 0;
    font-size: 12px;
    overflow-wrap: anywhere;
  }
</style>

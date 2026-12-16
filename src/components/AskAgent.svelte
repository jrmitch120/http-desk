<script lang="ts">
  // The Ask agent popover (ADR-0018), the one every place Ask agent is offered opens
  // (`app.askAgentAbout`): what HttpDesk will tell the agent, read-only; the user's own
  // ask, prefilled for the place; and the agent it starts. Enter starts it in a new
  // Terminal (`app.startAgent`); Escape starts nothing. Remounted for each context.
  import { onMount } from "svelte";
  import { app } from "../lib/store.svelte";
  import { agentPrompt, askContext, defaultAsk, type AskContext } from "../lib/askAgent";
  import { textFieldAttrs } from "../lib/textField";
  import Banner from "./Banner.svelte";
  import Modal from "./Modal.svelte";

  let { context }: { context: AskContext } = $props();
  const uid = $props.id();

  // svelte-ignore state_referenced_locally
  let ask = $state(defaultAsk(context));
  let field = $state<HTMLInputElement>();

  // The usual ask is selected: typing replaces it, Enter sends it as it is.
  onMount(() => {
    field?.focus();
    field?.select();
  });

  const cancel = () => (app.askingAgent = null);
  const start = () => app.startAgent(agentPrompt(context, ask));
</script>

<Modal title="Ask agent" width="520px" anchor="top" onclose={cancel} onsubmit={start}>
  <div class="body">
    {#if context.place === "request" && context.unsaved}
      <Banner severity="warning" inline>{context.file} has unsaved edits. Save it first so the agent sees them.</Banner>
    {/if}
    <div class="told" role="group" aria-label="What the agent is told">{askContext(context)}</div>
    <div class="field">
      <label for="{uid}-ask">What do you want done?</label>
      <input {...textFieldAttrs} id="{uid}-ask" class="input" bind:this={field} bind:value={ask} placeholder="Leave empty to start the agent with the above alone" />
    </div>
    <p class="starts muted"><span>Starts: {app.agent.name}</span>, in a new Terminal</p>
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
  .starts {
    margin: 0;
    font-size: 12px;
    overflow-wrap: anywhere;
  }
</style>

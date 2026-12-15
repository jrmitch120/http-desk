<script lang="ts">
  // File → Add Agent Instructions… (ADR-0017): every file the shell's plan creates or
  // changes in the workspace folder, with the text it adds, before anything is written.
  // Add writes that same plan; Cancel writes nothing.
  import { app } from "../lib/store.svelte";
  import { api, errorMessage } from "../lib/api";
  import { workspaceLabel } from "../lib/http";
  import type { AgentInstructionsFile, AgentInstructionsPlan } from "../lib/types";
  import Modal from "./Modal.svelte";

  let plan = $state<AgentInstructionsPlan | null>(null);
  let failure = $state<string | null>(null);
  let writing = $state(false);

  api
    .agentInstructionsPlan()
    .then((p) => (plan = p))
    .catch((e) => (failure = errorMessage(e)));

  const CHANGES: Record<AgentInstructionsFile["change"], string> = {
    create: "Created, holding:",
    add: "Added at the end:",
    replace: "Its HttpDesk block replaced with:",
  };

  const close = () => (app.modal = null);

  async function add() {
    if (!plan?.files.length || writing) return;
    writing = true;
    try {
      await api.addAgentInstructions(plan);
      close();
      app.agentHint.added();
      app.toast("success", "Agent instructions added");
      void app.refreshTree();
    } catch (e) {
      failure = errorMessage(e);
    } finally {
      writing = false;
    }
  }
</script>

<Modal title="Add Agent Instructions" width="560px" onclose={close} onsubmit={add}>
  <div class="body">
    <p>Tells agents working in this folder to run <code>httpdesk guide</code> before editing Request files and <code>httpdesk check</code> before they finish.</p>
    {#if plan && plan.files.length}
      <ul class="files" aria-label="Files">
        {#each plan.files as file (file.path)}
          <li>
            <div class="file"><span class="mono name">{workspaceLabel(app.root, file.path)}</span> <span class="muted">{CHANGES[file.change]}</span></div>
            <pre class="selectable mono">{file.text}</pre>
          </li>
        {/each}
      </ul>
    {:else if plan}
      <p class="done">This folder already has the Agent instructions. Nothing needs writing.</p>
    {/if}
    {#if failure}<p class="error" role="alert">{failure}</p>{/if}
    <p class="muted note">Gemini CLI reads <code>AGENTS.md</code> only when <code>context.fileName</code> is set to include it in its settings.</p>
  </div>
  {#snippet footer()}
    <div class="spacer"></div>
    <button class="btn" onclick={close}>Cancel</button>
    <button class="btn primary" onclick={add} disabled={!plan?.files.length || writing}>Add</button>
  {/snippet}
</Modal>

<style>
  .body {
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  p {
    margin: 0;
    color: var(--text-2);
    line-height: 1.5;
  }
  .files {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .name {
    color: var(--text);
  }
  pre {
    margin: 4px 0 0;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 12px;
    max-height: 30vh;
    overflow: auto;
  }
  .error {
    color: var(--danger);
  }
  .note {
    font-size: 12px;
  }
</style>

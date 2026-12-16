<script lang="ts">
  // Choosing the Agent command (ADR-0018; GLOSSARY "Agent command"): a known agent, shown
  // with the command line that starts it, or Custom, a command line of the user's own in
  // which `{prompt}` marks where the prompt goes (left out, the prompt goes at its end).
  // Controlled: `value` is the saved command (none yet: nothing is picked), `onchange` is
  // called with the one chosen.
  import { AGENT_PRESETS, chosenAgent } from "../lib/askAgent";
  import { textFieldAttrs } from "../lib/textField";
  import Select, { type SelectOption } from "./Select.svelte";

  let {
    value,
    onchange,
    row = false,
  }: {
    value: string | null | undefined;
    onchange: (command: string) => void;
    /** The choice and its command line side by side, filling the width (the Ask agent popover). */
    row?: boolean;
  } = $props();

  const CUSTOM = "custom";
  const OPTIONS: SelectOption[] = [...AGENT_PRESETS.map((p) => ({ value: p.id, label: p.name, note: p.command })), { value: CUSTOM, label: "Custom" }];

  const agent = $derived(chosenAgent(value));
  // Custom once picked, also while its field still holds a known agent's command line, to change.
  // svelte-ignore state_referenced_locally
  let custom = $state(agent !== null && agent.preset === null);
  // svelte-ignore state_referenced_locally
  let draft = $state(agent?.command ?? "");

  function choose(id: string) {
    custom = id === CUSTOM;
    draft = agent?.command ?? "";
    const preset = AGENT_PRESETS.find((p) => p.id === id);
    if (preset) onchange(preset.command);
  }

  /** Takes what was typed; a field left empty goes back to the command in effect. */
  function commit() {
    const typed = draft.trim();
    if (!typed) draft = agent?.command ?? "";
    else if (typed !== agent?.command) onchange(typed);
  }
</script>

<div class="choice" class:row>
  <Select label="Agent command" options={OPTIONS} value={custom ? CUSTOM : (agent?.preset?.id ?? "")} placeholder="Choose…" onchange={choose} />
  {#if custom}
    <input
      {...textFieldAttrs}
      class="input mono"
      aria-label="Custom Agent command"
      placeholder={"my-agent {prompt}"}
      bind:value={draft}
      onblur={commit}
      onkeydown={(e) => e.key === "Enter" && commit()}
    />
  {:else if agent}
    <code class="line" data-testid="agent-command-line">{agent.command}</code>
  {/if}
</div>

<style>
  .choice {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--space-1);
    width: 260px;
    flex: none;
  }
  .choice.row {
    flex-direction: row;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
  }
  .choice.row > :global(:first-child) {
    width: 180px;
    flex: none;
  }
  .choice.row .input,
  .choice.row .line {
    flex: 1;
    min-width: 0;
  }
  .line {
    color: var(--muted);
    font-size: 11.5px;
    overflow-wrap: anywhere;
  }
  .input {
    width: 100%;
  }
</style>

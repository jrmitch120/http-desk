<script lang="ts">
  // File → Add Agent Instructions… (ADR-0017): every file the shell's plan creates or
  // changes in the workspace folder, with the text it adds, before anything is written.
  // Write N files writes that same plan; Cancel writes nothing. Anchored at the top, with
  // what never changes first: the files, once read, their Gemini footnote and a failure
  // grow it downward.
  import { app } from "../lib/store.svelte";
  import { api, errorMessage } from "../lib/api";
  import type { AgentInstructionsFile, AgentInstructionsPlan } from "../lib/types";
  import Banner from "./Banner.svelte";
  import FileTexts from "./FileTexts.svelte";
  import Modal from "./Modal.svelte";
  import SizedLabel from "./SizedLabel.svelte";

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

  const ready = $derived(!!plan?.files.length && !writing);
  // The button says what it writes. Before the plan is read it says so; with nothing to
  // write, it says that. The plan writes AGENTS.md and, for Claude Code, CLAUDE.md.
  const writes = (n: number) => `Write ${n} ${n === 1 ? "file" : "files"}`;
  const label = $derived(!plan ? (failure ? "Write files" : "Reading the files…") : !plan.files.length ? "Nothing to change" : writes(plan.files.length));

  const close = () => (app.modal = null);

  async function add() {
    if (!plan || !ready) return;
    writing = true;
    failure = null;
    try {
      await api.addAgentInstructions(plan);
      close();
      app.agentHint.added();
      // The block is in AGENTS.md; HttpDesk doesn't edit Markdown, so it opens in the OS's app.
      const agents = plan.files.find((f) => /(^|[\\/])AGENTS\.md$/.test(f.path))?.path;
      const open = agents ? { label: "Open AGENTS.md", run: () => void api.openInDefaultApp(agents).catch((e) => app.toast("error", errorMessage(e))) } : undefined;
      app.toast("success", "Agent instructions added", open);
      void app.refreshTree();
    } catch (e) {
      failure = errorMessage(e);
    } finally {
      writing = false;
    }
  }
</script>

<Modal title="Add Agent Instructions" size="form" anchor="top" onclose={close} onsubmit={add}>
  <div class="body">
    <p>Teaches AI coding agents (Claude Code, Codex, Cursor and others) to work with HttpDesk in this folder: they read <code>httpdesk guide</code> before editing Request files and run <code>httpdesk check</code> before they finish.</p>
    {#if plan && plan.files.length}
      <FileTexts files={plan.files.map((f) => ({ path: f.path, detail: CHANGES[f.change], text: f.text }))} label="Files" />
      <p class="muted">Gemini CLI reads <code>AGENTS.md</code> only if its settings list it in <code>context.fileName</code>.</p>
    {:else if plan}
      <p>This folder already has the Agent instructions. Nothing needs writing.</p>
    {/if}
    {#if failure}<Banner severity="error" inline>{failure}</Banner>{/if}
  </div>
  {#snippet footer()}
    <div class="spacer"></div>
    <button class="btn" onclick={close}>Cancel</button>
    <button class="btn primary" onclick={add} disabled={!ready}><SizedLabel text={label} widest={[writes(1), writes(2), "Write files", "Reading the files…", "Nothing to change"]} /></button>
  {/snippet}
</Modal>

<style>
  .body {
    padding: var(--space-4);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  p {
    margin: 0;
    color: var(--text-2);
    line-height: 1.5;
  }
  p.muted {
    color: var(--muted);
    font-size: 12px;
  }
</style>

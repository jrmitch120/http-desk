<script lang="ts">
  // The Set header… form (app.settingHeader): a Multi-request edit of one header on every
  // request of a Request file, of a folder and the folders below it, or of the Explorer's
  // selection. Set gives each request the header with the value (added after the last
  // header where missing, changed in place where present, further occurrences dropped,
  // the Headers section turned on); Remove takes every occurrence from every request that
  // has it (no Replace). The plan (`planHeader`) is shown before anything is written, in
  // Set authorization…'s Summary (`MultiEditPlan`), Set's Replace on the row of the
  // requests with another value. The name `Authorization`, and a
  // name some request's API Key auth is sent in, are refused with a way to Set
  // authorization… instead. No undo beyond version control.
  import { onMount } from "svelte";
  import { app } from "../lib/store.svelte";
  import { counted, HEADER_NAMES } from "../lib/http";
  import { apiKeyHeaderConflicts, applied, headerChangeError, planHeader, type HeaderChange } from "../lib/multiEdit";
  import { suggestions } from "../lib/popup/suggestions.svelte";
  import { textFieldAttrs } from "../lib/textField";
  import VarField from "../lib/codemirror/VarField.svelte";
  import Modal from "./Modal.svelte";
  import SegmentedControl from "./SegmentedControl.svelte";
  import SizedLabel from "./SizedLabel.svelte";
  import MultiEditPlan, { type PlanRow, actionLabel, filesVariables, itemsOf, SAVE_NOTE, targetFiles, targetLabel, verb } from "./MultiEditPlan.svelte";

  const { scope } = app.settingHeader!;

  let op = $state<"set" | "remove">("set");
  let name = $state("");
  let value = $state("");
  let replace = $state(true);
  let nameInput: HTMLInputElement | undefined = $state();
  // The first field needing an answer.
  onMount(() => nameInput?.focus());

  const targets = $derived(app.multiEditTargets(scope));
  const target = $derived(targetLabel(scope, targets));
  /** Completion in the value: every target file's variables. */
  const variables = $derived(filesVariables(targetFiles(targets)));

  /** The header's name as typed, trimmed. */
  const header = $derived(name.trim());
  const change = $derived<HeaderChange>(op === "set" ? { op, name, value } : { op, name });
  /** Why the name can't be used (nothing while it is still empty), Authorization included. */
  const nameError = $derived(header ? headerChangeError(change) : null);
  const authorization = $derived(header.toLowerCase() === "authorization");
  /** The requests whose API Key auth is sent in a header of this name: theirs to change with Set authorization…. */
  const apiKeys = $derived(nameError ? [] : apiKeyHeaderConflicts(targets, header));
  const ready = $derived(!!header && !nameError && !apiKeys.length);
  const plan = $derived(planHeader(targets, change));
  const chosen = $derived(ready ? applied(plan, replace) : []);
  const removing = $derived(op === "remove");

  /** The plan's groups, as the Summary's rows: empty ones left out. Remove has no Replace: its `set` are the requests that lose the header. */
  const rows = $derived.by((): PlanRow[] => {
    const rows: PlanRow[] = [];
    const requests = (list: readonly unknown[]) => counted(list.length, "request");
    if (plan.set.length)
      rows.push({
        key: "set",
        changes: true,
        count: requests(plan.set),
        items: itemsOf(plan.set),
        text: removing ? verb(plan.set.length, `has ${header}, and loses every line of it, turned on or off.`, `have ${header}, and lose every line of it, turned on or off.`) : verb(plan.set.length, `has no ${header}, and gets it.`, `have no ${header}, and get it.`),
      });
    if (plan.replace.length) {
      const replacing = plan.replace.length;
      rows.push({
        key: "replace",
        changes: replace,
        count: requests(plan.replace),
        items: itemsOf(plan.replace),
        text: `${verb(replacing, "has", "have")} another value, and ${replace ? verb(replacing, "is changed to this one", "are changed to this one") : verb(replacing, "is left as it is", "are left as they are")}.`,
        detail: `A different value, turned off, repeated or in a turned-off Headers section. Each request ends with exactly one ${header}, turned on, in its own place and casing.`,
        option: { label: "Replace", checked: replace, onchange: (on) => (replace = on) },
      });
    }
    if (plan.unchanged.length)
      rows.push({
        key: "unchanged",
        tone: "muted",
        count: requests(plan.unchanged),
        items: itemsOf(plan.unchanged),
        text: removing ? verb(plan.unchanged.length, `has no ${header}, and is left as it is.`, `have no ${header}, and are left as they are.`) : verb(plan.unchanged.length, "already has it, and is left as it is.", "already have it, and are left as they are."),
      });
    return rows;
  });
  const action = $derived(removing ? "Remove from" : "Set on");
  /** The primary button before there is a plan: what to do first. */
  const ENTER = "Enter a header name";
  const FIX = "Change the header name";

  function submit() {
    if (!chosen.length) return;
    app.closeSettingHeader({ change: $state.snapshot(change) as HeaderChange, replace });
  }

  /** Swaps this form for Set authorization… on the same requests. */
  function toSetAuthorization() {
    app.closeSettingHeader(null);
    void app.setAuthorization(scope);
  }
</script>

<Modal title="Set header" {target} size="form" anchor="top" note={SAVE_NOTE} onsubmit={submit} onclose={() => app.closeSettingHeader(null)}>
  <div class="body">
    <div>
    <SegmentedControl
      label="Operation"
      options={[
        { value: "set", label: "Set" },
        { value: "remove", label: "Remove" },
      ]}
      value={op}
      onchange={(v) => (op = v)}
    />
    </div>
    <div class="fields">
      <label class="field">
        <span>Name</span>
        <input {...textFieldAttrs} class="input mono" bind:this={nameInput} bind:value={name} placeholder="X-Tenant" aria-label="Header name" aria-invalid={nameError || apiKeys.length ? "true" : undefined} use:suggestions={{ options: HEADER_NAMES, label: "Header suggestions" }} />
      </label>
      {#if op === "set"}
        <div class="field">
          <span>Value</span>
          <VarField class="input mono" {value} onchange={(v) => (value = v)} placeholder={"{{tenant}}"} label="Header value" {variables} onenter={submit} />
        </div>
      {/if}
    </div>
    <!-- Below every control, so it may grow the form downward (stable layout). -->
    {#if authorization || apiKeys.length || nameError}
      <p class="field-error" role="alert">
        {#if authorization}
          Every request ends with exactly one Authorization: change it with <button class="link" onclick={toSetAuthorization}>Set authorization…</button>
        {:else if apiKeys.length}
          {header} is the API key of {counted(apiKeys.length, "request")}: change it with <button class="link" onclick={toSetAuthorization}>Set authorization…</button>
        {:else}
          {nameError}
        {/if}
      </p>
    {/if}
    {#if ready}<MultiEditPlan {targets} {chosen} {rows} />{/if}
  </div>
  {#snippet footer()}
    <button class="btn" onclick={() => app.closeSettingHeader(null)}>Cancel</button>
    <button class="btn primary" disabled={!chosen.length} onclick={submit}>
      <SizedLabel text={ready ? actionLabel(action, chosen.length) : header ? FIX : ENTER} widest={[actionLabel("Remove from", targets.length), actionLabel("Set on", targets.length), "Nothing to change"]} />
    </button>
  {/snippet}
</Modal>

<style>
  .body {
    padding: var(--space-4);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .fields {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
    gap: var(--space-3);
    width: 100%;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 12px;
    color: var(--muted);
  }
  .field input,
  .field :global(.var-field) {
    width: 100%;
    box-sizing: border-box;
    color: var(--text);
  }
  .field input[aria-invalid="true"] {
    border-color: var(--danger);
  }
  .field-error {
    color: var(--danger);
    font-size: 12px;
    line-height: 16px;
    margin: 0;
  }
</style>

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
  import { app } from "../lib/store.svelte";
  import { counted, HEADER_NAMES } from "../lib/http";
  import { apiKeyHeaderConflicts, applied, headerChangeError, planHeader, type HeaderChange } from "../lib/multiEdit";
  import { suggestions } from "../lib/popup/suggestions.svelte";
  import { textFieldAttrs } from "../lib/textField";
  import VarField from "../lib/codemirror/VarField.svelte";
  import Modal from "./Modal.svelte";
  import SegmentedControl from "./SegmentedControl.svelte";
  import SizedLabel from "./SizedLabel.svelte";
  import type { SummaryRow } from "./Summary.svelte";
  import MultiEditPlan, { actionLabel, aim, filesVariables, saveNote, targetFiles, verb } from "./MultiEditPlan.svelte";

  const { scope } = app.settingHeader!;

  let op = $state<"set" | "remove">("set");
  let name = $state("");
  let value = $state("");
  let replace = $state(true);

  const targets = $derived(app.multiEditTargets(scope));
  const aimed = $derived(aim(scope, targets));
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
  const rows = $derived.by((): SummaryRow[] => {
    const rows: SummaryRow[] = [];
    const n = (list: readonly unknown[]) => counted(list.length, "request");
    const k = (list: readonly unknown[]) => list.length;
    if (plan.set.length)
      rows.push({
        key: "set",
        count: n(plan.set),
        text: removing ? verb(k(plan.set), `has ${header}, and loses every line of it, turned on or off.`, `have ${header}, and lose every line of it, turned on or off.`) : verb(k(plan.set), `has no ${header}, and gets it.`, `have no ${header}, and get it.`),
      });
    if (plan.replace.length) {
      const m = k(plan.replace);
      rows.push({
        key: "replace",
        count: n(plan.replace),
        text: `${verb(m, "has", "have")} another value, and ${replace ? verb(m, "is changed to this one", "are changed to this one") : verb(m, "is left as it is", "are left as they are")}.`,
        detail: `A different value, turned off, repeated or in a turned-off Headers section. Each request ends with exactly one ${header}, turned on, in its own place and casing.`,
        option: { label: "Replace", checked: replace, onchange: (on) => (replace = on) },
      });
    }
    if (plan.unchanged.length)
      rows.push({
        key: "unchanged",
        tone: "muted",
        count: n(plan.unchanged),
        text: removing ? verb(k(plan.unchanged), `has no ${header}, and is left as it is.`, `have no ${header}, and are left as they are.`) : verb(k(plan.unchanged), "already has it, and is left as it is.", "already have it, and are left as they are."),
      });
    return rows;
  });
  const action = $derived(removing ? "Remove from" : "Set on");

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

<Modal title="Set header" width="640px" anchor="top" note={saveNote(targetFiles(targets))} onclose={() => app.closeSettingHeader(null)}>
  <div class="body">
    <p class="aim">Applies to {aimed}.</p>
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
        <!-- svelte-ignore a11y_autofocus -->
        <input {...textFieldAttrs} class="input mono" bind:value={name} placeholder="X-Tenant" aria-label="Header name" aria-invalid={nameError || apiKeys.length ? "true" : undefined} autofocus use:suggestions={{ options: HEADER_NAMES, label: "Header suggestions" }} />
      </label>
      {#if op === "set"}
        <div class="field">
          <span>Value</span>
          <VarField class="input mono" {value} onchange={(v) => (value = v)} placeholder={"{{tenant}}"} label="Header value" {variables} />
        </div>
      {/if}
    </div>
    <!-- Always there, one line high, so an error moves nothing (stable layout). -->
    <p class="field-error" role="alert">
      {#if authorization}
        Every request ends with exactly one Authorization: change it with <button class="link" onclick={toSetAuthorization}>Set authorization…</button>
      {:else if apiKeys.length}
        {header} is the API key of {counted(apiKeys.length, "request")}: change it with <button class="link" onclick={toSetAuthorization}>Set authorization…</button>
      {:else if nameError}
        {nameError}
      {/if}
    </p>
    <MultiEditPlan {scope} {targets} {chosen} {rows} room={3} blocked={ready ? null : "Enter a header name to see which requests change."} />
  </div>
  {#snippet footer()}
    <button class="btn" onclick={() => app.closeSettingHeader(null)}>Cancel</button>
    <button class="btn primary" disabled={!chosen.length} onclick={submit}>
      <SizedLabel text={ready ? actionLabel(action, chosen.length) : removing ? "Remove header" : "Set header"} widest={[actionLabel("Remove from", targets.length), actionLabel("Set on", targets.length), "Nothing to change", "Remove header"]} />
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
  .body > :global(.summary) {
    margin-top: var(--space-1);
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
    height: 16px;
    margin: 0;
    white-space: nowrap;
  }
  .aim {
    font-size: 12px;
    color: var(--muted);
    margin: 0;
  }
</style>

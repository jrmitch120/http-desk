<script lang="ts">
  // The Set header… form (app.settingHeader): a Multi-request edit of one header on every
  // request of a Request file, of a folder and the folders below it, or of the Explorer's
  // selection. Set gives each request the header with the value (added after the last
  // header where missing, changed in place where present, further occurrences dropped,
  // the Headers section turned on); Remove takes every occurrence. The plan
  // (`planHeader`) is shown before anything is written, with Set authorization…'s counts,
  // Replace checkbox and files list (`MultiEditPlan`). The name `Authorization`, and a
  // name some request's API Key auth is sent in, are refused with a way to Set
  // authorization… instead. No undo beyond version control.
  import { app } from "../lib/store.svelte";
  import { counted, HEADER_NAMES } from "../lib/http";
  import { apiKeyHeaderConflicts, applied, headerChangeError, planHeader, type HeaderChange } from "../lib/multiEdit";
  import { suggestions } from "../lib/popup/suggestions.svelte";
  import { textFieldAttrs } from "../lib/textField";
  import VarField from "../lib/codemirror/VarField.svelte";
  import Modal from "./Modal.svelte";
  import Checkbox from "./Checkbox.svelte";
  import SegmentedControl from "./SegmentedControl.svelte";
  import MultiEditPlan, { aim, filesVariables, targetFiles } from "./MultiEditPlan.svelte";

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
  const one = (n: number) => n === 1;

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

<Modal title="Set header" width="640px" onclose={() => app.closeSettingHeader(null)}>
  <div class="body">
    <p class="help">
      {op === "set" ? `Written into ${aimed}, turned on, as its only line of that header.` : `Every line of the header, turned on or off, is removed from ${aimed}.`}
    </p>
    <SegmentedControl
      label="Operation"
      options={[
        { value: "set", label: "Set" },
        { value: "remove", label: "Remove" },
      ]}
      value={op}
      onchange={(v) => (op = v)}
    />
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
    <MultiEditPlan {scope} {targets} {chosen} blocked={ready ? null : "Enter a header name."}>
      {#if op === "set"}
        <span>{counted(plan.set.length, "request")} without {header} {one(plan.set.length) ? "gets" : "get"} it.</span>
        <span>{counted(plan.unchanged.length, "request")} already {one(plan.unchanged.length) ? "has" : "have"} it, and {one(plan.unchanged.length) ? "is" : "are"} left as {one(plan.unchanged.length) ? "it is" : "they are"}.</span>
        <Checkbox checked={replace} onchange={(on) => (replace = on)}>Replace another value on {counted(plan.replace.length, "request")}</Checkbox>
        <span class="help indent">Turned off, repeated, different or in a turned-off Headers section: each ends with exactly one {header}, turned on, in its own place and casing.</span>
      {:else}
        <span>{counted(plan.unchanged.length, "request")} without {header} {one(plan.unchanged.length) ? "is" : "are"} left as {one(plan.unchanged.length) ? "it is" : "they are"}.</span>
        <Checkbox checked={replace} onchange={(on) => (replace = on)}>Replace: remove it from {counted(plan.replace.length, "request")} with it</Checkbox>
        <span class="help indent">Every line of it goes, turned on or off.</span>
      {/if}
    </MultiEditPlan>
  </div>
  {#snippet footer()}
    <button class="btn" onclick={() => app.closeSettingHeader(null)}>Cancel</button>
    <button class="btn primary" disabled={!chosen.length} onclick={submit}>{op === "set" ? "Set header" : "Remove header"}</button>
  {/snippet}
</Modal>

<style>
  .body {
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    align-items: flex-start;
  }
  .fields {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
    gap: 12px;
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
  .help {
    font-size: 12px;
    color: var(--muted);
    margin: 0;
  }
</style>

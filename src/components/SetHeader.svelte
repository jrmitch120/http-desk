<script lang="ts">
  // The Set header… form (app.settingHeader): a Multi-request edit of one header on every
  // request of a Request file, of a folder and the folders below it, or of the Explorer's
  // selection. Set gives each request the header with the value (added after the last
  // header where missing, changed in place where present, further occurrences dropped);
  // Remove takes every occurrence. The plan (`planHeader`) is shown before anything is
  // written, with Set authorization…'s counts, Replace checkbox and files list. The name
  // `Authorization` is refused with a way to Set authorization… instead. No undo beyond
  // version control.
  import { app } from "../lib/store.svelte";
  import { basename, fileVariables, HEADER_NAMES, relativePath } from "../lib/http";
  import { anyAuthConfigurationNames } from "../lib/authReference";
  import { applied, headerChangeError, planHeader, type HeaderChange } from "../lib/multiEdit";
  import { envVariables, makeVarProvider } from "../lib/vars";
  import { suggestions } from "../lib/popup/suggestions.svelte";
  import { textFieldAttrs } from "../lib/textField";
  import VarField from "../lib/codemirror/VarField.svelte";
  import Modal from "./Modal.svelte";
  import Checkbox from "./Checkbox.svelte";
  import SegmentedControl from "./SegmentedControl.svelte";

  const { scope } = app.settingHeader!;
  const where = (path: string) => (app.root ? relativePath(app.root, path).replace(/^\.\//, "") : path);
  const requests = (n: number) => `${n} request${n === 1 ? "" : "s"}`;
  /** What the form is for, as the help line says it. */
  const aim =
    scope.kind === "file"
      ? `every request of ${basename(scope.path)}`
      : scope.kind === "folder"
        ? `every request in ${where(scope.path)}/ and the folders below it`
        : `each of the ${requests(scope.requests.length)} selected`;

  let op = $state<"set" | "remove">("set");
  let name = $state("");
  let value = $state("");
  let replace = $state(true);

  const targets = $derived(app.multiEditTargets(scope));
  const files = $derived([...new Set(targets.map((t) => t.path))]);
  /** Completion in the value comes from the first file's variables (the others' may differ). */
  const variables = $derived.by(() => {
    const doc = files.length ? app.docs[files[0]] : undefined;
    const envSet = files.length ? app.envSetFor(files[0]) : null;
    const authConfigurations = [...new Set(files.flatMap((path) => anyAuthConfigurationNames(app.envSetFor(path))))];
    return makeVarProvider({ env: envVariables(envSet, app.envName), fileVars: doc ? fileVariables(doc.file) : [], headerVars: doc?.file.header.variables ?? [], requestVars: [], envName: app.envName, authConfigurations });
  });

  const change = $derived<HeaderChange>(op === "set" ? { op, name, value } : { op, name });
  /** Why the name can't be used; nothing is said while it is still empty. */
  const error = $derived(name.trim() ? headerChangeError(change) : null);
  const authorization = $derived(name.trim().toLowerCase() === "authorization");
  const ready = $derived(!!name.trim() && !error);
  const plan = $derived(planHeader(targets, change));
  const chosen = $derived(ready ? applied(plan, op === "remove" || replace) : []);
  /** The files that will change, in Explorer order, with how many requests in each. */
  const changes = $derived(
    files.flatMap((path) => {
      const n = chosen.filter((t) => t.path === path).length;
      return n ? [{ path, n }] : [];
    }),
  );
  const shown = $derived(name.trim());
  const total = $derived.by(() => {
    if (!ready) return "Enter a header name.";
    const within = scope.kind === "file" ? basename(scope.path) : null;
    if (!changes.length) return within ? `Nothing in ${within} will change.` : "Nothing will change.";
    const into = changes.length === 1 ? basename(changes[0].path) : `${changes.length} files`;
    return `${requests(chosen.length)} in ${into} will change.`;
  });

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
      {op === "set" ? `Written into ${aim}, turned on, as its only line of that header.` : `Every line of the header, turned on or off, is removed from ${aim}.`}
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
        <input {...textFieldAttrs} class="input mono" bind:value={name} placeholder="X-Tenant" aria-label="Header name" aria-invalid={error ? "true" : undefined} autofocus use:suggestions={{ options: HEADER_NAMES, label: "Header suggestions" }} />
      </label>
      {#if op === "set"}
        <div class="field">
          <span>Value</span>
          <VarField class="input mono" {value} onchange={(v) => (value = v)} placeholder={"{{tenant}}"} label="Header value" {variables} />
        </div>
      {/if}
    </div>
    {#if error}
      <p class="field-error" role="alert">
        {#if authorization}
          Authorization is changed with Set authorization…, so every request ends with exactly one.
          <button class="link" style="font: inherit" onclick={toSetAuthorization}>Set authorization…</button>
        {:else}
          {error}
        {/if}
      </p>
    {/if}
    {#if ready}
      <div class="plan">
        {#if op === "set"}
          {#if plan.set.length}
            <span>{requests(plan.set.length)} without {shown} {plan.set.length === 1 ? "gets" : "get"} it.</span>
          {/if}
          {#if plan.unchanged.length}
            {@const one = plan.unchanged.length === 1}
            <span>{requests(plan.unchanged.length)} already {one ? "has" : "have"} it, and {one ? "is" : "are"} left as {one ? "it is" : "they are"}.</span>
          {/if}
          <Checkbox checked={replace} onchange={(on) => (replace = on)}>Replace another value on {requests(plan.replace.length)}</Checkbox>
          <span class="help indent">Turned off, repeated or different: each ends with exactly one {shown}, turned on, in its own place and casing.</span>
        {:else}
          {#if plan.replace.length}
            {@const one = plan.replace.length === 1}
            <span>{requests(plan.replace.length)} with {shown} {one ? "loses" : "lose"} every line of it.</span>
          {/if}
          {#if plan.unchanged.length}
            {@const one = plan.unchanged.length === 1}
            <span>{requests(plan.unchanged.length)} without it {one ? "is" : "are"} left as {one ? "it is" : "they are"}.</span>
          {/if}
        {/if}
      </div>
    {/if}
    <div class="plan">
      <span class="total" role="status">{total}</span>
      {#if scope.kind !== "file" && changes.length}
        <ul class="files" aria-label="Files that will change">
          {#each changes as row (row.path)}
            <li><span class="mono ellipsis">{where(row.path)}</span><span class="count">{requests(row.n)}</span></li>
          {/each}
        </ul>
      {/if}
      <span class="help">
        {scope.kind === "file" ? `${basename(scope.path)} is saved at once, unless it has unsaved edits: then it gets the change and stays unsaved.` : "Each file is saved at once, unless it has unsaved edits: then it gets the change and stays unsaved."}
        There is no undo; use version control to go back.
      </span>
    </div>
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
    margin: 0;
  }
  .plan {
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: flex-start;
    font-size: 13px;
    width: 100%;
  }
  .help {
    font-size: 12px;
    color: var(--muted);
    margin: 0;
  }
  .indent {
    padding-left: 24px;
  }
  .files {
    list-style: none;
    margin: 0;
    padding: 4px 0;
    width: 100%;
    max-height: 180px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: 5px;
  }
  .files li {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding: 3px 10px;
  }
  .files .mono {
    flex: 1;
    min-width: 0;
  }
  .count {
    flex: none;
    font-size: 12px;
    color: var(--muted);
  }
  .total {
    font-weight: 600;
    margin-top: 4px;
  }
</style>

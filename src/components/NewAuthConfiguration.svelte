<script lang="ts">
  // The New Auth configuration form, shaped like Rename Auth configuration: a name, checked
  // as it is typed (in its slot under the field: an invalid or taken name says why there,
  // and nothing typed is lost), and the grant, whose fields the new configuration opens
  // with. Creating adds it to the Environments window's copy of the environment; like
  // any edit there, it is written when the window saves.
  import { onMount } from "svelte";
  import { GRANTS, nameError } from "../lib/authConfiguration";
  import { authReferenceText } from "../lib/authReference";
  import { textFieldAttrs } from "../lib/textField";
  import Modal from "./Modal.svelte";
  import Select from "./Select.svelte";

  interface Props {
    /** The environment it goes in. */
    environment: string;
    /** The names its Auth configurations already have. */
    taken: string[];
    /** Called with the name and grant (`Grant Type`) chosen, or null: cancelled. */
    onclose: (choice: { name: string; grant: string } | null) => void;
  }
  let { environment, taken, onclose }: Props = $props();

  let name = $state("");
  let grant = $state(GRANTS[0].value);
  let input: HTMLInputElement | undefined = $state();
  const grantOptions = GRANTS.map((g) => ({ value: g.value, label: g.label }));

  /** Nothing typed yet is no error: the button says what is missing. */
  const error = $derived(name.trim() === "" ? null : nameError(name, taken));
  const ready = $derived(name.trim() !== "" && !error);

  onMount(() => input?.focus());

  function submit() {
    if (ready) onclose({ name: name.trim(), grant });
  }
</script>

<Modal title="New Auth configuration" target={environment} size="form" anchor="top" note="Saved with the environments" onsubmit={submit} onclose={() => onclose(null)}>
  <div class="body">
    <div class="field">
      <label class="label" for="auth-new-name">Name</label>
      <input
        {...textFieldAttrs}
        id="auth-new-name"
        class="input mono"
        placeholder="e.g. api"
        bind:this={input}
        bind:value={name}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={error ? "auth-new-name-error" : "auth-new-name-help"}
      />
      <!-- One slot for the help and the error over it, so an error moves nothing (stable layout). -->
      <div class="slot">
        <span class="help" id="auth-new-name-help" class:hidden={!!error}>Requests use it as <code>{authReferenceText(name.trim() || "name")}</code></span>
        <span class="field-error" id="auth-new-name-error" role="alert">{error ?? ""}</span>
      </div>
    </div>
    <div class="field">
      <span class="label">Grant type</span>
      <Select class="grant" options={grantOptions} value={grant} onchange={(v) => (grant = v)} label="Grant type" />
    </div>
  </div>
  {#snippet footer()}
    <button class="btn" onclick={() => onclose(null)}>Cancel</button>
    <button class="btn primary" disabled={!ready} onclick={submit}>{name.trim() ? "Create" : "Enter a name"}</button>
  {/snippet}
</Modal>

<style>
  .body {
    padding: var(--space-4);
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .label {
    font-size: 12px;
    color: var(--muted);
  }
  .input,
  .field :global(.grant) {
    width: 100%;
  }
  .help {
    font-size: 12px;
    color: var(--muted);
  }
  .help code {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .field-error {
    font-size: 12px;
    color: var(--danger);
  }
  .slot {
    display: grid;
  }
  .slot > * {
    grid-area: 1 / 1;
  }
  .hidden {
    visibility: hidden;
  }
</style>

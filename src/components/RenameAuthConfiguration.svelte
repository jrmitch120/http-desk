<script lang="ts">
  // The Rename Auth configuration form (app.authRenaming), modelled on Rename variable: a
  // new name for an Auth configuration of one folder's env file and, with "Update
  // references", a preview of exactly the Request files the rename changes
  // (`app.authRenamePlan`: those that get the configuration from that env file, ADR 0004).
  // There is no undo beyond version control, so the preview is shown before anything is written.
  import { onMount } from "svelte";
  import { app } from "../lib/store.svelte";
  import { errorMessage } from "../lib/api";
  import { folderLabel } from "../lib/envFolders";
  import { counted } from "../lib/http";
  import { authRenameNameError } from "../lib/authRename";
  import type { RenamePreviewRow } from "../lib/rename";
  import type { EnvironmentSet } from "../lib/types";
  import Modal from "./Modal.svelte";
  import Checkbox from "./Checkbox.svelte";
  import Banner from "./Banner.svelte";
  import Summary from "./Summary.svelte";
  import { textFieldAttrs } from "../lib/textField";

  const { name: old, dir, environment } = app.authRenaming!;
  let name = $state(old);
  let references = $state(true);
  let input: HTMLInputElement | undefined = $state();
  /** The folder's own env files, where the new name must be free: null while reading. */
  let pair = $state<EnvironmentSet | null>(null);
  /** The files the rename rewrites: null while searching. */
  let files = $state<RenamePreviewRow[] | null>(null);
  let searchError = $state<string | null>(null);

  const error = $derived(name.trim() === "" ? null : authRenameNameError(name, old, pair, environment));
  const ready = $derived(!!name.trim() && name.trim() !== old && !error && pair !== null && (!references || files !== null));
  const reference = (member: string) => `$auth.${member}("${old}")`;
  /** What Update references will do, as the Summary's heading. */
  const heading = $derived(
    files === null ? `Searching for ${reference("token")}…` : !files.length ? `No request refers to ${reference("token")}.` : `Every ${reference("token")} and ${reference("idToken")} is updated in ${counted(files.length, "file")}.`,
  );

  onMount(() => {
    input?.select();
    app.authRenamePlan(old, dir).then(
      (plan) => ([pair, files] = [plan.pair, plan.files]),
      (e) => (searchError = errorMessage(e)),
    );
  });

  function submit() {
    if (!ready) return;
    app.closeAuthRenaming({ name: name.trim(), references });
  }
</script>

<Modal title="Rename Auth configuration" width="520px" anchor="top" note={references && files?.length ? "Files are saved at once, unless they have unsaved edits. There is no undo." : undefined} onclose={() => app.closeAuthRenaming(null)}>
  <div class="body">
    <div class="field">
      <label class="label" for="auth-rename-name">New name</label>
      <input
        {...textFieldAttrs}
        id="auth-rename-name"
        class="input mono"
        bind:this={input}
        bind:value={name}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={error ? "auth-rename-name-error" : undefined}
        onkeydown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          submit();
        }}
      />
      <!-- One slot for the help and the error over it, so an error moves nothing (stable layout). -->
      <div class="slot">
        <span class="help" class:hidden={!!error}>Renamed in every environment that has it, in the env file of {folderLabel(dir)}. Saved at once.</span>
        <span class="field-error" id="auth-rename-name-error" role="alert">{error ?? ""}</span>
      </div>
    </div>
    <div class="field">
      <Checkbox checked={references} onchange={(on) => (references = on)}>Update references</Checkbox>
      {#if references}
        {#if searchError}
          <Banner severity="error" inline>Could not search for references: {searchError}</Banner>
        {:else}
          <Summary {heading} tone={files?.length ? undefined : "muted"} files={files?.length ? { files, label: "Files to update" } : null} label="References to update" />
        {/if}
      {/if}
    </div>
  </div>
  {#snippet footer()}
    <button class="btn" onclick={() => app.closeAuthRenaming(null)}>Cancel</button>
    <button class="btn primary" disabled={!ready} onclick={submit}>Rename</button>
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
    align-items: flex-start;
  }
  .field > :global(.summary) {
    align-self: stretch;
  }
  .label {
    font-size: 12px;
    color: var(--muted);
  }
  .input {
    width: 100%;
  }
  .help {
    font-size: 12px;
    color: var(--muted);
  }
  .field-error {
    font-size: 12px;
    color: var(--danger);
  }
  .slot {
    display: grid;
    width: 100%;
  }
  .slot > * {
    grid-area: 1 / 1;
  }
  .hidden {
    visibility: hidden;
  }
</style>

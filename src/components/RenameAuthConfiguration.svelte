<script lang="ts">
  // The Rename Auth configuration form (app.authRenaming), modelled on Rename variable: a
  // new name for an Auth configuration of one folder's env file and, with "Update
  // references", a preview of exactly the Request files the rename changes
  // (`app.authRenamePlan`: those that get the configuration from that env file, ADR 0004).
  // There is no undo beyond version control, so the preview is shown before anything is written.
  import { onMount } from "svelte";
  import { app } from "../lib/store.svelte";
  import { errorMessage } from "../lib/api";
  import { relativePath } from "../lib/http";
  import { folderLabel } from "../lib/envFolders";
  import { authRenameNameError } from "../lib/authRename";
  import type { RenamePreviewRow } from "../lib/rename";
  import type { EnvironmentSet } from "../lib/types";
  import Modal from "./Modal.svelte";
  import Checkbox from "./Checkbox.svelte";
  import Banner from "./Banner.svelte";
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
  const where = (path: string) => (app.root ? relativePath(app.root, path) : path);
  const reference = (member: string) => `$auth.${member}("${old}")`;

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

<Modal title="Rename Auth configuration" width="480px" onclose={() => app.closeAuthRenaming(null)}>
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
      {#if error}<span class="field-error" id="auth-rename-name-error" role="alert">{error}</span>{/if}
      <span class="help">Renamed in every environment that has it, in the env file of {folderLabel(dir)}. Saved at once.</span>
    </div>
    <div class="field">
      <Checkbox checked={references} onchange={(on) => (references = on)}>Update references</Checkbox>
      {#if references}
        {#if searchError}
          <Banner severity="error" inline>Could not search for references: {searchError}</Banner>
        {:else if files === null}
          <span class="help">Searching for <span class="mono">{reference("token")}</span>…</span>
        {:else if !files.length}
          <span class="help">No request refers to <span class="mono">{reference("token")}</span>.</span>
        {:else}
          <span class="help">Every <span class="mono">{reference("token")}</span> and <span class="mono">{reference("idToken")}</span> in:</span>
          <ul class="files" aria-label="Files to update">
            {#each files as row (row.path)}
              <li><span class="mono ellipsis">{where(row.path)}</span><span class="count">{row.detail}</span></li>
            {/each}
          </ul>
          <span class="help">Files are saved at once, except those with unsaved edits: they get the change and stay unsaved. There is no undo; use version control to go back.</span>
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
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: flex-start;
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
</style>

<script lang="ts">
  // The Rename variable form (app.renaming): a new name for a variable of one
  // folder's env files and, with "Update references", a preview of exactly the
  // files the rename changes (`app.renamePlan`: that folder's env values, and the
  // `.http` files in or below it that don't get the name from a nearer folder's
  // env files). There is no undo beyond version control, so the preview is shown
  // before anything is written.
  import { onMount } from "svelte";
  import { app } from "../lib/store.svelte";
  import { errorMessage } from "../lib/api";
  import { folderLabel } from "../lib/envFolders";
  import { renameNameError, renamePreview } from "../lib/rename";
  import type { EnvironmentSet, Usage } from "../lib/types";
  import Modal from "./Modal.svelte";
  import Checkbox from "./Checkbox.svelte";
  import Banner from "./Banner.svelte";
  import Summary from "./Summary.svelte";
  import { counted } from "../lib/http";
  import { textFieldAttrs } from "../lib/textField";

  const { name: old, dir } = app.renaming!;
  let name = $state(old);
  let references = $state(true);
  let input: HTMLInputElement | undefined = $state();
  /** The folder's own env files, where the new name must be free: null while reading. */
  let pair = $state<EnvironmentSet | null>(null);
  /** The usages the rename rewrites: null while searching. */
  let usages = $state<Usage[] | null>(null);
  let searchError = $state<string | null>(null);

  const error = $derived(renameNameError(name.trim(), old, pair));
  const preview = $derived(usages ? renamePreview(usages) : []);
  const written = `{{${old}}}`;
  /** What Update references will do, as the Summary's heading. */
  const heading = $derived(usages === null ? `Searching for ${written}…` : !preview.length ? `Nothing references ${written}.` : `Every ${written} is updated in ${counted(preview.length, "file")}.`);
  const ready = $derived(!!name.trim() && name.trim() !== old && !error && pair !== null && (!references || usages !== null));

  onMount(() => {
    input?.select();
    app.renamePlan(old, dir).then(
      (plan) => ([pair, usages] = [plan.pair, plan.usages]),
      (e) => (searchError = errorMessage(e)),
    );
  });

  function submit() {
    if (!ready) return;
    app.closeRenaming({ name: name.trim(), usages: references ? usages : null });
  }
</script>

<Modal title="Rename variable" width="520px" anchor="top" note={references && preview.length ? "Files are saved at once, unless they have unsaved edits. There is no undo." : undefined} onclose={() => app.closeRenaming(null)}>
  <div class="body">
    <div class="field">
      <label class="label" for="rename-name">New name</label>
      <input
        {...textFieldAttrs}
        id="rename-name"
        class="input mono"
        bind:this={input}
        bind:value={name}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={error ? "rename-name-error" : undefined}
        onkeydown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          submit();
        }}
      />
      <!-- One slot for the help and the error over it, so an error moves nothing (stable layout). -->
      <div class="slot">
        <span class="help" class:hidden={!!error}>Renamed in Shared and every environment that has it, in the env files of {folderLabel(dir)}.</span>
        <span class="field-error" id="rename-name-error" role="alert">{error ?? ""}</span>
      </div>
    </div>
    <div class="field">
      <Checkbox checked={references} onchange={(on) => (references = on)}>Update references</Checkbox>
      {#if references}
        {#if searchError}
          <Banner severity="error" inline>Could not search for references: {searchError}</Banner>
        {:else}
          <Summary {heading} tone={preview.length ? undefined : "muted"} files={preview.length ? { files: preview, label: "Files to update" } : null} label="References to update" />
        {/if}
      {/if}
    </div>
  </div>
  {#snippet footer()}
    <button class="btn" onclick={() => app.closeRenaming(null)}>Cancel</button>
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

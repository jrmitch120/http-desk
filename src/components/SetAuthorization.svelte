<script lang="ts">
  // The Set authorization… form (app.settingAuthorization): a Multi-request edit on every
  // request of a Request file, of a folder and the folders below it, or of the Explorer's
  // selection. It is the request's own Authorization editor, every type, bound to a
  // scratch authorization, with the plan (`planAuthorization`, `MultiEditPlan`) shown
  // before anything is written: the requests that get it, those that already have it
  // (left alone), those with another one, under Replace, and those whose env file has no
  // Auth configuration of the chosen name in any environment, warned about by env file,
  // each group unticked until the user ticks it. There is no undo beyond version control.
  import { app } from "../lib/store.svelte";
  import { counted, newRequest } from "../lib/http";
  import { wholeAuthReference } from "../lib/authReference";
  import { authType, type AuthType } from "../lib/authorization";
  import { applied, planAuthorization, warningGroups } from "../lib/multiEdit";
  import { folderLabel } from "../lib/envFolders";
  import type { Auth } from "../lib/types";
  import Modal from "./Modal.svelte";
  import Checkbox from "./Checkbox.svelte";
  import AuthEditor from "./AuthEditor.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import MultiEditPlan, { aim, filesConfigurations, filesVariables, targetFiles } from "./MultiEditPlan.svelte";

  const { scope } = app.settingAuthorization!;

  let auth = $state<Auth>(newRequest().auth);
  let replace = $state(true);
  /** The warning groups ticked, by the folder of their env file: their requests get it too. */
  let ticked = $state<string[]>([]);
  /** The type the editor shows: OAuth 2.0 before a configuration is picked writes nothing yet. */
  let shownType = $state<AuthType>("none");
  const picking = $derived(shownType === "oauth2" && authType(auth) !== "oauth2");

  const targets = $derived(app.multiEditTargets(scope));
  const aimed = $derived(aim(scope, targets));
  const files = $derived(targetFiles(targets));
  /** The Auth configurations of the targets' env files, in any environment: for several env files, the union. */
  const configurations = $derived(filesConfigurations(files));
  /** Completion in the editor's fields: every target file's variables. */
  const variables = $derived(filesVariables(files));

  const plan = $derived(planAuthorization(targets, auth));
  const chosen = $derived(applied(plan, replace, ticked));
  const configuration = $derived(wholeAuthReference(auth.token)?.name ?? "");
  const removing = $derived(auth.kind === "none");
  const one = (n: number) => n === 1;

  /**
   * The warning groups to keep room for while OAuth 2.0 is shown, so picking a
   * configuration moves nothing (stable layout): each env file's folder that lacks one
   * of the configurations offered, with its requests warned about (or, until they are,
   * those that would be), and whether it is warned about now.
   */
  const groups = $derived.by(() => {
    const warned = warningGroups(plan.warned);
    const folders = new Map<string, typeof targets>();
    for (const t of targets) {
      if (!t.env || configurations.every((c) => t.env!.configurations.includes(c))) continue;
      folders.set(t.env.folder, [...(folders.get(t.env.folder) ?? []), t]);
    }
    for (const g of warned) if (!folders.has(g.folder)) folders.set(g.folder, g.targets);
    return [...folders].map(([folder, all]) => {
      const now = warned.find((g) => g.folder === folder);
      return { folder, targets: now?.targets ?? all, shown: !!now };
    });
  });

  function tick(folder: string, on: boolean) {
    ticked = on ? [...ticked, folder] : ticked.filter((f) => f !== folder);
  }

  function submit() {
    if (!chosen.length || picking) return;
    app.closeSettingAuthorization({ auth: $state.snapshot(auth) as Auth, replace, warned: ticked.filter((f) => groups.some((g) => g.shown && g.folder === f)) });
  }
</script>

<Modal title="Set authorization" width="760px" onclose={() => app.closeSettingAuthorization(null)}>
  <div class="body">
    <p class="help">Written into {aimed} as its only authorization, turned on.</p>
    <div class="editor">
      <AuthEditor bind:auth bind:shownType {variables} filePath={files[0] ?? null} envName={app.envName} {configurations} toggleable={false} onleave={() => app.closeSettingAuthorization(null)} />
    </div>
    <MultiEditPlan {scope} {targets} {chosen} blocked={picking ? "Choose an Auth configuration." : null}>
      <span>{counted(plan.set.length, "request")} without authorization {one(plan.set.length) ? "gets" : "get"} it.</span>
      <span>
        {#if removing}
          {counted(plan.unchanged.length, "request")} without authorization {one(plan.unchanged.length) ? "is" : "are"} left as {one(plan.unchanged.length) ? "it is" : "they are"}.
        {:else}
          {counted(plan.unchanged.length, "request")} already {one(plan.unchanged.length) ? "has" : "have"} it, and {one(plan.unchanged.length) ? "is" : "are"} left as {one(plan.unchanged.length) ? "it is" : "they are"}.
        {/if}
      </span>
      <Checkbox checked={replace} onchange={(on) => (replace = on)}>Replace another authorization on {counted(plan.replace.length, "request")}</Checkbox>
      <span class="help indent">Turned off, hand-written (such as <span class="mono">Digest …</span>) or different: each is replaced, so a request ends with exactly one.</span>
      {#if shownType === "oauth2" && groups.length}
        <div class="warnings" role="group" aria-label="Without the Auth configuration">
          {#each groups as group (group.folder)}
            {@const n = group.targets.length}
            {@const names = group.targets.map((t) => t.request.name || t.request.url).join(", ")}
            <div class="warning" class:hidden={!group.shown}>
              <!-- Two lines, whatever the names: picking another configuration moves nothing. The tooltip has them all. -->
              <span class="clamped" use:tooltip={names}>
                {counted(n, "request")} in {folderLabel(group.folder)}
                {one(n) ? "has" : "have"} no Auth configuration named <span class="mono">{configuration}</span>:
                {names}
              </span>
              <Checkbox checked={ticked.includes(group.folder)} onchange={(on) => tick(group.folder, on)}>
                Set it on {one(n) ? "that request" : `those ${n} requests`} in {folderLabel(group.folder)} too
              </Checkbox>
            </div>
          {/each}
        </div>
      {/if}
    </MultiEditPlan>
  </div>
  {#snippet footer()}
    <button class="btn" onclick={() => app.closeSettingAuthorization(null)}>Cancel</button>
    <button class="btn primary" disabled={!chosen.length || picking} onclick={submit}>Set authorization</button>
  {/snippet}
</Modal>

<style>
  .body {
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .editor {
    border: 1px solid var(--border);
    border-radius: 5px;
    overflow: hidden;
  }
  .help {
    font-size: 12px;
    color: var(--muted);
    margin: 0;
  }
  .warnings {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 100%;
  }
  .warning {
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: flex-start;
    padding: 8px 10px;
    border-left: 3px solid var(--warning);
    background: color-mix(in srgb, var(--warning) 8%, transparent);
    border-radius: 3px;
    box-sizing: border-box;
  }
  .clamped {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    line-height: 18px;
    height: 36px;
  }
  .hidden {
    visibility: hidden;
  }
</style>

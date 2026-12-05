<script lang="ts">
  // The Set authorization… form (app.settingAuthorization): a Multi-request edit on every
  // request of a Request file, of a folder and the folders below it, or of the Explorer's
  // selection. It is the request's own Authorization editor, every type, bound to a
  // scratch authorization, with the plan (`planAuthorization`) shown before anything is
  // written: the requests that get it, those that already have it (left alone), those
  // with another one, under Replace, and those whose env file has no Auth configuration
  // of the chosen name in any environment, warned about and unticked. Then the files that
  // will change, with how many requests in each. There is no undo beyond version control.
  import { app } from "../lib/store.svelte";
  import { basename, fileVariables, newRequest, relativePath } from "../lib/http";
  import { anyAuthConfigurationNames, authType, wholeAuthReference, type AuthType } from "../lib/authReference";
  import { applied, planAuthorization, warningGroups } from "../lib/multiEdit";
  import { folderLabel } from "../lib/envFolders";
  import { envVariables, makeVarProvider } from "../lib/vars";
  import type { Auth } from "../lib/types";
  import Modal from "./Modal.svelte";
  import Checkbox from "./Checkbox.svelte";
  import AuthEditor from "./AuthEditor.svelte";

  const { scope } = app.settingAuthorization!;
  const where = (path: string) => (app.root ? relativePath(app.root, path).replace(/^\.\//, "") : path);
  const requests = (n: number) => `${n} request${n === 1 ? "" : "s"}`;
  /** What the form is for, as the help line says it. */
  const aim =
    scope.kind === "file"
      ? `every request of ${basename(scope.path)}`
      : scope.kind === "folder"
        ? `every request in ${where(scope.path)}/ and the folders below it`
        : `each of the ${requests(scope.requests.length)} selected`;

  let auth = $state<Auth>(newRequest().auth);
  let replace = $state(true);
  /** Whether the requests warned about get it too: unticked until the user ticks them. */
  let warned = $state(false);
  /** The type the editor shows: OAuth 2.0 before a configuration is picked writes nothing yet. */
  let shownType = $state<AuthType>("none");
  const picking = $derived(shownType === "oauth2" && authType(auth) !== "oauth2");

  const targets = $derived(app.multiEditTargets(scope));
  const files = $derived([...new Set(targets.map((t) => t.path))]);
  /** The Auth configurations of the targets' env files, in any environment: for several env files, the union. */
  const configurations = $derived([...new Set(files.flatMap((path) => anyAuthConfigurationNames(app.envSetFor(path))))]);
  /** Completion in the editor's fields comes from the first file's variables (the others' may differ). */
  const variables = $derived.by(() => {
    const doc = files.length ? app.docs[files[0]] : undefined;
    const envSet = files.length ? app.envSetFor(files[0]) : null;
    return makeVarProvider({ env: envVariables(envSet, app.envName), fileVars: doc ? fileVariables(doc.file) : [], headerVars: doc?.file.header.variables ?? [], requestVars: [], envName: app.envName, authConfigurations: configurations });
  });

  const plan = $derived(planAuthorization(targets, auth));
  const chosen = $derived(applied(plan, replace, warned));
  /** The files that will change, in Explorer order, with how many requests in each. */
  const changes = $derived(
    files.flatMap((path) => {
      const n = chosen.filter((t) => t.path === path).length;
      return n ? [{ path, n }] : [];
    }),
  );
  const configuration = $derived(wholeAuthReference(auth.token)?.name ?? "");
  const removing = $derived(auth.kind === "none");
  const total = $derived.by(() => {
    if (picking) return "Choose an Auth configuration.";
    const within = scope.kind === "file" ? basename(scope.path) : null;
    if (!changes.length) return within ? `Nothing in ${within} will change.` : "Nothing will change.";
    const into = changes.length === 1 ? basename(changes[0].path) : `${changes.length} files`;
    return `${requests(chosen.length)} in ${into} will change.`;
  });

  function submit() {
    if (!chosen.length || picking) return;
    app.closeSettingAuthorization({ auth: $state.snapshot(auth) as Auth, replace, warned });
  }
</script>

<Modal title="Set authorization" width="760px" onclose={() => app.closeSettingAuthorization(null)}>
  <div class="body">
    <p class="help">Written into {aim} as its only authorization, turned on.</p>
    <div class="editor">
      <AuthEditor bind:auth bind:shownType {variables} filePath={files[0] ?? null} envName={app.envName} {configurations} toggleable={false} />
    </div>
    <div class="plan">
      {#if plan.set.length}
        <span>{requests(plan.set.length)} without authorization {plan.set.length === 1 ? "gets" : "get"} it.</span>
      {/if}
      {#if plan.unchanged.length}
        {@const one = plan.unchanged.length === 1}
        <span>
          {#if removing}
            {requests(plan.unchanged.length)} without authorization {one ? "is" : "are"} left as {one ? "it is" : "they are"}.
          {:else}
            {requests(plan.unchanged.length)} already {one ? "has" : "have"} it, and {one ? "is" : "are"} left as {one ? "it is" : "they are"}.
          {/if}
        </span>
      {/if}
      <Checkbox checked={replace} onchange={(on) => (replace = on)}>Replace another authorization on {requests(plan.replace.length)}</Checkbox>
      <span class="help indent">Turned off, hand-written (such as <span class="mono">Digest …</span>) or different: each is replaced, so a request ends with exactly one.</span>
      {#if plan.warned.length}
        <div class="warning" role="group" aria-label="Without the Auth configuration">
          {#each warningGroups(plan.warned) as group (group.folder)}
            {@const n = group.targets.length}
            <span>
              {requests(n)} in {folderLabel(group.folder)}
              {n === 1 ? "has" : "have"} no Auth configuration named <span class="mono">{configuration}</span>:
              {group.targets.map((t) => t.request.name || t.request.url).join(", ")}
            </span>
          {/each}
          <Checkbox checked={warned} onchange={(on) => (warned = on)}>Set it on {plan.warned.length === 1 ? "that request" : `those ${plan.warned.length} requests`} too</Checkbox>
        </div>
      {/if}
      <span class="total" role="status">{total}</span>
      {#if scope.kind !== "file" && changes.length && !picking}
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
  .plan {
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: flex-start;
    font-size: 13px;
  }
  .help {
    font-size: 12px;
    color: var(--muted);
    margin: 0;
  }
  .indent {
    padding-left: 24px;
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
    width: 100%;
    box-sizing: border-box;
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

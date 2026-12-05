<script lang="ts">
  // The Set authorization… form (app.settingAuthorization): a Multi-request edit on every
  // request of a Request file. It is the request's own Authorization editor, every type,
  // bound to a scratch authorization, with the plan (`planAuthorization`) shown before
  // anything is written: the requests that get it, those that already have it (left
  // alone), and those with another one, under Replace. There is no undo beyond version control.
  import { app } from "../lib/store.svelte";
  import { basename, fileVariables, newRequest } from "../lib/http";
  import { authType, type AuthType } from "../lib/authReference";
  import { applied, planAuthorization } from "../lib/multiEdit";
  import { envVariables, makeVarProvider } from "../lib/vars";
  import type { Auth } from "../lib/types";
  import Modal from "./Modal.svelte";
  import Checkbox from "./Checkbox.svelte";
  import AuthEditor from "./AuthEditor.svelte";

  const { path } = app.settingAuthorization!;
  const name = basename(path);
  let auth = $state<Auth>(newRequest().auth);
  let replace = $state(true);
  /** The type the editor shows: OAuth 2.0 before a configuration is picked writes nothing yet. */
  let shownType = $state<AuthType>("none");
  const picking = $derived(shownType === "oauth2" && authType(auth) !== "oauth2");

  const envSet = $derived(app.envSetFor(path));
  /** The Auth configurations of the file's env files, in any environment. */
  const configurations = $derived([...new Set((envSet?.environments ?? []).flatMap((e) => (e.authConfigurations ?? []).map((c) => c.name)))]);
  const variables = $derived.by(() => {
    const doc = app.docs[path];
    return makeVarProvider({ env: envVariables(envSet, app.envName), fileVars: doc ? fileVariables(doc.file) : [], headerVars: doc?.file.header.variables ?? [], requestVars: [], envName: app.envName, authConfigurations: configurations });
  });

  const plan = $derived(planAuthorization(app.multiEditTargets(path), auth));
  const changing = $derived(applied(plan, replace).length);
  const requests = (n: number) => `${n} request${n === 1 ? "" : "s"}`;
  const removing = $derived(auth.kind === "none");

  function submit() {
    if (!changing || picking) return;
    app.closeSettingAuthorization({ auth: $state.snapshot(auth) as Auth, replace });
  }
</script>

<Modal title="Set authorization" width="760px" onclose={() => app.closeSettingAuthorization(null)}>
  <div class="body">
    <p class="help">Written into every request of <span class="mono">{name}</span> as its only authorization, turned on.</p>
    <div class="editor">
      <AuthEditor bind:auth bind:shownType {variables} filePath={path} envName={app.envName} {configurations} toggleable={false} />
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
      <span class="total" role="status">{picking ? "Choose an Auth configuration." : changing ? `${requests(changing)} in ${name} will change.` : `Nothing in ${name} will change.`}</span>
      <span class="help">
        {name} is saved at once, unless it has unsaved edits: then it gets the change and stays unsaved. There is no undo; use version control to go back.
      </span>
    </div>
  </div>
  {#snippet footer()}
    <button class="btn" onclick={() => app.closeSettingAuthorization(null)}>Cancel</button>
    <button class="btn primary" disabled={!changing || picking} onclick={submit}>Set authorization</button>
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
  .total {
    font-weight: 600;
    margin-top: 4px;
  }
</style>

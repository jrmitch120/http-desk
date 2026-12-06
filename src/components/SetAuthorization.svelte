<script lang="ts">
  // The Set authorization… form (app.settingAuthorization): a Multi-request edit on every
  // request of a Request file, of a folder and the folders below it, or of the Explorer's
  // selection. It is the request's own Authorization editor, every type, bound to a
  // scratch authorization, with the plan (`planAuthorization`, `MultiEditPlan`) shown
  // before anything is written: the requests that get it, those that already have it
  // (left alone), those with another one, under Replace (No Auth has no Replace: like Set
  // header…'s Remove, every request with any authorization loses it), and those whose env file has no
  // Auth configuration of the chosen name in any environment, warned about by env file,
  // each group unticked until the user ticks it: one row each in its Summary, empty
  // groups left out. It opens with no type chosen, so nothing (No Auth's removal
  // included) is planned or applied until the user picks one. There is no undo beyond
  // version control.
  import { onMount, tick as settled } from "svelte";
  import { app } from "../lib/store.svelte";
  import { counted, newRequest } from "../lib/http";
  import { wholeAuthReference } from "../lib/authReference";
  import { authType, type AuthType } from "../lib/authorization";
  import { applied, planAuthorization, warningGroups } from "../lib/multiEdit";
  import { folderLabel } from "../lib/envFolders";
  import type { Auth } from "../lib/types";
  import Modal from "./Modal.svelte";
  import AuthEditor from "./AuthEditor.svelte";
  import SizedLabel from "./SizedLabel.svelte";
  import MultiEditPlan, { type PlanRow, actionLabel, filesConfigurations, filesVariables, itemsOf, SAVE_NOTE, targetFiles, targetLabel, verb } from "./MultiEditPlan.svelte";

  const { scope } = app.settingAuthorization!;

  let auth = $state<Auth>(newRequest().auth);
  /** No type is chosen when the dialog opens: nothing is planned, and nothing applies, until one is (No Auth included). */
  let typeChosen = $state(false);
  let replace = $state(true);
  /** The warning groups ticked, by the folder of their env file: their requests get it too. */
  let ticked = $state<string[]>([]);
  /** The type the editor shows: OAuth 2.0 before a configuration is picked writes nothing yet. */
  let shownType = $state<AuthType>("none");
  const picking = $derived(shownType === "oauth2" && authType(auth) !== "oauth2");
  /** Nothing to plan yet: no type chosen, or OAuth 2.0 with no configuration picked. */
  const pending = $derived(!typeChosen || picking);

  const targets = $derived(app.multiEditTargets(scope));
  const target = $derived(targetLabel(scope, targets));
  const files = $derived(targetFiles(targets));
  /** The Auth configurations of the targets' env files, in any environment: for several env files, the union. */
  const configurations = $derived(filesConfigurations(files));
  /** Completion in the editor's fields: every target file's variables. */
  const variables = $derived(filesVariables(files));

  const plan = $derived(planAuthorization(targets, auth));
  const chosen = $derived(applied(plan, replace, ticked));
  const configuration = $derived(wholeAuthReference(auth.token)?.name ?? "");
  const removing = $derived(auth.kind === "none");

  /** The requests warned about, by the folder of their env file: one row each, with its tick. */
  const groups = $derived(warningGroups(plan.warned));

  function tick(folder: string, on: boolean) {
    ticked = on ? [...ticked, folder] : ticked.filter((f) => f !== folder);
  }

  /** The plan's groups, as the Summary's rows: empty ones left out. */
  const rows = $derived.by((): PlanRow[] => {
    const rows: PlanRow[] = [];
    const requests = (list: readonly unknown[]) => counted(list.length, "request");
    if (plan.set.length)
      rows.push(
        removing
          ? { key: "set", changes: true, count: requests(plan.set), items: itemsOf(plan.set), text: verb(plan.set.length, "has authorization, and loses it.", "have authorization, and lose it."), detail: "Turned on or off, hand-written (such as Digest …) included." }
          : { key: "set", changes: true, count: requests(plan.set), items: itemsOf(plan.set), text: verb(plan.set.length, "has no authorization, and gets it.", "have no authorization, and get it.") },
      );
    if (plan.replace.length) {
      const replacing = plan.replace.length;
      const fate = replace ? verb(replacing, "is replaced with this one", "are replaced with this one") : verb(replacing, "is left as it is", "are left as they are");
      rows.push({
        key: "replace",
        changes: replace,
        count: requests(plan.replace),
        items: itemsOf(plan.replace),
        text: `${verb(replacing, "has another authorization", "have another authorization")}, and ${fate}.`,
        detail: "Turned off, hand-written (such as Digest …) or different. Each request ends with exactly one authorization.",
        option: { label: "Replace", checked: replace, onchange: (on) => (replace = on) },
      });
    }
    for (const group of groups) {
      const warned = group.targets.length;
      rows.push({
        key: `warned:${group.folder}`,
        tone: "warning",
        changes: ticked.includes(group.folder),
        count: counted(warned, "request"),
        items: itemsOf(group.targets),
        text: `in ${folderLabel(group.folder)} ${verb(warned, "has", "have")} no Auth configuration named ${configuration}.`,
        option: { label: "Set anyway", checked: ticked.includes(group.folder), onchange: (on) => tick(group.folder, on) },
      });
    }
    if (plan.unchanged.length)
      rows.push({
        key: "unchanged",
        tone: "muted",
        count: requests(plan.unchanged),
        items: itemsOf(plan.unchanged),
        text: removing ? verb(plan.unchanged.length, "has none, and is left as it is.", "have none, and are left as they are.") : verb(plan.unchanged.length, "already has it, and is left as it is.", "already have it, and are left as they are."),
      });
    return rows;
  });
  const action = $derived(removing ? "Remove from" : "Set on");
  /** The primary button before there is a plan: what to do first. */
  const CHOOSE_TYPE = "Choose a type";
  const CHOOSE_CONFIGURATION = "Choose an Auth configuration";

  let editor: AuthEditor | undefined = $state();
  // Focus goes to the first field needing an answer: the Type list, then, once OAuth 2.0
  // is chosen with several Auth configurations, the one to pick.
  $effect(() => {
    if (picking) void settled().then(() => editor?.focusConfiguration());
  });
  onMount(() => editor?.focusType());

  function submit() {
    if (!chosen.length || pending) return;
    app.closeSettingAuthorization({ auth: $state.snapshot(auth) as Auth, replace, warned: ticked.filter((f) => groups.some((g) => g.folder === f)) });
  }
</script>

<Modal title="Set authorization" {target} size="form" anchor="top" note={SAVE_NOTE} onsubmit={submit} onclose={() => app.closeSettingAuthorization(null)}>
  <div class="body">
    <AuthEditor bind:this={editor} bind:auth bind:shownType bind:typeChosen {variables} filePath={files[0] ?? null} envName={app.envName} {configurations} toggleable={false} compact onenter={submit} onleave={() => app.closeSettingAuthorization(null)} />
    {#if !pending}<MultiEditPlan {targets} {chosen} {rows} />{/if}
  </div>
  {#snippet footer()}
    <button class="btn" onclick={() => app.closeSettingAuthorization(null)}>Cancel</button>
    <button class="btn primary" disabled={!chosen.length || pending} onclick={submit}>
      <SizedLabel text={!typeChosen ? CHOOSE_TYPE : picking ? CHOOSE_CONFIGURATION : actionLabel(action, chosen.length)} widest={[actionLabel("Remove from", targets.length), actionLabel("Set on", targets.length), "Nothing to change", CHOOSE_TYPE, CHOOSE_CONFIGURATION]} />
    </button>
  {/snippet}
</Modal>

<style>
  .body {
    padding: var(--space-4);
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
</style>

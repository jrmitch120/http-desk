<script lang="ts">
  // The Auth configurations of one environment, in the Environments modal (#272): the
  // list of its `Security.Auth` entries with create, rename, delete and "Copy to another
  // environment", and the form of the one selected (AuthConfigurationForm.svelte).
  // Everything here edits the modal's copy of the environment set in place: nothing is
  // written until the modal saves, and its dirty state sees these edits like any other.
  // Rename is the exception (#305): it saves at once and updates the references, as
  // Rename variable does (`rename`, RenameAuthConfiguration.svelte).
  //
  // The list is a listbox: the arrow keys select (selection follows focus), and each row
  // says under its name what the configuration is (`configurationKind`), with a mark for
  // one that has problems or that the form only shows. The selected one's header says
  // which env file it is in and how requests use it, and offers Test (#300): a new token
  // with the values in the form, with its status (AuthConfigurationTest.svelte).
  // New Auth configuration is a dialog (NewAuthConfiguration.svelte): a name and a grant.
  import { app, CANCEL } from "../lib/store.svelte";
  import { tick } from "svelte";
  import { configurationErrors, configurationKind, copyConfiguration, GRANTS, newConfiguration, saveProblemsText, type FieldError } from "../lib/authConfiguration";
  import { authReferenceText } from "../lib/authReference";
  import { freshKey } from "../lib/authConfiguration";
  import type { VarProvider } from "../lib/codemirror/setup";
  import { menu, type MenuItem } from "../lib/menu.svelte";
  import { rovingList } from "../lib/rovingList";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import type { AuthConfigurationEntry, EnvironmentSet, Environment } from "../lib/types";
  import AuthConfigurationForm from "./AuthConfigurationForm.svelte";
  import AuthConfigurationTest from "./AuthConfigurationTest.svelte";
  import NewAuthConfiguration from "./NewAuthConfiguration.svelte";
  import Icon from "./Icon.svelte";

  interface Props {
    /** The environment whose configurations these are, in `set`. Bound: it is edited in place. */
    environment: Environment;
    /** The folder's environments as edited: where a copy can go. Bound: a copy is added in place. */
    set: EnvironmentSet;
    /** What a configuration's values can refer to: the environment's variables. */
    variables: VarProvider;
    /** Where the folder's files are, for the hints: `api/` (nothing at the root). */
    filePrefix: string;
    /** Renames configuration `name` of environment `environment`, saving it and updating the references to it. */
    rename: (name: string, environment: string) => void;
    /** The configuration to show first, by name (the one just renamed); else the first. */
    first?: string | null;
    /** The configurations created in this window and not saved yet, by `freshKey`: their problems wait for the user. */
    fresh: Set<string>;
    /** Save was tried with problems: every problem shows. */
    attempted?: boolean;
    /** The window has edits not saved yet. */
    edited?: boolean;
    /**
     * Opens the New Auth configuration dialog when set (a request's "Create Auth
     * configuration…"), and is called with the name of the one created. Bound: it is
     * taken (set back to null) as the dialog opens.
     */
    create?: ((name: string) => void) | null;
  }
  let {
    environment = $bindable(),
    set = $bindable(),
    variables,
    filePrefix,
    rename,
    first = null,
    fresh,
    attempted = false,
    edited = false,
    create = $bindable(null),
  }: Props = $props();

  const configurations = $derived(environment.authConfigurations ?? []);
  /** The configuration whose form shows: the one picked, else `first`, else the first. Held by object. */
  let picked = $state.raw<AuthConfigurationEntry | null>(null);
  const selected = $derived(configurations.find((c) => c === picked) ?? configurations.find((c) => c.name === first) ?? configurations[0] ?? null);
  const others = $derived(set.environments.filter((e) => e !== environment));

  /** What a configuration's values resolve to here, for judging them; null where a variable isn't known. */
  function resolved(text: string): string | null {
    const resolution = variables.resolve(text);
    return resolution.undefined.length || resolution.circular.length || resolution.asked.length ? null : resolution.value;
  }
  const isFresh = (c: AuthConfigurationEntry) => fresh.has(freshKey(environment.name, c.name));
  /** Test was tried while the configuration shown had problems: they all show, as after a Save attempt. Per configuration shown. */
  let testAttempted = $state(false);
  $effect(() => {
    void selected;
    testAttempted = false;
  });
  const shownAttempted = $derived(attempted || testAttempted);
  /** The problems a row is marked for: none yet for one just created, until the user has had a go. */
  const rowErrors = (c: AuthConfigurationEntry) => (isFresh(c) && !(attempted || (testAttempted && c === selected)) ? [] : configurationErrors(c.value, resolved));

  /** Test refused for `errors` of the configuration shown: shows them as Save does, focus in the first. */
  function testProblems(errors: FieldError[]): string {
    testAttempted = true;
    if (selected) void showField(selected.name, errors[0].key);
    return saveProblemsText([{ environment: environment.name, name: selected?.name ?? "", errors }]);
  }

  /** The New Auth configuration dialog, while it is open; `made` is told the name of the one created. */
  let creating = $state<{ made: ((name: string) => void) | null } | null>(null);
  function add() {
    creating = { made: null };
  }
  // A request's "Create Auth configuration…": the dialog, at once.
  $effect(() => {
    if (!create) return;
    creating = { made: create };
    create = null;
  });
  function created(choice: { name: string; grant: string } | null) {
    const made = creating?.made ?? null;
    creating = null;
    if (!choice) return;
    const grant = GRANTS.find((g) => g.value === choice.grant) ?? GRANTS[0];
    environment.authConfigurations = [...configurations, { name: choice.name, value: newConfiguration(grant) }];
    fresh.add(freshKey(environment.name, choice.name));
    picked = environment.authConfigurations.at(-1) ?? null;
    made?.(choice.name);
  }

  // A configuration opens at its top: the pane's scroll doesn't carry over from the last one.
  let detailBody = $state<HTMLElement>();
  $effect(() => {
    void selected;
    if (detailBody) detailBody.scrollTop = 0;
  });

  /** Shows configuration `name` with focus in its field `key` (Save's "2 problems: …"). */
  export async function showField(name: string, key: string) {
    const configuration = configurations.find((c) => c.name === name);
    if (!configuration) return;
    picked = configuration;
    await tick();
    const field = detailBody?.querySelector(`[data-key="${CSS.escape(key)}"]`);
    const control = field?.querySelector<HTMLElement>('[role="textbox"], input, button');
    control?.focus();
    field?.scrollIntoView({ block: "nearest" });
  }

  /** The env file a configuration is in, and a file of its folder, which tells the core whose configurations to use. */
  const sharedFile = $derived(`${filePrefix}http-client.env.json`);
  const tokenFile = $derived(app.root ? `${app.root}/${sharedFile}` : null);

  async function remove(configuration: AuthConfigurationEntry) {
    const r = await app.choose("Delete Auth configuration", `Delete Auth configuration "${configuration.name}" from ${environment.name}? Requests that use it can't be sent with this environment until it exists again.`, [
      CANCEL,
      { label: "Delete", value: "delete", role: "primary", danger: true },
    ]);
    if (r.button !== "delete") return;
    environment.authConfigurations = configurations.filter((c) => c !== configuration);
  }

  /** Copies it into `target`, asking first before replacing one of the same name there. */
  async function copyTo(configuration: AuthConfigurationEntry, target: Environment) {
    if (target.authConfigurations?.some((c) => c.name === configuration.name)) {
      const r = await app.choose("Replace Auth configuration?", `${target.name} already has an Auth configuration named "${configuration.name}".`, [
        CANCEL,
        { label: "Replace", value: "replace", role: "primary", danger: true },
      ]);
      if (r.button !== "replace") return;
    }
    copyConfiguration($state.snapshot(configuration) as AuthConfigurationEntry, target);
    app.toast("success", `Copied "${configuration.name}" to ${target.name}. It uses that environment's variables.`);
  }

  let copyButton = $state<HTMLButtonElement>();
  function copyMenu(e: MouseEvent, configuration: AuthConfigurationEntry) {
    if (menu.isOpenFrom(copyButton)) return menu.close(false);
    const items: MenuItem[] = others.map((target) => ({ label: target.name, icon: "layers", action: () => void copyTo(configuration, target) }));
    menu.show(e, items, { anchor: copyButton, align: "end", label: "Copy to another environment" });
  }
</script>

<div class="auth-configurations">
  <div class="names">
    <div class="names-head">
      <span class="muted">Auth configurations</span>
      <button class="icon-btn" aria-label="New Auth configuration" use:tooltip onclick={add}><Icon name="plus" /></button>
    </div>
    <!-- A listbox (`use:rovingList`, selection follows focus): one Tab stop, the arrow keys select. -->
    <div class="names-list" role="listbox" aria-label="Auth configurations" use:rovingList={{ followFocus: true }}>
      {#each configurations as configuration (configuration)}
        {@const kind = configurationKind(configuration.value)}
        {@const errors = rowErrors(configuration)}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div role="option" tabindex="-1" class="list-row config" class:current={configuration === selected} aria-selected={configuration === selected} onclick={() => (picked = configuration)}>
          <span class="config-text">
            <span class="ellipsis config-name">{configuration.name}</span>
            <span class="ellipsis config-kind">{kind.text}</span>
          </span>
          {#if errors.length}
            <span class="mark error" role="img" aria-label="{errors.length === 1 ? "1 problem" : `${errors.length} problems`}: {errors.map((e) => e.label).join(", ")}" use:tooltip={`${errors.length === 1 ? "1 problem" : `${errors.length} problems`}: ${errors.map((e) => e.label).join(", ")}`}>
              <Icon name="alert" size={14} />
            </span>
          {:else if kind.readOnly}
            <span class="mark" role="img" aria-label={kind.usable ? "Read-only" : "Read-only; requests can't use it"} use:tooltip={kind.usable ? "Read-only: kept as written" : "Read-only, and requests can't use it"}>
              <Icon name="lock" size={13} />
            </span>
          {/if}
        </div>
      {/each}
    </div>
  </div>

  <div class="detail">
    {#if selected}
      {@const kind = configurationKind(selected.value)}
      {#key selected}
        <div class="detail-head">
          <div class="title-row">
            <strong class="ellipsis">{selected.name}</strong>
            <div class="spacer"></div>
            <button class="icon-btn" aria-label="Rename Auth configuration" use:tooltip onclick={() => rename(selected.name, environment.name)}><Icon name="edit" size={14} /></button>
            <button
              bind:this={copyButton}
              class="icon-btn"
              aria-label="Copy to another environment"
              aria-haspopup="menu"
              aria-expanded={menu.isOpenFrom(copyButton)}
              disabled={!others.length}
              use:tooltip
              onclick={(e) => copyMenu(e, selected)}
            >
              <Icon name="copy" size={14} />
            </button>
            <button class="icon-btn danger-hover" aria-label="Delete Auth configuration" use:tooltip onclick={() => remove(selected)}><Icon name="trash" size={14} /></button>
          </div>
          <div class="meta muted">
            In <span class="mono">{sharedFile}</span> ·
            {#if kind.usable}
              Used in a request as <code>{authReferenceText(selected.name)}</code>
            {:else}
              Requests can't use it: {kind.reason}
            {/if}
          </div>
          {#if !kind.readOnly}
            <AuthConfigurationTest
              name={selected.name}
              filePath={tokenFile}
              environment={environment.name}
              {set}
              {edited}
              problems={() => configurationErrors(selected.value, resolved)}
              onproblems={testProblems}
            />
          {/if}
        </div>
        <div class="detail-body" bind:this={detailBody}>
          <AuthConfigurationForm bind:configuration={() => selected, () => {}} bind:environment shared={set.shared} {variables} {filePrefix} fresh={isFresh(selected)} attempted={shownAttempted} />
        </div>
      {/key}
    {:else}
      <div class="none muted">
        <p>{environment.name} has no Auth configurations.</p>
        <p>An Auth configuration says how to get an OAuth token; a request uses it as <code>{authReferenceText("name")}</code>. <button class="link" onclick={add}>Create one</button></p>
      </div>
    {/if}
  </div>
</div>

{#if creating}
  <NewAuthConfiguration environment={environment.name} taken={configurations.map((c) => c.name)} onclose={created} />
{/if}

<style>
  .auth-configurations {
    display: flex;
    flex: 1;
    min-height: 0;
  }
  .names {
    width: 200px;
    flex: none;
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-right: 1px solid var(--border);
  }
  .names-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 6px 6px 14px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    font-weight: 600;
  }
  .names-list {
    overflow: auto;
    padding: 0 0 8px;
    flex: 1;
  }
  .config {
    padding-block: var(--space-1);
  }
  .config-text {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    line-height: 1.35;
  }
  .config-kind {
    font-size: 11px;
    color: var(--muted);
  }
  .mark {
    display: flex;
    flex: none;
    color: var(--muted);
  }
  .mark.error {
    color: var(--danger);
  }
  .detail {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .detail-head {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: 8px 14px 10px;
    border-bottom: 1px solid var(--border);
  }
  .title-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .meta {
    font-size: 11.5px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .detail-body {
    flex: 1;
    overflow: auto;
    padding: 12px 14px 14px;
  }
  .danger-hover:hover {
    color: var(--danger);
  }
  .none {
    padding: 18px 14px;
    font-size: 12px;
    line-height: 1.6;
  }
  .none p {
    margin: 0 0 var(--space-2);
  }
  code {
    font-family: var(--mono);
    font-size: 11.5px;
  }
</style>

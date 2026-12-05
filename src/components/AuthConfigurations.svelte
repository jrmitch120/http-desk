<script lang="ts">
  // The Auth configurations of one environment, in the Environments modal (#272): the
  // list of its `Security.Auth` entries with create, rename, delete and "Copy to another
  // environment", and the form of the one selected (AuthConfigurationForm.svelte).
  // Everything here edits the modal's copy of the environment set in place: nothing is
  // written until the modal saves, and its dirty state sees these edits like any other.
  // Rename is the exception (#305): it saves at once and updates the references, as
  // Rename variable does (`rename`, RenameAuthConfiguration.svelte).
  import { app, CANCEL } from "../lib/store.svelte";
  import { copyConfiguration, nameError, newConfiguration } from "../lib/authConfiguration";
  import { authReferenceText } from "../lib/authReference";
  import type { VarProvider } from "../lib/codemirror/setup";
  import { menu, type MenuItem } from "../lib/menu.svelte";
  import { rovingList } from "../lib/rovingList";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import type { AuthConfigurationEntry, EnvironmentSet, Environment } from "../lib/types";
  import AuthConfigurationForm from "./AuthConfigurationForm.svelte";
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
  }
  let { environment = $bindable(), set = $bindable(), variables, filePrefix, rename, first = null }: Props = $props();

  const configurations = $derived(environment.authConfigurations ?? []);
  /** The configuration whose form shows: the one picked, else `first`, else the first. Held by object. */
  let picked = $state.raw<AuthConfigurationEntry | null>(null);
  const selected = $derived(configurations.find((c) => c === picked) ?? configurations.find((c) => c.name === first) ?? configurations[0] ?? null);
  const others = $derived(set.environments.filter((e) => e !== environment));

  /** Asks for a name until it can be one (or the user gives up): null then. */
  async function askName(title: string, initial: string, taken: string[]): Promise<string | null> {
    const name = (await app.prompt(title, initial, "e.g. api"))?.trim();
    if (name === undefined || name === initial) return null;
    const error = nameError(name, taken);
    if (error) {
      app.toast("error", error);
      return null;
    }
    return name;
  }

  async function add() {
    const name = await askName("New Auth configuration", "", configurations.map((c) => c.name));
    if (!name) return;
    environment.authConfigurations = [...configurations, { name, value: newConfiguration() }];
    picked = environment.authConfigurations.at(-1) ?? null;
  }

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
    <!-- A list (`use:rovingList`): one Tab stop, the arrow keys move, Enter shows the row's configuration. -->
    <div class="names-list" role="list" aria-label="Auth configurations" use:rovingList>
      {#each configurations as configuration (configuration)}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
        <div role="listitem" tabindex="-1" class="list-row" class:current={configuration === selected} aria-current={configuration === selected ? "true" : undefined} onclick={() => (picked = configuration)}>
          <Icon name="lock" size={13} />
          <span class="ellipsis">{configuration.name}</span>
        </div>
      {/each}
    </div>
  </div>

  <div class="detail">
    {#if selected}
      <div class="detail-head">
        <div class="title">
          <strong class="ellipsis">{selected.name}</strong>
          <span class="muted">Used in a request as <code>{authReferenceText(selected.name)}</code></span>
        </div>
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
      <div class="detail-body">
        {#key selected}
          <AuthConfigurationForm bind:configuration={() => selected, () => {}} bind:environment shared={set.shared} {variables} {filePrefix} />
        {/key}
      </div>
    {:else}
      <div class="none muted">
        {environment.name} has no Auth configurations.<br />
        An Auth configuration says how to get an OAuth token; a request uses it as <code>{authReferenceText("name")}</code>.<br />
        <button class="link" onclick={add}>Create one</button>
      </div>
    {/if}
  </div>
</div>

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
  .names-list :global(svg) {
    flex: none;
    color: var(--muted);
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
    align-items: center;
    gap: 6px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--border);
  }
  .title {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .title .muted {
    font-size: 11.5px;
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
    line-height: 1.7;
  }
  code {
    font-family: var(--mono);
    font-size: 11.5px;
  }
</style>

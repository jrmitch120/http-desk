<script lang="ts">
  // An Auth configuration's Acquired token, where it is acted on: under the Auth
  // configuration a request refers to (the Auth editor's OAuth 2.0 pane, #270, #301) and
  // in the configuration's own header in the Environments window (`compact`). Both show
  // the same things: whether a token is held for the environment and when it expires,
  // the token action (Get token, with Get a new token in its menu), Cancel while it runs,
  // why it failed (an identity provider's refusal read out, `providerError`) and the last
  // token request on demand (status, the request with its secrets masked, the identity
  // provider's answer as it came). All of it is the Session's: nothing here is saved.
  //
  // Stable layout: the status line and the actions are always there, and Cancel takes
  // Get token's place at its width; the last token request opens below them, last.
  import { configurationProblem, providerError, tokenRequestText, tokenStatusShort, tokenStatusText } from "../lib/authStatus";
  import { tokenView } from "../lib/authTokens.svelte";
  import { menu } from "../lib/menu.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import { app } from "../lib/store.svelte";
  import type { SendError } from "../lib/types";
  import Badge from "./Badge.svelte";
  import Icon from "./Icon.svelte";
  import SizedLabel from "./SizedLabel.svelte";

  interface Props {
    /** The Auth configuration the token is of. */
    name: string;
    /** A file in the folder whose env files supply the configuration (a request's, or the env file itself). */
    filePath: string | null;
    /** The environment whose configuration it is. */
    envName: string | null;
    /** The names of the Auth configurations in scope (`authConfigurationNames`). */
    configurations: readonly string[];
    /** One row for the Environments window's configuration header: a short status, the actions at its end. */
    compact?: boolean;
    /**
     * What the token action does first when the configuration has edits not saved yet
     * (the Environments window saves them; the core reads the saved files): false stops
     * it. The action's label then says so.
     */
    saveFirst?: (() => Promise<boolean>) | null;
  }
  let { name, filePath, envName, configurations, compact = false, saveFirst = null }: Props = $props();

  /** Why there is nothing to acquire a token with, if so: then the actions are off. */
  const problem = $derived(configurationProblem(name, envName, configurations));
  const token = tokenView(
    () => (problem ? null : { filePath, environment: envName, name }),
    // An edited configuration or variable no longer uses the token it had.
    () => [app.envSet, app.envFolders],
  );
  let showRequest = $state(false);
  const last = $derived(token.lastRequest);
  const action = $derived(saveFirst ? "Save & get token" : "Get token");
  const lastId = `last-token-request-${Math.random().toString(36).slice(2)}`;

  /** The failure, read out: an identity provider's refusal by its error code, anything else as the core says it. */
  function failure(error: SendError): string {
    const details = error.kind === "auth" ? error.details : null;
    if (details?.reason === "provider") {
      const said = providerError(details.body);
      // The header's one line says it short; the pane has room for the sentence.
      if (compact) return `Refused (${details.status})${said ? `: ${said}` : ""}`;
      return `The identity provider refused the token request (${details.status})${said ? `: ${said}` : "."}`;
    }
    return error.message;
  }

  const failed = $derived(!problem && !token.acquiring && !!token.error);
  /** The status line as text (a sign-in's host is shown in monospace in it). */
  const shown = $derived.by(() => {
    if (problem) return problem;
    if (token.signInHost) return `Waiting for sign-in at ${token.signInHost} in your browser…`;
    if (token.acquiring) return "Getting a token…";
    if (token.error) return failure(token.error);
    if (token.status) return compact ? tokenStatusShort(token.status) : tokenStatusText(token.status);
    return "";
  });

  async function get(force: boolean) {
    if (token.acquiring) return;
    if (saveFirst && !(await saveFirst())) return;
    void token.acquire(force);
  }

  let more = $state<HTMLButtonElement>();
  function moreMenu(e: MouseEvent) {
    if (menu.isOpenFrom(more)) return menu.close(false);
    menu.show(e, [{ label: saveFirst ? "Save & get a new token" : "Get a new token", icon: "refresh", action: () => void get(true) }], { anchor: more, align: "end", label: "Token actions" });
  }
</script>

{#snippet actions()}
  <div class="actions">
    {#if token.acquiring}
      <button class="btn small" onclick={() => token.cancel()}><SizedLabel text="Cancel" widest={[action]} /></button>
    {:else}
      <button
        class="btn small"
        disabled={!!problem}
        use:tooltip={saveFirst ? "Saves the environments, then gets a token with the saved Auth configuration" : "Gets a token unless a valid one is held"}
        onclick={() => void get(false)}
      >
        <SizedLabel text={action} widest={["Cancel"]} />
      </button>
    {/if}
    <button
      bind:this={more}
      class="icon-btn"
      aria-label="More token actions"
      aria-haspopup="menu"
      aria-expanded={menu.isOpenFrom(more)}
      disabled={!!problem || token.acquiring}
      use:tooltip
      onclick={moreMenu}
    >
      <Icon name="chevron-down" size={14} />
    </button>
  </div>
{/snippet}

{#snippet lastLink()}
  <button class="link" aria-expanded={showRequest} aria-controls={lastId} onclick={() => (showRequest = !showRequest)}>Last token request</button>
{/snippet}

<div class="token" class:compact role="group" aria-label="Acquired token">
  <div class="line">
    <!-- The status line, and a failure in its place: one slot, so either moves nothing. -->
    <div class="status" class:warning={!!problem} class:error={failed} role={failed ? "alert" : "status"} use:tooltip={compact ? shown : ""}>
      {#if token.signInHost && !problem}
        Waiting for sign-in at <span class="mono">{token.signInHost}</span> in your browser…
      {:else}
        {shown}
      {/if}
    </div>
    {#if compact}
      {@render lastLink()}
      {@render actions()}
    {/if}
  </div>
  {#if !compact}
    <div class="line">
      {@render actions()}
      {@render lastLink()}
    </div>
  {/if}
  {#if showRequest}
    <div class="last" id={lastId} role="group" aria-label="Last token request">
      {#if !last}
        <span class="muted">No token request for this Auth configuration in this Session.</span>
      {:else}
        <div class="answer">
          <span class="muted">Status</span>
          {#if last.status === null}
            <span>No answer</span>
          {:else}
            <Badge status={last.status}>{last.status}</Badge>
          {/if}
        </div>
        <span class="muted">Request, with its secrets masked</span>
        <pre class="selectable">{tokenRequestText(last.request)}</pre>
        {#if last.error !== null}
          <span class="muted">{last.status === null ? "Error" : "The identity provider's answer"}</span>
          <pre class="selectable">{last.error}</pre>
        {:else}
          <span class="muted">The identity provider gave a token, which is held in the Session and not shown here.</span>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .token {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    font-size: 12px;
    min-width: 0;
  }
  .line {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }
  .status {
    /* Three lines are reserved (what the longest status takes in a narrow editor), so the first answer from the shell, a token coming or going and a failure move nothing. */
    min-height: 4.5em;
    line-height: 1.5;
    color: var(--text-2);
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  /* One line in the configuration's header: a long status is cut short, and its tooltip has the whole. */
  .compact .status {
    min-height: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .status.warning {
    color: var(--warning);
  }
  .status.error {
    color: var(--danger);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    flex: none;
  }
  .line > .link {
    flex: none;
  }
  .last {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 11.5px;
  }
  .answer {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  pre {
    margin: 0 0 4px;
    padding: 6px 8px;
    border-radius: var(--radius-sm);
    background: var(--panel-2);
    border: 1px solid var(--border);
    color: var(--text-2);
    font-family: var(--mono);
    font-size: 11.5px;
    white-space: pre-wrap;
    /* An identity provider's JSON breaks between words where it can, inside a word only where it must. */
    overflow-wrap: anywhere;
  }
</style>

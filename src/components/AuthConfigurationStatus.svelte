<script lang="ts">
  // An Auth configuration's Acquired token, under the Auth configuration a request refers
  // to (the Auth editor's OAuth 2.0 pane, #270, #301): whether a token is held for the
  // environment and when it expires, Get token (which always asks the identity provider
  // for a new token, replacing the one held), Cancel while it runs, why it failed (an identity
  // provider's refusal read out, `tokenFailureText`) and the last token request on
  // demand. All of it is the Session's: nothing here is saved. The Environments window's
  // header has Test instead (AuthConfigurationTest.svelte).
  //
  // Stable layout: the status line and the actions are always there, and Cancel takes
  // Get token's place at its width; the last token request opens below them, last.
  import { configurationProblem, tokenFailureText, tokenStatusText } from "../lib/authStatus";
  import { tokenView } from "../lib/authTokens.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import { app } from "../lib/store.svelte";
  import SizedLabel from "./SizedLabel.svelte";
  import TokenRequestView from "./TokenRequestView.svelte";

  interface Props {
    /** The Auth configuration the token is of. */
    name: string;
    /** The request's file, whose folder's env files supply the configuration. */
    filePath: string | null;
    /** The environment whose configuration it is. */
    envName: string | null;
    /** The names of the Auth configurations in scope (`authConfigurationNames`). */
    configurations: readonly string[];
  }
  let { name, filePath, envName, configurations }: Props = $props();

  /** Why there is nothing to acquire a token with, if so: then the action is off. */
  const problem = $derived(configurationProblem(name, envName, configurations));
  const token = tokenView(
    () => (problem ? null : { filePath, environment: envName, name }),
    // An edited configuration or variable no longer uses the token it had.
    () => [app.envSet, app.envFolders],
  );
  let showRequest = $state(false);
  const lastId = `last-token-request-${Math.random().toString(36).slice(2)}`;

  const failed = $derived(!problem && !token.acquiring && !!token.error);
  /** The status line as text (a sign-in's host is shown in monospace in it). */
  const shown = $derived.by(() => {
    if (problem) return problem;
    if (token.signInHost) return `Waiting for sign-in at ${token.signInHost} in your browser…`;
    if (token.acquiring) return "Getting a token…";
    if (token.error) return tokenFailureText(token.error, false);
    if (token.status) return tokenStatusText(token.status);
    return "";
  });
</script>

<div class="token" role="group" aria-label="Acquired token">
  <!-- The status line, and a failure in its place: one slot, so either moves nothing. -->
  <div class="status" class:warning={!!problem} class:error={failed} role={failed ? "alert" : "status"}>
    {#if token.signInHost && !problem}
      Waiting for sign-in at <span class="mono">{token.signInHost}</span> in your browser…
    {:else}
      {shown}
    {/if}
  </div>
  <div class="line">
    {#if token.acquiring}
      <button class="btn small" onclick={() => token.cancel()}><SizedLabel text="Cancel" widest={["Get token"]} /></button>
    {:else}
      <button class="btn small" disabled={!!problem} use:tooltip={"Asks the identity provider for a new token, replacing the one held"} onclick={() => void token.acquire()}>
        <SizedLabel text="Get token" widest={["Cancel"]} />
      </button>
    {/if}
    <button class="link" aria-expanded={showRequest} aria-controls={lastId} onclick={() => (showRequest = !showRequest)}>Last token request</button>
  </div>
  {#if showRequest}
    <TokenRequestView id={lastId} last={token.lastRequest} />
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
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .status.warning {
    color: var(--warning);
  }
  .status.error {
    color: var(--danger);
  }
  .line > .link {
    flex: none;
  }
</style>

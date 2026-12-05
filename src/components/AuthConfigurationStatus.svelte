<script lang="ts">
  // What the Auth editor's OAuth 2.0 pane shows under the Auth configuration a request
  // refers to (#270, #301): whether an Acquired token is held for the selected
  // environment and when it expires, the two Acquire actions, and the last token
  // request on demand (status, the request with its secrets masked, the identity
  // provider's error body). All of it is the Session's: nothing here is saved.
  //
  // Stable layout: the status line and the actions are always there; what comes and
  // goes (an action's failure, the last token request) is below them, last in the editor.
  import { configurationProblem, tokenRequestText, tokenStatusText } from "../lib/authStatus";
  import { tokenView } from "../lib/authTokens.svelte";
  import { app } from "../lib/store.svelte";
  import Badge from "./Badge.svelte";

  interface Props {
    /** The Auth configuration the token refers to. */
    name: string;
    /** The request's file: its folder decides which environment file supplies the configuration. */
    filePath: string | null;
    /** The selected environment. */
    envName: string | null;
    /** The names of the Auth configurations in scope for the request. */
    configurations: readonly string[];
  }
  let { name, filePath, envName, configurations }: Props = $props();

  /** Why there is nothing to acquire a token with, if so: then the actions are off. */
  const problem = $derived(configurationProblem(name, envName, configurations));
  const token = tokenView(
    () => (problem ? null : { filePath, environment: envName, name }),
    // An edited configuration or variable no longer uses the token it had.
    () => [app.envSet, app.envFolders],
  );
  let showRequest = $state(false);
  const last = $derived(token.lastRequest);
</script>

<div class="token" role="group" aria-label="Acquired token">
  <div class="status" class:problem={!!problem} role="status">
    {#if problem}
      {problem}
    {:else if token.signInHost}
      Waiting for sign-in at <span class="mono">{token.signInHost}</span> in your browser…
    {:else if token.acquiring}
      Acquiring a token…
    {:else if token.status}
      {tokenStatusText(token.status)}
    {/if}
  </div>
  <div class="actions">
    <button class="btn small" disabled={!!problem || token.acquiring} onclick={() => token.acquire(false)}>Acquire or refresh</button>
    <button class="btn small" disabled={!!problem || token.acquiring} onclick={() => token.acquire(true)}>Force acquire</button>
    <button class="link" aria-expanded={showRequest} onclick={() => (showRequest = !showRequest)}>Last token request</button>
    {#if token.acquiring}<button class="btn small ghost" onclick={() => token.cancel()}>Cancel</button>{/if}
  </div>
  {#if token.error}
    <div class="failure selectable mono" role="alert">{token.error.message}</div>
  {/if}
  {#if showRequest}
    <div class="last" role="group" aria-label="Last token request">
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
    gap: 8px;
    font-size: 12px;
  }
  .status {
    /* Three lines are reserved (what the longest status takes in a narrow editor), so the first answer from the shell and a token coming or going move nothing. */
    min-height: 4.5em;
    line-height: 1.5;
    color: var(--text-2);
  }
  .status.problem {
    color: var(--warning);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .failure {
    color: var(--danger);
    font-size: 11.5px;
    word-break: break-word;
    /* An identity provider's error body keeps its lines. */
    white-space: pre-wrap;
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
    word-break: break-all;
  }
</style>

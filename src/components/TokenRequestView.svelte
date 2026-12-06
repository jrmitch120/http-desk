<script lang="ts">
  // An Auth configuration's last token request, as "Last token request" opens it (the
  // request's OAuth 2.0 pane and the Environments window's header): its status, the
  // request with its secrets masked, and the identity provider's answer when it failed.
  import { tokenRequestText } from "../lib/authStatus";
  import type { TokenRequestRecord } from "../lib/types";
  import Badge from "./Badge.svelte";

  interface Props {
    /** Null: no token request in this Session. */
    last: TokenRequestRecord | null;
    id: string;
  }
  let { last, id }: Props = $props();
</script>

<div class="last" {id} role="group" aria-label="Last token request">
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

<style>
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

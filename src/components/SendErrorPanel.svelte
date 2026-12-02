<script lang="ts">
  // Why the last send failed: a heading and hint chosen by the error's kind,
  // the core's message, and the buttons that act on it: kind-specific fix-it
  // buttons, then Retry. Both act on a tab, so a result with none (a run's) shows
  // only the explanation.
  import { describeSendError, sendErrorFix } from "../lib/sendError";
  import { app } from "../lib/store.svelte";
  import type { SendError } from "../lib/types";
  import Banner from "./Banner.svelte";

  let { error, tabId, onretry }: { error: SendError; tabId?: string; onretry?: () => void } = $props();

  const text = $derived(describeSendError(error));
  const fix = $derived(sendErrorFix(error));
</script>

<Banner severity="error" inline heading={text.heading} class="send-error">
  <div class="err-msg selectable mono">{error.message}</div>
  {#if text.hint}<div class="muted">{text.hint}</div>{/if}
  {#snippet actions()}
    {#if fix && tabId}<button class="btn small" onclick={() => fix.run(app, tabId)}>{fix.label}</button>{/if}
    {#if onretry}<button class="btn small" onclick={onretry}>Retry</button>{/if}
  {/snippet}
</Banner>

<style>
  .err-msg {
    color: var(--text);
    margin: 4px 0 6px;
    word-break: break-word;
    /* A message of several lines (an identity provider's error body) keeps them. */
    white-space: pre-wrap;
  }
</style>

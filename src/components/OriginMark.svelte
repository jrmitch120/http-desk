<!--
  The mark of a Terminal send (ADR-0016): the Terminal it came from, by its Terminal
  name at the time of the send, else its number. Shown in the History lists, in an
  opened entry and in the response view; the user's own sends have none.
-->
<script lang="ts">
  import type { SendOrigin } from "../lib/types";
  import { originLabel } from "../lib/sendOrigin";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import Icon from "./Icon.svelte";

  let { origin }: { origin: SendOrigin } = $props();
  const label = $derived(originLabel(origin));
  const said = $derived(`Sent by a program in Terminal ${origin.name ? `“${origin.name}”` : origin.id}`);
</script>

<span class="origin muted" role="img" aria-label={said} use:tooltip={said}><span class="icon"><Icon name="terminal" size={12} /></span><span class="label">{label}</span></span>

<style>
  .origin {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    max-width: 16em;
    font-size: 11.5px;
    white-space: nowrap;
  }
  .icon {
    display: flex;
    flex: none;
  }
  .label {
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>

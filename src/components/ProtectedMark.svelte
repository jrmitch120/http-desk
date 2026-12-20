<script module lang="ts">
  /** What a Protected environment does, as its card and its mark's tooltip say it. */
  export const PROTECTED_DOES = "Asks before sending anything but GET, HEAD or OPTIONS";
</script>

<script lang="ts">
  // The red shield with ! that marks a Protected environment: by its name in the
  // Environments modal's list and title row, and in the globe's place in the top bar.
  import Icon from "./Icon.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";

  let { size = 14 }: { size?: number } = $props();
</script>

<span class="protected" role="img" aria-label="Protected" use:tooltip={`Protected: ${PROTECTED_DOES.toLowerCase()}`}><Icon name="shield-alert" {size} /></span>

<style>
  .protected {
    display: flex;
    flex: none;
    color: var(--danger);
  }
  .protected :global(svg) {
    color: var(--danger);
  }
</style>

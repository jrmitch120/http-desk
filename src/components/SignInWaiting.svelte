<script lang="ts">
  // The status line while an authorization code sign-in waits on the browser
  // (signInWaitingText as text, for a tooltip): the provider's host in monospace.
  let { host }: { host: string } = $props();
</script>

Waiting for sign-in at <span class="mono">{host}</span> in your browser…

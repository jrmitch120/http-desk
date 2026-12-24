<!--
  The Session panel's preview: its Global variables by name, then its named exchanges with
  their status. A Global variable's value is never shown: pointing at the bar mustn't
  reveal a token on a shared screen.
-->
<script lang="ts">
  import { api } from "../lib/api";
  import { sessionView } from "../lib/sessionView.svelte";
  import type { GlobalVariable, NamedExchange } from "../lib/types";
  import Badge from "./Badge.svelte";
  import PanelPreview from "./PanelPreview.svelte";
  import PreviewRow from "./PreviewRow.svelte";

  const globals = sessionView<GlobalVariable[]>(() => api.sessionGlobals(), []);
  const exchanges = sessionView<NamedExchange[]>(() => api.namedExchanges(), []);
  const empty = $derived(globals.current?.length === 0 && exchanges.current?.length === 0);
</script>

<PanelPreview id="session" label="Session">
  {#if globals.current?.length}
    <div role="list" aria-label="Global variables">
      {#each globals.current as g (g.name)}<PreviewRow text={g.name} mono />{/each}
    </div>
  {/if}
  {#if exchanges.current?.length}
    <div role="list" aria-label="Named exchanges">
      {#each exchanges.current as e (`${e.file}\0${e.name}`)}
        <PreviewRow text={e.name} mono><Badge status={e.status}>{e.status}</Badge></PreviewRow>
      {/each}
    </div>
  {/if}
  {#if empty}<p class="about">Variables, cookies and tokens your requests pick up are kept here.</p>{/if}
</PanelPreview>

<!--
  The Session panel's preview: its Global variables by name, then its named exchanges with
  their status. A click copies a variable's value, or opens the Session panel from a named
  exchange. A Global variable's value is never shown: pointing at the bar mustn't reveal a
  token on a shared screen.
-->
<script lang="ts">
  import { api, errorMessage } from "../lib/api";
  import { writeClipboard } from "../lib/clipboard";
  import { runCommand } from "../lib/commands";
  import { panelPreview } from "../lib/panelPreview.svelte";
  import { sessionView } from "../lib/sessionView.svelte";
  import { app } from "../lib/store.svelte";
  import type { GlobalVariable, NamedExchange } from "../lib/types";
  import Badge from "./Badge.svelte";
  import PanelPreview from "./PanelPreview.svelte";
  import PreviewRow from "./PreviewRow.svelte";

  const globals = sessionView<GlobalVariable[]>(() => api.sessionGlobals(), []);
  const exchanges = sessionView<NamedExchange[]>(() => api.namedExchanges(), []);
  const empty = $derived(globals.current?.length === 0 && exchanges.current?.length === 0);

  /** The Global variable last copied: its row says so. */
  let copied = $state<string | null>(null);
  async function copy({ name, value }: GlobalVariable) {
    try {
      await writeClipboard(value);
      copied = name;
    } catch (e) {
      copied = null;
      app.toast("error", `Couldn't copy the value: ${errorMessage(e)}`);
    }
  }

  function openPanel() {
    panelPreview.close();
    runCommand("toggle-session");
  }
</script>

<PanelPreview id="session" label="Session">
  {#if globals.current?.length}
    <div role="list" aria-label="Global variables">
      {#each globals.current as g (g.name)}
        {@const end = copied === g.name ? "Copied" : "Copy value"}
        <PreviewRow text={g.name} mono label="{g.name}: {end}" {end} icon={copied === g.name ? "check" : "copy"} onclick={() => copy(g)} />
      {/each}
    </div>
  {/if}
  {#if exchanges.current?.length}
    <div role="list" aria-label="Named exchanges">
      {#each exchanges.current as e (`${e.file}\0${e.name}`)}
        <PreviewRow text={e.name} mono label="{e.name} {e.status}: Open Session panel" onclick={openPanel}><Badge status={e.status}>{e.status}</Badge></PreviewRow>
      {/each}
    </div>
  {/if}
  {#if empty}<p class="about">Variables, cookies and tokens your requests pick up are kept here.</p>{/if}
</PanelPreview>

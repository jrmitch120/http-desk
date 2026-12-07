<!--
  The Session panel's Acquired tokens section (#312): every token the Session holds
  for an Auth configuration, one row per set of values it was acquired with (the one a
  send uses first), with its configuration, its environment, how long it lasts and a
  mark on one no send will use. A row is discarded on its own, so the next send that
  needs it acquires another; Clear Acquired tokens discards them all, with the token
  requests kept beside them. Never a token: none reaches the page. Read again whenever
  the Session or the environments change, and when a token expires. Its rows are in the
  panel's list (sessionRow): Delete discards one.
-->
<script lang="ts">
  import { api } from "../lib/api";
  import { heldTokenText, nextHeldTokenCheck, NOT_USED_BY_SENDS, NOT_USED_BY_SENDS_WHY } from "../lib/authStatus";
  import { folderLabel } from "../lib/envFolders";
  import { app } from "../lib/store.svelte";
  import { sessionView } from "../lib/sessionView.svelte";
  import type { HeldToken } from "../lib/types";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import Icon from "./Icon.svelte";
  import SessionSection from "./SessionSection.svelte";
  import { sessionRow } from "../lib/sessionList";

  /** How often the rows' "Expires in …" is worded again. */
  const REWORD_EVERY_MS = 30_000;

  /** Bumped to read the rows again when nothing else changed (a token's expiry). */
  let tick = $state(0);
  const tokens = sessionView<HeldToken[]>(() => {
    // Read here so the view reads again with them: an edited configuration or variable
    // no longer uses the token it had.
    void [tick, app.envSet, app.envFolders];
    return api.sessionAcquiredTokens();
  }, []);
  const list = $derived(tokens.current ?? []);
  /** Which env file supplied a configuration matters once folders below the root have their own. */
  const showFolder = $derived(app.envFolders.length > 0);

  let now = $state(new Date());
  $effect(() => {
    if (!list.length) return;
    now = new Date();
    const timer = setInterval(() => (now = new Date()), REWORD_EVERY_MS);
    return () => clearInterval(timer);
  });
  $effect(() => {
    const wait = nextHeldTokenCheck(list, Date.now());
    if (wait === null) return;
    const timer = setTimeout(() => tick++, wait);
    return () => clearTimeout(timer);
  });
</script>

<SessionSection title="Acquired tokens" count={tokens.current?.length ?? null} clearLabel="Clear Acquired tokens" onclear={() => app.clearAcquiredTokens()}>
  {#if list.length}
    <div class="data-table">
      <table role="list" aria-label="Acquired tokens">
        <thead aria-hidden="true">
          <tr>
            <th>Auth configuration</th><th>Environment</th>{#if showFolder}<th>Env file in</th>{/if}<th>Status</th><th></th>
          </tr>
        </thead>
        <tbody role="presentation">
          {#each list as t (t.id)}
            <tr {...sessionRow({ remove: { label: "Discard", run: () => app.discardAcquiredToken(t.id) } })}>
              <td class="name">{t.name}</td>
              <td class="nowrap">{t.environment}</td>
              {#if showFolder}<td class="mono">{folderLabel(app.folderOf(t.envFile))}</td>{/if}
              <td>
                {heldTokenText(t, now)}{#if !t.usedBySends}{" · "}<span class="unused" use:tooltip={NOT_USED_BY_SENDS_WHY}>{NOT_USED_BY_SENDS}</span>{/if}
              </td>
              <td class="actions">
                <button
                  class="icon-btn"
                  tabindex="-1"
                  aria-label="Discard the Acquired token of {t.name}"
                  use:tooltip={"Discard this token: the next send that needs it acquires another"}
                  onclick={() => app.discardAcquiredToken(t.id)}
                >
                  <Icon name="trash" size={14} />
                </button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else if tokens.current}
    <div class="none muted">
      No Acquired tokens. Sending a request that uses <code>{'{{$auth.token("name")}}'}</code> acquires its Auth configuration's token and keeps it here, never showing it.
    </div>
  {/if}
</SessionSection>

<style>
  .none {
    padding: 6px 16px 10px;
    font-size: 12px;
  }
  .none code {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  /* One line each, beside a button taller than the line: centred on it (the shared
     table's cells sit at the top, for values that wrap). */
  td {
    vertical-align: middle;
  }
  .name {
    font-weight: 600;
    white-space: nowrap;
    color: var(--text-2);
  }
  .nowrap {
    white-space: nowrap;
  }
  .mono {
    font-family: var(--mono);
    font-size: 12px;
  }
  .unused {
    color: var(--muted);
  }
  .actions {
    white-space: nowrap;
    text-align: right;
    width: 1%;
  }
</style>

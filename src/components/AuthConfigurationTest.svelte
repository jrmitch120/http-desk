<script lang="ts">
  // The Environments window's configuration header line (#300): one calm line about the
  // configuration's token, "Last token request", and Test.
  //
  // Test asks the identity provider for a new token with the configuration as the form
  // has it, edits not saved, saving nothing (`api.testAuthConfiguration`). The token is
  // kept in the Session as acquiring keeps it, for those very values (ADR-0014): with
  // no edits it is the configuration's token at once, with edits once they are saved.
  // With problems in the form, Test points at them as Save does (`onproblems`) and asks
  // nothing. For the authorization code grant it signs the user in through the browser,
  // with Cancel.
  //
  // The line says, in turn: the sign-in or test under way; what the last Test found,
  // until the form changes; else whether a token is held for the saved configuration;
  // else whether one is held for the edits ("Works with these edits").
  import { onDestroy } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { api } from "../lib/api";
  import { testWorkedText, tokenFailureText, tokenStatusShort } from "../lib/authStatus";
  import type { FieldError } from "../lib/authConfiguration";
  import { uid } from "../lib/http";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import { app } from "../lib/store.svelte";
  import type { EnvironmentSet, SendError, TokenRequestRecord, TokenStatus, TokenTest } from "../lib/types";
  import SizedLabel from "./SizedLabel.svelte";
  import TokenRequestView from "./TokenRequestView.svelte";

  interface Props {
    /** The Auth configuration, by name. */
    name: string;
    /** The folder's shared env file, which tells the core whose configurations these are. */
    filePath: string | null;
    /** The environment it is of. */
    environment: string;
    /** The folder's environments as edited. */
    set: EnvironmentSet;
    /** The window has edits not saved yet. */
    edited: boolean;
    /** The configuration's problems in the form now: Test is refused while there are any. */
    problems: () => FieldError[];
    /** Shows `errors` in the form, with focus in the first, as Save does; returns the line to show. */
    onproblems: (errors: FieldError[]) => string;
  }
  let { name, filePath, environment, set, edited, problems, onproblems }: Props = $props();

  /** The edited set as sent to the core, and as compared to tell a change. */
  const setJson = $derived(JSON.stringify($state.snapshot(set)));

  /** What the last Test found, and the edits it was made with; until the form changes. */
  type Found = { kind: "worked"; token: NonNullable<TokenTest["token"]> } | { kind: "failed"; error: SendError } | { kind: "problems"; text: string };
  let found = $state<{ outcome: Found; with: string } | null>(null);
  $effect(() => {
    if (found && found.with !== setJson) found = null;
  });

  let saved = $state<TokenStatus | null>(null);
  let forEdits = $state<TokenStatus | null>(null);
  let last = $state<TokenRequestRecord | null>(null);
  // The Session's token for the configuration saved and as edited, and its last token request,
  // read again whenever the Session or the edits change.
  $effect(() => {
    void app.sessionVersion;
    const edits = JSON.parse(setJson) as EnvironmentSet;
    const of = { filePath, environment, name };
    let live = true;
    const none: TokenStatus = { held: false, expiresAt: null, refreshable: false, acquiredBySend: true };
    api.authTokenStatus(of).then((s) => live && (saved = s), () => live && (saved = none));
    api.authTokenStatus({ ...of, set: edits }).then((s) => live && (forEdits = s), () => live && (forEdits = none));
    api.lastTokenRequest(of).then((r) => live && (last = r), () => live && (last = null));
    return () => (live = false);
  });

  let running = $state(false);
  let signInHost = $state<string | null>(null);
  /** The Test under way, as the shell knows it. */
  let runId: string | null = null;
  $effect(() => {
    let live = true;
    const listening = listen<{ runId: string; host: string | null }>("sign-in-waiting", (e) => {
      if (live && e.payload.runId === runId) signInHost = e.payload.host;
    });
    return () => {
      live = false;
      void listening.then((stop) => stop());
    };
  });

  async function test() {
    if (running) return;
    const errors = problems();
    if (errors.length) {
      found = { outcome: { kind: "problems", text: onproblems(errors) }, with: setJson };
      return;
    }
    const tested = setJson;
    found = null;
    running = true;
    const id = (runId = uid());
    try {
      const result = await api.testAuthConfiguration({ runId: id, filePath, set: JSON.parse(tested) as EnvironmentSet, environment, name });
      if (runId !== id) return;
      if (result.token) found = { outcome: { kind: "worked", token: result.token }, with: tested };
      else if (result.error) found = { outcome: { kind: "failed", error: result.error }, with: tested };
    } catch {
      // Cancelled: nothing to say.
    } finally {
      if (runId === id) {
        running = false;
        signInHost = null;
        runId = null;
      }
      // The Session has a new token or a new last token request either way.
      app.sessionVersion++;
    }
  }

  function cancel() {
    if (!runId) return;
    void api.cancelRequest(runId);
    runId = null;
    signInHost = null;
    running = false;
  }
  // A Test (a sign-in above all) never outlives the configuration's header.
  onDestroy(cancel);

  const failed = $derived(!running && (found?.outcome.kind === "failed" || found?.outcome.kind === "problems"));
  const shown = $derived.by(() => {
    if (signInHost) return `Waiting for sign-in at ${signInHost} in your browser…`;
    if (running) return "Testing…";
    const outcome = found?.outcome;
    if (outcome?.kind === "worked") return testWorkedText(outcome.token, edited);
    if (outcome?.kind === "failed") return tokenFailureText(outcome.error, true);
    if (outcome?.kind === "problems") return outcome.text;
    if (!saved?.held && forEdits?.held) return "Works with these edits · save to use it";
    return saved ? tokenStatusShort(saved) : "";
  });

  let showRequest = $state(false);
  const lastId = `last-token-request-${Math.random().toString(36).slice(2)}`;
</script>

<div class="token" role="group" aria-label="Acquired token">
  <div class="line">
    <div class="status" class:error={failed} role={failed ? "alert" : "status"} use:tooltip={shown}>
      {#if signInHost}
        Waiting for sign-in at <span class="mono">{signInHost}</span> in your browser…
      {:else}
        {shown}
      {/if}
    </div>
    <button class="link" aria-expanded={showRequest} aria-controls={lastId} onclick={() => (showRequest = !showRequest)}>Last token request</button>
    {#if running}
      <button class="btn small" onclick={cancel}><SizedLabel text="Cancel" widest={["Test"]} /></button>
    {:else}
      <button class="btn small" use:tooltip={"Gets a new token with the values in the form, without saving them"} onclick={() => void test()}>
        <SizedLabel text="Test" widest={["Cancel"]} />
      </button>
    {/if}
  </div>
  {#if showRequest}
    <TokenRequestView id={lastId} {last} />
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
  /* One line: a long status is cut short, and its tooltip has the whole. */
  .status {
    flex: 1;
    min-width: 0;
    line-height: 1.5;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .status.error {
    color: var(--danger);
  }
  .line > .link {
    flex: none;
  }
</style>

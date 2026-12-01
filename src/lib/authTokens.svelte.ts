// What the Auth editor knows of one Auth configuration's Acquired token (#270): its
// status and its last token request, read from the shell and kept current, and the two
// Acquire actions. The token itself never reaches the page.
//
// The status is read again whenever the Session changes (`app.sessionVersion`: a send
// may have acquired a token, Clear session discarded it), whenever what `changed()`
// reads does (the environments: an edited configuration no longer uses its old token),
// and just after a held token stops being used (`nextStatusCheck`).
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { nextStatusCheck } from "./authStatus";
import { uid } from "./http";
import { toSendError } from "./sendError";
import { app } from "./store.svelte";
import type { AuthConfigurationRef, SendError, TokenRequestRecord, TokenStatus } from "./types";

/** The Acquire actions a view let go of while they asked only the identity provider, by run: none of them may wait on a sign-in. */
const unseen = new Set<string>();
let watchingUnseen = false;

/** Has the Acquire action `runId`, which no view shows any more, cancelled as soon as it waits on the user to sign in. */
function cancelIfItSignsIn(runId: string): void {
  unseen.add(runId);
  if (watchingUnseen) return;
  watchingUnseen = true;
  // For the life of the page: there is one listener, however many views come and go.
  void listen<{ runId: string; host: string | null }>("sign-in-waiting", (e) => {
    if (e.payload.host !== null && unseen.delete(e.payload.runId)) void api.cancelRequest(e.payload.runId);
  });
}

/** Which Acquire action is under way. */
export type Acquiring = "refresh" | "force";

/** One Auth configuration's token, as the Auth editor shows it. */
export interface TokenView {
  /** Null until the shell first answers, and while there is no configuration to ask about. */
  readonly status: TokenStatus | null;
  /** The last token request in this Session; null when there was none. */
  readonly lastRequest: TokenRequestRecord | null;
  /** The Acquire action under way, if one is. */
  readonly acquiring: Acquiring | null;
  /** The identity provider's host, while the action under way waits for the user to sign in there (#273). */
  readonly signInHost: string | null;
  /** Why the last Acquire action failed; null once another starts or succeeds. */
  readonly error: SendError | null;
  /** "Acquire or refresh", or "Force acquire" with `force`. Does nothing while one is under way. */
  acquire(force: boolean): Promise<void>;
  /** Stops the Acquire action under way. */
  cancel(): void;
}

/**
 * The token of the configuration `configuration()` names (null: none to ask about),
 * kept current; `changed()` reads whatever else should have it read again. Call while a
 * component initializes: it reads from effects.
 */
export function tokenView(configuration: () => AuthConfigurationRef | null, changed: () => unknown = () => undefined): TokenView {
  let status = $state<TokenStatus | null>(null);
  let lastRequest = $state<TokenRequestRecord | null>(null);
  let acquiring = $state<Acquiring | null>(null);
  let error = $state<SendError | null>(null);
  let signInHost = $state<string | null>(null);
  /** Bumped to read the status again when nothing else changed (the token's expiry). */
  let tick = $state(0);
  /** The Acquire action this view started and still shows, as the shell knows it. */
  let runId: string | null = null;

  /** As JSON, so the same configuration named again (a re-render) reads nothing. */
  const key = $derived(JSON.stringify(configuration()));

  // A failure belongs to the configuration it was for, and so does an action under way:
  // the view lets go of it when it turns to another configuration or its component goes
  // (the user left the Auth editor).
  $effect(() => {
    void key;
    error = null;
    return () => leave();
  });

  /**
   * Lets go of the action under way. One waiting on the user to sign in is cancelled:
   * its Cancel goes with the view, and a sign-in must never be left waiting where
   * nothing can cancel it (ADR-0013). One that asks only the identity provider (client
   * credentials, a refresh) is left to finish, unseen; should it come to need a sign-in
   * after all, it is cancelled then (`cancelIfItSignsIn`).
   */
  function leave(): void {
    if (!runId) return;
    if (signInHost !== null) return cancel();
    cancelIfItSignsIn(runId);
    runId = null;
    acquiring = null;
  }

  $effect(() => {
    void app.sessionVersion;
    void tick;
    changed();
    const of = JSON.parse(key) as AuthConfigurationRef | null;
    if (!of) {
      status = null;
      lastRequest = null;
      return;
    }
    let live = true;
    api.authTokenStatus(of).then(
      (s) => live && (status = s),
      () => live && (status = { held: false, expiresAt: null, refreshable: false, acquiredBySend: true }),
    );
    api.lastTokenRequest(of).then(
      (r) => live && (lastRequest = r),
      () => live && (lastRequest = null),
    );
    return () => (live = false);
  });

  // The shell says when the action under way waits on a sign-in, as it does for a send (`sign-in-waiting`).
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

  $effect(() => {
    const wait = nextStatusCheck(status, Date.now());
    if (wait === null) return;
    const timer = setTimeout(() => tick++, wait);
    return () => clearTimeout(timer);
  });

  async function acquire(force: boolean): Promise<void> {
    const of = JSON.parse(key) as AuthConfigurationRef | null;
    if (!of || acquiring) return;
    acquiring = force ? "force" : "refresh";
    error = null;
    const id = (runId = uid());
    try {
      await api.acquireAuthToken({ ...of, runId: id, force });
    } catch (e) {
      // One the user stopped isn't a failure to explain.
      if (runId === id) error = toSendError(e);
    } finally {
      // Unless the view let go of it meanwhile (`leave`), and may show another by now.
      if (runId === id) {
        acquiring = null;
        signInHost = null;
        runId = null;
      }
      unseen.delete(id);
      // The Session has a new token or a new last token request either way: every view of it reads again.
      app.sessionVersion++;
    }
  }

  function cancel(): void {
    if (!runId) return;
    void api.cancelRequest(runId);
    runId = null;
    signInHost = null;
    acquiring = null;
  }

  return {
    get status() {
      return status;
    },
    get lastRequest() {
      return lastRequest;
    },
    get acquiring() {
      return acquiring;
    },
    get signInHost() {
      return signInHost;
    },
    get error() {
      return error;
    },
    acquire,
    cancel,
  };
}

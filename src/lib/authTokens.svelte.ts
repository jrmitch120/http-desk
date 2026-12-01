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
  let runId: string | null = null;

  /** As JSON, so the same configuration named again (a re-render) reads nothing. */
  const key = $derived(JSON.stringify(configuration()));

  // A failure belongs to the configuration it was for, and so does an action under way:
  // it is stopped when the view turns to another configuration or its component goes
  // (the user left the Auth editor), since its Cancel goes with it. A sign-in must
  // never be left waiting where nothing can cancel it (ADR-0013).
  $effect(() => {
    void key;
    error = null;
    return () => cancel();
  });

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
      () => live && (status = { held: false, expiresAt: null }),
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
      acquiring = null;
      signInHost = null;
      runId = null;
      // The Session has a new token or a new last token request either way: every view of it reads again.
      app.sessionVersion++;
    }
  }

  function cancel(): void {
    if (!runId) return;
    void api.cancelRequest(runId);
    runId = null;
    signInHost = null;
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

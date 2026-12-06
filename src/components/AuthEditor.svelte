<script lang="ts">
  // The request tab's Authorization section. Its type OAuth 2.0 is no kind of the
  // model or the file: it is a Bearer token that is exactly one reference to an Auth
  // configuration, `{{$auth.token("name")}}` or `{{$auth.idToken("name")}}` (`authType`),
  // however it was written. Its pane picks the configuration and which of its tokens to
  // send (the Send choice, #302: Access token or ID token, the reference's member), and
  // shows its Acquired token and the Acquire actions (`AuthConfigurationStatus.svelte`,
  // #270); the Bearer Token pane is only the token.
  import type { ApiKeyLocation, Auth } from "../lib/types";
  import { authReferenceText, wholeAuthReference, type AuthMember } from "../lib/authReference";
  import { authType, type AuthType } from "../lib/authorization";
  import { app } from "../lib/store.svelte";
  import AuthConfigurationStatus from "./AuthConfigurationStatus.svelte";
  import { basicUsernameError, headerNameError } from "../lib/http";
  import SectionBar from "./SectionBar.svelte";
  import Icon from "./Icon.svelte";
  import Select, { type SelectOption } from "./Select.svelte";
  import SegmentedControl, { type SegmentedOption } from "./SegmentedControl.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import InfoTip from "./InfoTip.svelte";
  import VarField from "../lib/codemirror/VarField.svelte";
  import type { VarProvider } from "../lib/codemirror/setup";

  interface Props {
    auth: Auth;
    variables?: VarProvider | null;
    /** The request's file, whose folder's environments supply its Auth configurations; null for an unsaved one. */
    filePath?: string | null;
    /** The selected environment. */
    envName?: string | null;
    /** The names of the Auth configurations in scope for the request (`authConfigurationNames`). */
    configurations?: readonly string[];
    /** Whether the authorization can be turned off (false where it is always written turned on: Set authorization…). */
    toggleable?: boolean;
    /** The type shown (out): OAuth 2.0 while a configuration is yet to be picked, though nothing is written yet. */
    shownType?: AuthType;
    /**
     * Whether a type has been chosen (bindable). False where the dialog opens with none
     * (Set authorization…): the Type list shows "Choose…" with no help or fields, and any
     * pick, No Auth included, sets it.
     */
    typeChosen?: boolean;
    /**
     * Called before a link opens the Environments modal, for a host that is itself a
     * window (Set authorization…) to close first rather than stay over it.
     */
    onleave?: () => void;
    /**
     * Laid out for a dialog (Set authorization…): no section bar, the type's help beside
     * the Type list, the type's fields below them, two to a row, and no pane at all for
     * a type without fields (No Auth).
     */
    compact?: boolean;
    /** Enter (and ⌘Enter / Ctrl+Enter) in the fields: the host's action (Set authorization…'s apply). */
    onenter?: () => void;
  }
  let { auth = $bindable(), variables = null, filePath = null, envName = null, configurations = [], toggleable = true, shownType = $bindable(), typeChosen = $bindable(true), onleave, compact = false, onenter }: Props = $props();
  let reveal = $state(false);

  let typeSelect: Select<AuthType> | undefined = $state();
  let configurationSelect: Select<string> | undefined = $state();
  /** Focuses the Type list (a dialog's first field). */
  export function focusType() {
    typeSelect?.focus();
  }
  /** Focuses the Auth configuration list, once OAuth 2.0 shows it. */
  export function focusConfiguration() {
    configurationSelect?.focus();
  }

  /** The Auth configuration the Bearer token refers to, when the token is exactly such a reference. */
  const reference = $derived(auth.kind === "bearer" ? wholeAuthReference(auth.token) : null);
  /** The configurations in scope, and the one referred to if the selected environment lacks it. */
  const configurationOptions = $derived.by((): SelectOption[] => {
    const missing = reference && !configurations.includes(reference.name) ? [{ value: reference.name, label: reference.name, note: "not in this environment" }] : [];
    return [...configurations.map((name) => ({ value: name, label: name })), ...missing];
  });

  // The type follows the text, with two moments where it can't yet: OAuth 2.0 chosen
  // with no configuration to write (none, or several to pick from), and Bearer Token
  // chosen on a token that is a reference, kept as the token's text until it is edited.
  // Each holds for the auth it was chosen on: another request's resets it.
  let choosingConfiguration = $state.raw<Auth | null>(null);
  let keptAsBearer = $state.raw<{ auth: Auth; token: string } | null>(null);
  // The Send choice made before a configuration is picked, for the reference picking one writes.
  let sendBeforePick = $state.raw<{ auth: Auth; member: AuthMember } | null>(null);
  /** The Send choice: the reference's member, as written; before there is one, what was chosen (Access token by default). */
  const member: AuthMember = $derived(reference?.member ?? (sendBeforePick?.auth === auth ? sendBeforePick.member : "token"));
  const type: AuthType = $derived.by(() => {
    const written = authType(auth);
    if (choosingConfiguration === auth && written !== "oauth2") return "oauth2";
    if (keptAsBearer?.auth === auth && auth.kind === "bearer" && keptAsBearer.token === auth.token) return "bearer";
    return written;
  });

  $effect(() => {
    shownType = type;
  });

  /** The Type list: OAuth 2.0 writes a reference at once only when there is one configuration to write. */
  function chooseType(next: AuthType) {
    typeChosen = true;
    if (next === type) return;
    keptAsBearer = null;
    choosingConfiguration = null;
    if (next === "oauth2") {
      // A reference kept as a Bearer token is shown as it is written.
      if (reference) return;
      if (configurations.length === 1) useConfiguration(configurations[0]);
      else choosingConfiguration = auth;
      return;
    }
    if (next === "bearer" && type === "oauth2" && auth.kind === "bearer") keptAsBearer = { auth, token: auth.token };
    auth.kind = next;
  }

  /** Makes the request a Bearer token that is a reference to configuration `name`. */
  function useConfiguration(name: string) {
    auth.kind = "bearer";
    auth.token = authReferenceText(name, member);
    choosingConfiguration = null;
    keptAsBearer = null;
    sendBeforePick = null;
  }

  /** The Send choice: rewrites the reference to the configuration's other token, or, with none picked yet, is what picking one writes. */
  function chooseSend(next: AuthMember) {
    if (reference) auth.token = authReferenceText(reference.name, next);
    else sendBeforePick = { auth, member: next };
  }

  /** The note's link: the Environments modal. */
  function openEnvironments() {
    onleave?.();
    app.modal = "env";
  }

  /**
   * The empty state's link: the New Auth configuration dialog, over the Environments
   * window on the selected environment's Auth configurations in the env file that
   * governs the request (its folder's, ADR-0004). The one created is picked here: the
   * request gets its reference at once, and its fields are filled in and saved there.
   */
  function createConfiguration() {
    onleave?.();
    if (envName === null) {
      app.modal = "env";
      return;
    }
    const set = filePath ? app.envSetFor(filePath) : null;
    // A Set authorization… dialog (`onleave`) has closed: there is no request here to pick it for.
    app.openAuthConfigurations(envName, set?.environments.find((e) => e.name === envName)?.source?.public ?? undefined, onleave ? () => {} : useConfiguration);
  }

  // A header key is written as a header line; either way the name goes on the `# @httpdesk-auth` line, which splits at spaces.
  const keyNameError = $derived(
    auth.keyLocation === "header" ? headerNameError(auth.keyName) : /\s/.test(auth.keyName) ? "Key names can't contain spaces" : null,
  );
  const usernameError = $derived(basicUsernameError(auth.username));

  const types: SelectOption<AuthType>[] = [
    { value: "none", label: "No Auth" },
    { value: "basic", label: "Basic Auth" },
    { value: "bearer", label: "Bearer Token" },
    { value: "oauth2", label: "OAuth 2.0" },
    { value: "apiKey", label: "API Key" },
  ];
  const sendOptions: SegmentedOption<AuthMember>[] = [
    { value: "token", label: "Access token" },
    { value: "idToken", label: "ID token" },
  ];
  const locations: SelectOption<ApiKeyLocation>[] = [
    { value: "header", label: "Header" },
    { value: "query", label: "Query params" },
  ];

  /** OAuth 2.0's help, and what the reference written is and where it works: the compact layout's ⓘ holds both. */
  const oauthHelp = $derived(
    reference
      ? `The token is the ${reference.member === "idToken" ? "ID token" : "Acquired token"} of Auth configuration ${reference.name}: HttpDesk acquires it when the request is sent, and sends it as a Bearer token in the Authorization header.`
      : "An Auth configuration of the environment says how to obtain a token: HttpDesk acquires it when the request is sent, and sends it as a Bearer token in the Authorization header.",
  );
  /** The reference written, or the one choosing a configuration writes (the first's, for an example). */
  const written = $derived(reference ? authReferenceText(reference.name, member) : authReferenceText(configurations[0] ?? "api", member));
  const referenceNote = $derived(
    `${reference ? `Written as ${written}` : `Choosing one writes ${written}`} as the Bearer token. It works in Rider, and not in VS Code, whose REST Client sends it as written.`,
  );

  const preview = $derived.by(() => {
    switch (auth.kind) {
      case "basic":
        return `Authorization: Basic ${auth.username || "<user>"} ${auth.password ? "••••" : "<password>"}`;
      case "bearer":
        return `Authorization: Bearer ${auth.token || "<token>"}`;
      case "apiKey":
        return auth.keyLocation === "header" ? `${auth.keyName || "<name>"}: ${auth.keyValue || "<value>"}` : `?${auth.keyName || "<name>"}=${auth.keyValue || "<value>"}`;
      default:
        return "";
    }
  });
</script>

{#if !compact}
  <SectionBar title="Authorization" enabled={auth.enabled} onchange={(v) => (auth.enabled = v)} showToggle={toggleable && auth.kind !== "none"} />
{/if}

{#snippet note()}
  <span class="note">
    {reference ? "Written as" : "Choosing one writes"} <code>{written}</code> as the Bearer token. It works in Rider, and not in VS Code, whose REST Client sends it as written.
    <button class="link" onclick={openEnvironments}>Open Environments</button>
  </span>
{/snippet}

<div class="auth" class:compact class:off={!auth.enabled && auth.kind !== "none"}>
  <div class="left">
    <div class="field">
      <span>Type</span>
      <Select bind:this={typeSelect} class="auth-select" options={types} value={typeChosen ? type : ("" as AuthType)} onchange={chooseType} label="Authorization type" placeholder="Choose…" />
    </div>
    {#if !typeChosen}
      <!-- No type chosen yet: nothing to say until there is one. -->
    {:else if compact}
      <!-- One short line beside the Type list; the rest is the ⓘ's (InfoTip). -->
      <p class="muted help">
        {#if type === "none"}
          Any authorization the requests have is removed.
        {:else if type === "basic"}
          Base64-encoded into the Authorization header.
        {:else if type === "bearer"}
          Sent in the Authorization header. <InfoTip label="About Bearer Token" text={"Use {{variables}} to keep secrets in an environment."} />
        {:else if type === "oauth2"}
          Acquired when the request is sent. <button class="link" onclick={openEnvironments}>Open Environments</button>
          <InfoTip label="About OAuth 2.0" text={`${oauthHelp}\n${referenceNote}`} />
        {:else}
          Sent as a header or query parameter.
        {/if}
      </p>
    {:else}
      <p class="muted help">
        {#if type === "none"}
          This request does not use any authorization.
        {:else if type === "basic"}
          Username and password are Base64-encoded into the Authorization header when the request is sent.
        {:else if type === "bearer"}
          The token is sent in the Authorization header. Use <code>{"{{variables}}"}</code> to keep secrets in an environment.
        {:else if type === "oauth2"}
          {#if reference}
            The token is the {reference.member === "idToken" ? "ID token" : "Acquired token"} of Auth configuration <code>{reference.name}</code>: HttpDesk acquires it when the request is sent, and sends it as a Bearer token in the Authorization header.
          {:else}
            An Auth configuration of the environment says how to obtain a token: HttpDesk acquires it when the request is sent, and sends it as a Bearer token in the Authorization header.
          {/if}
        {:else}
          The key is sent as a header or query parameter.
        {/if}
      </p>
    {/if}
    {#if type === "oauth2" && !reference}
      <!-- OAuth 2.0 chosen with nothing to write yet: the file keeps what it has until a configuration is picked. -->
      <div class="preview">
        <span class="muted">In the .http file</span>
        <span class="muted pending">{preview ? "Unchanged until an Auth configuration is chosen:" : "Written when an Auth configuration is chosen."}</span>
        {#if preview}<code class="selectable">{auth.enabled ? "" : "#~ "}{preview}</code>{/if}
      </div>
    {:else if preview}
      <div class="preview">
        <span class="muted">In the .http file</span>
        <code class="selectable">{auth.enabled ? "" : "#~ "}{preview}</code>
      </div>
    {/if}
  </div>

  <div class="right" class:empty-pane={type === "none"}>
    {#if type === "basic"}
      <div class="field">
        <span>Username</span>
        <VarField class="input mono" value={auth.username} onchange={(v) => (auth.username = v)} placeholder={"{{username}}"} label="Username" invalid={!!usernameError} {variables} {onenter} />
        {#if usernameError}<span class="field-error" role="alert">{usernameError}</span>{/if}
      </div>
      <div class="field">
        <span>Password</span>
        <div class="with-btn">
          <VarField class="input mono" value={auth.password} onchange={(v) => (auth.password = v)} placeholder={"{{password}}"} label="Password" masked={!reveal} {variables} {onenter} />
          <button class="icon-btn" aria-label={reveal ? "Hide" : "Show"} use:tooltip onclick={() => (reveal = !reveal)}><Icon name={reveal ? "eye-off" : "eye"} /></button>
        </div>
      </div>
    {:else if type === "bearer"}
      <div class="field">
        <span>Token</span>
        <div class="with-btn">
          <VarField class="input mono" value={auth.token} onchange={(v) => (auth.token = v)} placeholder={"{{token}}"} label="Token" masked={!reveal && !auth.token.startsWith("{{")} {variables} {onenter} />
          <button class="icon-btn" aria-label={reveal ? "Hide" : "Show"} use:tooltip onclick={() => (reveal = !reveal)}><Icon name={reveal ? "eye-off" : "eye"} /></button>
        </div>
      </div>
    {:else if type === "oauth2"}
      {#if configurationOptions.length}
        <div class="field">
          <span>Auth configuration</span>
          <Select bind:this={configurationSelect} class="auth-select" options={configurationOptions} value={reference?.name ?? ""} onchange={useConfiguration} label="Auth configuration" placeholder="Choose…" />
          {#if !compact}{@render note()}{/if}
        </div>
        <div class="field">
          <span>Send</span>
          <SegmentedControl label="Send" options={sendOptions} value={member} onchange={chooseSend} />
        </div>
      {:else}
        <div class="empty">
          <p class="muted">
            {envName === null ? "No environment is selected. Auth configurations belong to one." : `Environment "${envName}" has no Auth configurations.`}
          </p>
          <button class="link" onclick={createConfiguration}>Create Auth configuration…</button>
        </div>
      {/if}
      {#if reference && !compact}
        <AuthConfigurationStatus name={reference.name} {filePath} {envName} {configurations} />
      {/if}
    {:else if type === "apiKey"}
      <div class="field">
        <span>Key</span>
        <VarField class="input mono" value={auth.keyName} onchange={(v) => (auth.keyName = v)} placeholder="X-API-Key" label="Key" invalid={!!keyNameError} {variables} {onenter} />
        {#if keyNameError}<span class="field-error" role="alert">{keyNameError}</span>{/if}
      </div>
      <div class="field">
        <span>Value</span>
        <VarField class="input mono" value={auth.keyValue} onchange={(v) => (auth.keyValue = v)} placeholder={"{{apiKey}}"} label="Value" {variables} {onenter} />
      </div>
      <div class="field">
        <span>Add to</span>
        <Select class="auth-select" options={locations} value={auth.keyLocation} onchange={(v) => (auth.keyLocation = v)} label="Add to" />
      </div>
    {/if}
  </div>
</div>

<style>
  .auth {
    display: grid;
    grid-template-columns: minmax(200px, 0.8fr) 1.2fr;
    gap: 24px;
  }
  .auth.off .right,
  .auth.off .preview code {
    opacity: 0.5;
  }
  .left,
  .right {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }
  .left {
    border-right: 1px solid var(--border);
    padding-right: 24px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 12px;
    color: var(--muted);
  }
  .field :global(.var-field),
  .field :global(.auth-select) {
    width: 100%;
    color: var(--text);
  }
  .note {
    font-size: 11.5px;
    line-height: 1.55;
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    font-size: 12px;
  }
  .empty p {
    margin: 0;
  }
  .field-error {
    color: var(--danger);
    font-size: 11.5px;
  }
  .field :global(.var-field:has([aria-invalid="true"])) {
    border-color: var(--danger);
  }
  .with-btn {
    display: flex;
    gap: 4px;
    align-items: center;
  }
  .with-btn :global(.var-field) {
    flex: 1;
  }
  .help {
    margin: 0;
    font-size: 12px;
    line-height: 1.55;
  }
  code {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .preview {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 11.5px;
  }
  /* Compact (a dialog): one grid, the left and right panes' parts placed in it. */
  .auth.compact {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--space-3) var(--space-4);
    align-items: start;
  }
  .compact .left,
  .compact .right {
    display: contents;
  }
  .compact .left .help {
    align-self: end;
    padding-block: var(--space-1);
  }
  .compact .right > :is(.empty, .note),
  .compact .preview {
    grid-column: 1 / -1;
  }
  .compact .right > .field:only-child {
    grid-column: 1 / -1;
  }
  .compact .note {
    color: var(--muted);
  }
  .compact .preview {
    order: 1;
  }
  .compact .right.empty-pane {
    display: none;
  }
  .pending {
    font-size: 11.5px;
  }
  .preview code {
    padding: 6px 8px;
    border-radius: var(--radius-sm);
    background: var(--panel-2);
    border: 1px solid var(--border);
    word-break: break-all;
    color: var(--text-2);
  }
</style>

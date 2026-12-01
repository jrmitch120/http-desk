<script lang="ts">
  // The form for one Auth configuration in the Environments modal (#272, #275): a grant
  // picker and the fields of the chosen grant (`GRANTS` in src/lib/authConfiguration.ts),
  // one branch per field kind. A field says under itself what is wrong with its value
  // before anything is sent (`fieldProblem`), in the place of its help line. A
  // configuration the form doesn't edit (a grant HttpDesk doesn't support, or a
  // `"Type": "Mock"`, which requests do use) is shown read-only with the reason, and
  // kept as written.
  // It edits the modal's copy of the entry in place, so the modal's Save, dirty state
  // and Cancel treat it like a variable edit; keys it has no field for stay as written.
  //
  // The Client Secret never goes to the shared file from here: what is typed becomes a
  // Secret of the environment and the entry gets a `{{variable}}` reference
  // (`writeSecret`). A literal found there is shown with a warning and a way to move it.
  //
  // Its owner renders one form per configuration (`{#key}`), so what a form remembers
  // (a revealed secret, the parameter rows) never carries over to another.
  import { untrack } from "svelte";
  import Banner from "./Banner.svelte";
  import Icon from "./Icon.svelte";
  import KeyValueGrid from "./KeyValueGrid.svelte";
  import Select from "./Select.svelte";
  import Toggle from "./Toggle.svelte";
  import VarField from "../lib/codemirror/VarField.svelte";
  import type { VarProvider } from "../lib/codemirror/setup";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import {
    GRANTS,
    KEYS,
    choiceOf,
    fieldProblem,
    grantOf,
    parameterRows,
    parametersValue,
    readOnlyRows,
    secretState,
    setChoice,
    setText,
    setToggle,
    switchGrant,
    textOf,
    toggleOf,
    unknownKeys,
    unsupportedReason,
    usableAsWritten,
    writeSecret,
    type ChoiceField,
    type ParameterRow,
    type SecretField,
  } from "../lib/authConfiguration";
  import { MASK } from "../lib/vars";
  import type { AuthConfigurationEntry, EnvVar, Environment } from "../lib/types";

  interface Props {
    /** The configuration, in the modal's edited set. Bound: it is changed in place. */
    configuration: AuthConfigurationEntry;
    /** The environment it belongs to: where its client secret is kept, as a Secret. Bound for that. */
    environment: Environment;
    /** The folder's shared variables: a new Secret takes none of their names. */
    shared: EnvVar[];
    /** What the values can refer to: the environment's variables. */
    variables: VarProvider;
    /** Where the folder's files are, for the hints: `api/` (nothing at the root). */
    filePrefix: string;
  }
  let { configuration = $bindable(), environment = $bindable(), shared, variables, filePrefix }: Props = $props();

  const value = $derived(configuration.value);
  const grant = $derived(grantOf(value));
  const unknown = $derived(grant ? unknownKeys(value, grant) : []);
  const grantOptions = GRANTS.map((g) => ({ value: g.value, label: g.label }));

  /** Another grant keeps the values both have; the old grant's own keys come back with it (`switchGrant`). */
  function setGrant(next: string) {
    const to = GRANTS.find((g) => g.value === next);
    if (to) switchGrant(value, to);
  }

  /** A value with its variables filled in, for judging it; null when one of them isn't known here. */
  function resolved(text: string): string | null {
    const resolution = variables.resolve(text);
    return resolution.undefined.length || resolution.circular.length || resolution.asked.length ? null : resolution.value;
  }

  // ---- the secret
  let revealed = $state(false);
  /** What a secret field shows: the Secret's value, or a literal the shared file has. */
  function secretText(field: SecretField): string {
    const state = secretState(value, field.key);
    if (state.kind === "literal") return state.value;
    if (state.kind !== "reference") return "";
    return environment.variables.find((v) => v.name.trim() === state.variable)?.value ?? "";
  }
  /** Whether the Secret a field refers to is one of this environment's own variables. */
  const ownVariable = (name: string) => environment.variables.some((v) => v.name.trim() === name);

  // ---- custom request parameters
  /** The rows being edited; null when the file's value isn't one rows can write back (it is left alone). */
  let parameters = $state<ParameterRow[] | null>(untrack(() => parameterRows($state.snapshot(configuration.value)[KEYS.customRequestParameters])));
  function setParameters(key: string, rows: ParameterRow[]) {
    parameters = rows;
    const written = parametersValue($state.snapshot(rows) as ParameterRow[]);
    if (written === undefined) delete value[key];
    else value[key] = written;
  }

  /** A choice's options, with the file's own value when it is none of them. */
  function choiceOptions(field: ChoiceField) {
    const current = choiceOf(value, field);
    return field.options.some((o) => o.value === current) ? field.options : [...field.options, { value: current, label: `${current} (as written)` }];
  }
</script>

<div class="form" role="group" aria-label="Auth configuration {configuration.name}">
  {#if !grant}
    <Banner severity="info" inline>
      This Auth configuration can't be edited here{usableAsWritten(value) ? "" : ", and requests can't use it"}. {unsupportedReason(value)} It is kept as written: edit it in
      <span class="mono">{filePrefix}http-client.env.json</span>.
    </Banner>
    <dl class="as-written" aria-label="As written">
      {#each readOnlyRows(value) as row (row.key)}
        <dt class="mono">{row.key}</dt>
        <dd class="mono">{row.masked ? MASK : row.text}</dd>
      {/each}
    </dl>
  {:else}
    <div class="field">
      <span>Grant type</span>
      <Select class="auth-config-select" options={grantOptions} value={grant.value} onchange={setGrant} label="Grant type" />
    </div>

    {#each grant.fields as field (field.key)}
      {#if field.kind === "text"}
        {@const problem = fieldProblem(value, field, resolved)}
        <div class="field">
          <span>{field.label}</span>
          <VarField class="input mono" value={textOf(value, field.key)} onchange={(v) => setText(value, field.key, v)} placeholder={field.placeholder} label={field.label} {variables} />
          <!-- In the help line's place, so flagging a field moves nothing. -->
          {#if problem}<small class="problem" class:two-lines={field.loopback} role="status">{problem}</small>{:else if field.help}<small class="muted" class:two-lines={field.loopback}>{field.help}</small>{/if}
        </div>
      {:else if field.kind === "secret"}
        {@const state = secretState(value, field.key)}
        {@const problem = fieldProblem(value, field, resolved)}
        <div class="field">
          <span>{field.label}</span>
          <div class="with-btn">
            <VarField class="input mono" value={secretText(field)} onchange={(v) => writeSecret(environment, shared, configuration, v, field.key, field.optional)} placeholder={field.optional ? "No secret: a public client" : "Secret value"} label={field.label} masked={!revealed} />
            <button class="icon-btn" aria-label={revealed ? `Hide ${field.label}` : `Show ${field.label}`} use:tooltip onclick={() => (revealed = !revealed)}>
              <Icon name={revealed ? "eye-off" : "eye"} size={14} />
            </button>
          </div>
          <!-- One line of text in a room that is always there (three lines, the longest note), so the warning, the flag and the hints replace one another without moving a field. -->
          {#if state.kind === "literal"}
            <small class="problem three-lines" role="status">
              The {field.label} is written in <span class="mono">{filePrefix}http-client.env.json</span>, the shared file, where it can be committed.
              <button class="link" onclick={() => writeSecret(environment, shared, configuration, state.value, field.key)}>Move to private file</button>
            </small>
          {:else if problem}
            <small class="problem three-lines" role="status">{problem}</small>
          {:else if state.kind === "reference"}
            <small class="muted three-lines">
              {#if ownVariable(state.variable)}
                Kept as Secret <code>{state.variable}</code> in <span class="mono">{filePrefix}http-client.private.env.json</span>; the shared file has only
                <code>{`{{${state.variable}}}`}</code>.
              {:else}
                The shared file has <code>{`{{${state.variable}}}`}</code>, which this environment doesn't define itself. A value typed above is kept as Secret
                <code>{state.variable}</code> in <span class="mono">{filePrefix}http-client.private.env.json</span>.
              {/if}
            </small>
          {:else if state.kind === "expression"}
            <small class="muted three-lines">The shared file has <code>{state.text}</code> here. A value typed above replaces it with a Secret.</small>
          {:else}
            <small class="muted three-lines">{#if field.optional}Optional: leave it empty for a public client.{/if} Saved as a Secret in <span class="mono">{filePrefix}http-client.private.env.json</span>; the shared file gets only a reference to it.</small>
          {/if}
        </div>
      {:else if field.kind === "choice"}
        <div class="field">
          <span>{field.label}</span>
          <Select class="auth-config-select" options={choiceOptions(field)} value={choiceOf(value, field)} onchange={(v) => setChoice(value, field, v)} label={field.label} />
          {#if field.help}<small class="muted">{field.help}</small>{/if}
        </div>
      {:else if field.kind === "toggle"}
        {@const problem = fieldProblem(value, field, resolved)}
        {@const ownSettings = typeof value[field.key] === "object" && value[field.key] !== null}
        <div class="field row">
          <Toggle checked={toggleOf(value, field)} onchange={(on) => setToggle(value, field, on)} label={field.label} title={field.help} />
          <!-- What the file wrote its own way is said in the help line's room, which is always two lines: using the switch moves nothing. -->
          {#if problem}
            <small class="problem two-lines" role="status">{problem}</small>
          {:else if ownSettings}
            <small class="muted two-lines">The file gives <code>{field.key}</code> settings of its own, kept as written while it stays on.</small>
          {:else}
            <small class="muted two-lines">{field.help ?? ""}</small>
          {/if}
        </div>
      {:else if field.kind === "parameters"}
        <div class="field">
          <span>{field.label}</span>
          {#if field.help}<small class="muted">{field.help}</small>{/if}
          {#if parameters}
            <KeyValueGrid
              bind:items={() => parameters ?? [], (rows) => setParameters(field.key, rows)}
              columns={[{ id: "name", width: "40%" }, "value", "delete"]}
              blank={(): ParameterRow => ({ name: "", value: "" })}
              carry={["use"]}
              label={field.label}
              bulkEdit={false}
              namePlaceholder="Parameter"
              onchange={(rows) => setParameters(field.key, rows)}
              {variables}
            />
          {:else}
            <small class="muted">Written in a form this grid can't show; kept as written in <span class="mono">{filePrefix}http-client.env.json</span>.</small>
          {/if}
        </div>
      {/if}
    {/each}

    {#if unknown.length}
      <small class="muted unknown">
        Also in the file, kept as written:
        {#each unknown as key, i (key)}{i ? ", " : " "}<code>{key}</code>{/each}
      </small>
    {/if}
  {/if}
</div>

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 12px;
    color: var(--muted);
    min-width: 0;
  }
  .field.row {
    flex-direction: row;
    align-items: center;
    gap: 10px;
  }
  .field :global(.var-field),
  .field :global(.auth-config-select) {
    width: 100%;
    color: var(--text);
  }
  .with-btn {
    display: flex;
    gap: 4px;
    align-items: center;
  }
  .with-btn :global(.var-field) {
    flex: 1;
    min-width: 0;
  }
  small {
    font-size: 11.5px;
    line-height: 1.5;
  }
  code {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .problem {
    color: var(--warning);
  }
  /* Room for the longest reason and for the help line alike, so one replacing the other moves nothing. */
  .two-lines {
    min-height: 3em;
  }
  .three-lines {
    min-height: 4.5em;
  }
  .field.row small {
    flex: 1;
    min-width: 0;
  }
  small .link {
    font-size: inherit;
  }
  /* Monospace text inside a note keeps to the note's own lines (its font's metrics would otherwise make a line taller). */
  small code,
  small .mono {
    line-height: 1;
  }
  .as-written {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 4px 14px;
    margin: 0;
    font-size: 12px;
  }
  .as-written dt {
    color: var(--muted);
  }
  .as-written dd {
    margin: 0;
    overflow-wrap: anywhere;
    user-select: text;
  }
</style>

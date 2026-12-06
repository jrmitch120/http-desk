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
  // The fields are grouped in sections (`SECTIONS`: Endpoints, Client, Token, Custom
  // request parameters, the last collapsed while it has no rows), each with a short label
  // and a short muted hint under it; an ⓘ only where more can't be cut short (`help`).
  // Fields sit further from each other than a label from its field. A field's problem
  // shows in the slot under it once the user
  // has left the field, after a Save attempt (`attempted`), or at once for a
  // configuration that wasn't just created (`fresh`): a new one doesn't open in red.
  // Errors are red and keep the configuration from being saved (`configurationErrors`);
  // what the file wrote its own way is a warning, in amber.
  //
  // Its owner renders one form per configuration (`{#key}`), so what a form remembers
  // (a revealed secret, the parameter rows, the fields left) never carries over to another.
  import { untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import Banner from "./Banner.svelte";
  import DisclosureButton from "./DisclosureButton.svelte";
  import InfoTip from "./InfoTip.svelte";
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
    SECTIONS,
    choiceOf,
    fieldProblem,
    grantOf,
    parameterRows,
    parametersValue,
    problemTone,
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
    type Field,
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
    /** Just created in this window: its problems wait until a field is left or Save is tried. */
    fresh?: boolean;
    /** Save was tried with problems: every field shows its own. */
    attempted?: boolean;
  }
  let { configuration = $bindable(), environment = $bindable(), shared, variables, filePrefix, fresh = false, attempted = false }: Props = $props();

  /** The fields the user has left (focus went out of them): their problems show. */
  const left = new SvelteSet<string>();
  /** `field`'s problem, when it is to be shown yet. */
  function shownProblem(field: Field): string | null {
    if (fresh && !attempted && !left.has(field.key)) return null;
    return fieldProblem(value, field, resolved);
  }
  /** The fields of the grant in section `id`, in the grant's order. */
  const inSection = (id: string) => grant?.fields.filter((f) => f.section === id) ?? [];
  /** The custom request parameters, shown while there are rows or the user opened them. */
  let parametersOpen = $state(untrack(() => parameterRows($state.snapshot(configuration.value)[KEYS.customRequestParameters])?.length !== 0));

  const value = $derived(configuration.value);
  const grant = $derived(grantOf(value));
  const unknown = $derived(grant ? unknownKeys(value, grant) : []);
  const grantOptions = GRANTS.map((g) => ({ value: g.value, label: g.label }));
  /** The switches the file wrote its own way as the form opened: their note's line stays when the note goes, so using the switch moves nothing. */
  const notedSwitches = untrack(() =>
    (grant?.fields ?? []).filter((f) => f.kind === "toggle" && (fieldProblem(value, f, () => null) !== null || (typeof value[f.key] === "object" && value[f.key] !== null))).map((f) => f.key),
  );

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

{#snippet label(field: Field)}
  <span class="label-row"><span class="label">{field.label}</span>{#if field.help}<InfoTip label="About {field.label}" text={field.help} />{/if}</span>
{/snippet}

{#snippet problemLine(field: Field, problem: string | null)}
  <!-- The line under a field holds its hint, or its flag in the hint's place: a flag appearing as the user moves on moves nothing below. -->
  {#if problem}
    <small class="problem {problemTone(field)} slot" class:two-lines={field.kind === "text" && field.loopback} role="status">{problem}</small>
  {:else if field.hint}
    <small class="muted slot" class:two-lines={field.kind === "text" && field.loopback}>{field.hint}</small>
  {/if}
{/snippet}

{#snippet fieldOf(field: Field)}
  {#if field.kind === "text"}
    <div class="field" data-key={field.key} onfocusout={() => left.add(field.key)}>
      {@render label(field)}
      <VarField class="input mono" value={textOf(value, field.key)} onchange={(v) => setText(value, field.key, v)} placeholder={field.placeholder} label={field.label} invalid={!!shownProblem(field)} {variables} />
      {@render problemLine(field, shownProblem(field))}
    </div>
  {:else if field.kind === "secret"}
    {@const state = secretState(value, field.key)}
    {@const problem = shownProblem(field)}
    <div class="field" data-key={field.key} onfocusout={() => left.add(field.key)}>
      {@render label(field)}
      <div class="with-btn">
        <VarField class="input mono" value={secretText(field)} onchange={(v) => writeSecret(environment, shared, configuration, v, field.key, field.optional)} placeholder={field.optional ? "No secret: a public client" : "Secret value"} label={field.label} masked={!revealed} invalid={!!problem} />
        <button class="icon-btn" aria-label={revealed ? `Hide ${field.label}` : `Show ${field.label}`} use:tooltip onclick={() => (revealed = !revealed)}>
          <Icon name={revealed ? "eye-off" : "eye"} size={14} />
        </button>
      </div>
      <!-- One slot for where the secret is kept, the warning and the flag alike: one replacing another moves nothing. -->
      {#if state.kind === "literal"}
        <small class="problem warning slot" role="status">
          Written in the shared file, where it can be committed.
          <button class="link" onclick={() => writeSecret(environment, shared, configuration, state.value, field.key)}>Move to private file</button>
        </small>
      {:else if problem}
        <small class="problem error slot" role="status">{problem}</small>
      {:else if state.kind === "reference"}
        <small class="muted slot">
          {#if ownVariable(state.variable)}
            Kept in the private env file; the shared file has <code>{`{{${state.variable}}}`}</code>.
          {:else}
            The shared file has <code>{`{{${state.variable}}}`}</code>, not defined here; a value typed here becomes that Secret.
          {/if}
        </small>
      {:else if state.kind === "expression"}
        <small class="muted slot">The shared file has <code>{state.text}</code>; a value typed here replaces it with a Secret.</small>
      {:else}
        <small class="muted slot">{field.hint ?? "Kept in the private env file, never the shared one."}</small>
      {/if}
    </div>
  {:else if field.kind === "choice"}
    <div class="field" data-key={field.key}>
      {@render label(field)}
      <Select class="auth-config-select" options={choiceOptions(field)} value={choiceOf(value, field)} onchange={(v) => setChoice(value, field, v)} label={field.label} />
      {#if field.hint}<small class="muted slot">{field.hint}</small>{/if}
    </div>
  {:else if field.kind === "toggle"}
    {@const problem = shownProblem(field)}
    {@const ownSettings = typeof value[field.key] === "object" && value[field.key] !== null}
    <div class="field" data-key={field.key}>
      <div class="switch-row">
        {@render label(field)}
        <Toggle checked={toggleOf(value, field)} onchange={(on) => setToggle(value, field, on)} ariaLabel={field.label} />
      </div>
      <!-- What the file wrote its own way: below the switch, which using moves nothing. -->
      {#if problem}
        <small class="problem {problemTone(field)} slot" role="status">{problem}</small>
      {:else if ownSettings}
        <small class="muted slot">The file gives <code>{field.key}</code> settings of its own, kept as written while it stays on.</small>
      {:else if field.hint}
        <small class="muted slot">{field.hint}</small>
      {:else if notedSwitches.includes(field.key)}
        <small class="slot" aria-hidden="true"></small>
      {/if}
    </div>
  {/if}
{/snippet}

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
      <span class="label-row"><span class="label">Grant type</span></span>
      <Select class="auth-config-select" options={grantOptions} value={grant.value} onchange={setGrant} label="Grant type" />
    </div>

    {#each SECTIONS as section (section.id)}
      {@const fields = inSection(section.id)}
      {#if fields.length && section.id === "parameters"}
        {@const field = fields[0]}
        <section class="group" aria-labelledby="auth-section-{section.id}">
          <h3 class="disclosure-row" id="auth-section-{section.id}">
            <DisclosureButton expanded={parametersOpen} controls="auth-parameters" ontoggle={(open) => (parametersOpen = open)}>
              {section.label}{#if parameters?.length}<span class="count" aria-hidden="true">{parameters.filter((r) => r.name.trim()).length}</span>{/if}
            </DisclosureButton>
            {#if field.help}<InfoTip label="About {field.label}" text={field.help} />{/if}
          </h3>
          <div id="auth-parameters" class="parameters" hidden={!parametersOpen}>
            {#if field.hint}<small class="muted">{field.hint}</small>{/if}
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
        </section>
      {:else if fields.length}
        <section class="group" aria-labelledby="auth-section-{section.id}">
          <h3 id="auth-section-{section.id}">{section.label}</h3>
          {#each fields as field (field.key)}
            {@render fieldOf(field)}
          {/each}
        </section>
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
  /* The rhythm: a label sits closest to its field (and the field to its hint), fields
     further apart, sections further still. */
  .form {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
    min-width: 0;
    /* Lines of a readable length in a wide window; the switches stay near their labels. */
    max-width: 600px;
  }
  .group {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    min-width: 0;
  }
  .parameters {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .parameters[hidden] {
    display: none;
  }
  h3 {
    margin: 0;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    padding-bottom: var(--space-1);
    border-bottom: 1px solid var(--border);
  }
  /* The parameters' heading opens them: its hover fill reaches as far above the text as
     below (`.disclosure-row`), and the margin keeps the text where the other headings' is. */
  h3.disclosure-row {
    padding-top: var(--space-1);
    margin-top: calc(-1 * var(--space-1));
  }
  h3 .count {
    margin-left: var(--space-1);
    color: var(--faint);
    font-weight: 400;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    font-size: 12px;
    color: var(--muted);
    min-width: 0;
  }
  .label-row {
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }
  .switch-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
  }
  .field :global(.var-field),
  .field :global(.auth-config-select) {
    width: 100%;
    color: var(--text);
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
  .problem.error {
    color: var(--danger);
  }
  .problem.warning {
    color: var(--warning);
  }
  /* The line under a field that can be flagged: its hint, or its flag (a Redirect URL's reason can take two lines). */
  .slot {
    min-height: 1.5em;
  }
  .two-lines {
    min-height: 3em;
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

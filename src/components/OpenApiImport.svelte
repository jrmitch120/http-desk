<script lang="ts">
  // OpenAPI → .http generation wizard: pick a spec, select operations, generate.
  import { open } from "@tauri-apps/plugin-dialog";
  import { SvelteSet } from "svelte/reactivity";
  import { api, errorMessage } from "../lib/api";
  import { joinPath, slugify } from "../lib/http";
  import { app } from "../lib/store.svelte";
  import type { BaseUrlMode, Grouping, OperationInfo, SpecSummary } from "../lib/types";
  import Badge from "./Badge.svelte";
  import Banner from "./Banner.svelte";
  import Checkbox from "./Checkbox.svelte";
  import Icon from "./Icon.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import Modal from "./Modal.svelte";
  import SegmentedControl, { type SegmentedOption } from "./SegmentedControl.svelte";
  import Select, { type SelectOption } from "./Select.svelte";
  import Toggle from "./Toggle.svelte";
  import { textFieldAttrs } from "../lib/textField";

  const sources: SegmentedOption<"file" | "url">[] = [
    { value: "file", label: "File", icon: "file" },
    { value: "url", label: "URL", icon: "globe" },
  ];
  const groupings: SegmentedOption<Grouping>[] = [
    { value: "tag", label: "Tag" },
    { value: "path", label: "Path" },
    { value: "single", label: "Single file" },
  ];
  const baseUrlModes: SegmentedOption<BaseUrlMode>[] = [
    { value: "variable", label: "Environment variable" },
    { value: "fixed", label: "Fixed URL" },
  ];

  let step = $state<"source" | "select">("source");
  let kind = $state<"file" | "url">("file");
  let filePath = $state("");
  let url = $state("");
  let loading = $state(false);
  let loadError = $state<string | null>(null);

  let source = $state("");
  let summary = $state<SpecSummary | null>(null);
  const selected = new SvelteSet<string>();
  let collapsed = $state<Record<string, boolean>>({});
  let filter = $state("");
  let showWarnings = $state(false);

  let grouping = $state<Grouping>("tag");
  let baseUrlVariable = $state("baseUrl");
  let baseUrlMode = $state<BaseUrlMode>("variable");
  // Fixed URL: one of the spec's servers (the first, to start with) or typed in.
  let fixedBaseUrl = $state("");
  let paramDescriptions = $state(true);
  // Opt-in (#276): the reference it writes is read by Rider, not by VS Code (ADR-0007).
  let authConfigurations = $state(false);
  let outputDir = $state("");
  let generating = $state(false);

  const groupOf = (op: OperationInfo) => op.tags[0] ?? "default";
  const segmentOf = (op: OperationInfo) => op.path.split("/").filter(Boolean)[0]?.replace(/[{}]/g, "") || "root";

  const groups = $derived.by(() => {
    const map = new Map<string, OperationInfo[]>();
    for (const op of summary?.operations ?? []) {
      const g = groupOf(op);
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(op);
    }
    return [...map].map(([name, ops]) => ({ name, ops }));
  });

  const filtered = $derived.by(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return groups;
    const match = (op: OperationInfo) =>
      [op.path, op.method, op.summary ?? "", op.operationId ?? "", ...op.tags].some((s) => s.toLowerCase().includes(q));
    return groups.map((g) => ({ name: g.name, ops: g.ops.filter(match) })).filter((g) => g.ops.length);
  });

  const baseVar = $derived(baseUrlVariable.trim() || "baseUrl");
  const serverOptions = $derived<SelectOption[]>(
    (summary?.servers ?? []).map((s) => ({ value: s.url, label: s.url, note: s.description ?? undefined })),
  );

  const baseUrlReady = $derived(baseUrlMode === "variable" || fixedBaseUrl.trim() !== "");
  const total = $derived(summary?.operations.length ?? 0);
  const allSelected = $derived(total > 0 && selected.size === total);

  const fileCount = $derived.by(() => {
    const ops = (summary?.operations ?? []).filter((o) => selected.has(o.id));
    if (!ops.length) return 0;
    if (grouping === "single") return 1;
    return new Set(ops.map(grouping === "tag" ? groupOf : segmentOf)).size;
  });

  async function browseSpec() {
    const picked = await open({ multiple: false, filters: [{ name: "OpenAPI", extensions: ["yaml", "yml", "json"] }] });
    if (typeof picked === "string") filePath = picked;
  }

  async function browseOutput() {
    const picked = await open({ directory: true, defaultPath: outputDir || app.root || undefined });
    if (typeof picked === "string") outputDir = picked;
  }

  async function load() {
    const src = (kind === "file" ? filePath : url).trim();
    if (!src) return;
    loading = true;
    loadError = null;
    try {
      const s = await api.openapiLoad(src);
      source = src;
      summary = s;
      selected.clear();
      for (const op of s.operations) selected.add(op.id);
      collapsed = {};
      filter = "";
      if (!outputDir && app.root) outputDir = joinPath(app.root, slugify(s.title));
      fixedBaseUrl = s.servers[0]?.url ?? "http://localhost";
      step = "select";
    } catch (e) {
      loadError = errorMessage(e);
    } finally {
      loading = false;
    }
  }

  function toggleGroup(ops: OperationInfo[]) {
    const all = ops.every((o) => selected.has(o.id));
    for (const o of ops) all ? selected.delete(o.id) : selected.add(o.id);
  }

  function toggleOp(id: string) {
    selected.has(id) ? selected.delete(id) : selected.add(id);
  }

  function selectAll(on: boolean) {
    selected.clear();
    if (on) for (const op of summary?.operations ?? []) selected.add(op.id);
  }

  async function generate() {
    if (!summary || !selected.size || !outputDir.trim() || !baseUrlReady) return;
    generating = true;
    const dir = outputDir.trim();
    const options = {
      operationIds: allSelected ? [] : summary.operations.filter((o) => selected.has(o.id)).map((o) => o.id),
      grouping,
      baseUrlVariable: baseVar,
      baseUrlMode,
      fixedBaseUrl: baseUrlMode === "fixed" ? fixedBaseUrl.trim() : "",
      singleFileName: null,
      paramDescriptions,
      authConfigurations,
    };
    try {
      const preview = await api.openapiGenerate({ source, options, outputDir: dir, overwrite: false, dryRun: true });
      const overwrite = preview.conflicts.length > 0;
      if (overwrite && !(await app.confirmOverwrite(preview.conflicts))) return;
      const report = await api.openapiGenerate({ source, options, outputDir: dir, overwrite, dryRun: false });
      if (!report.written) {
        app.toast("error", "Nothing was written — the target files already exist.");
        return;
      }
      await app.refreshTree();
      // Open documents among them (unsaved edits included, as confirmed) now show the new contents.
      await app.reloadOpen(report.files);
      await app.loadEnvironments();
      app.expanded[dir] = true;
      if (!app.envName && report.environments[0]) await app.selectEnvironment(report.environments[0]);
      if (report.files[0]) {
        app.expanded[report.files[0]] = true;
        await app.openRequest(report.files[0], { index: 0 });
      }
      const n = selected.size;
      const envs = report.environments;
      const plural = envs.length > 1 ? "s" : "";
      const envNote = !envs.length
        ? ""
        : baseUrlMode === "fixed"
          ? ` Credentials added to environment${plural} ${envs.join(", ")}; secrets go to http-client.private.env.json.`
          : ` Base URL${plural} added to environment${plural} ${envs.join(", ")}; credentials go to http-client.private.env.json.`;
      app.toast("success", `Generated ${n} request${n === 1 ? "" : "s"} in ${report.files.length} file${report.files.length === 1 ? "" : "s"}.${envNote}`);
      if (report.gitignoreUpdated) app.gitignoreUpdated("");
      if (report.warnings.length) {
        // The core lists a redirect URL to register first, so it is among the three shown.
        app.toast("info", `${report.warnings.length} warning${report.warnings.length === 1 ? "" : "s"}: ${report.warnings.slice(0, 3).join("; ")}${report.warnings.length > 3 ? "…" : ""}`);
      }
      app.modal = null;
    } catch (e) {
      app.toast("error", `Generation failed: ${errorMessage(e)}`);
    } finally {
      generating = false;
    }
  }

  function close() {
    if (app.dialog) return;
    app.modal = null;
  }
</script>

<Modal title="Import OpenAPI specification" width="900px" height="640px" onclose={close}>
  {#if step === "source"}
    <div class="source">
      <p class="intro muted">
        Generate standard <span class="mono">.http</span> files from an OpenAPI 3.0 or 3.1 specification (JSON or YAML). Requests stay plain, portable text you can edit anywhere.
      </p>
      <SegmentedControl label="Specification source" options={sources} value={kind} onchange={(v) => (kind = v)} />
      {#if kind === "file"}
        <label class="field">
          <span>Specification file</span>
          <div class="row">
            <input {...textFieldAttrs} class="input mono grow" placeholder="/path/to/openapi.yaml" bind:value={filePath} onkeydown={(e) => e.key === "Enter" && load()} />
            <button class="btn" onclick={browseSpec}>Browse…</button>
          </div>
        </label>
      {:else}
        <label class="field">
          <span>Specification URL</span>
          <input {...textFieldAttrs} class="input mono" placeholder="https://petstore3.swagger.io/api/v3/openapi.json" bind:value={url} onkeydown={(e) => e.key === "Enter" && load()} />
        </label>
      {/if}
      {#if loadError}
        <Banner severity="error" inline><span class="selectable">{loadError}</span></Banner>
      {/if}
    </div>
  {:else if summary}
    <div class="select">
      <div class="spec-head">
        <div class="spec-title">
          <strong>{summary.title}</strong>
          <Badge size="md">v{summary.version}</Badge>
          <Badge size="md">OpenAPI {summary.openapiVersion}</Badge>
        </div>
        {#if summary.servers.length}
          <div class="servers muted">
            {#each summary.servers as s (s.url)}
              <span class="mono" use:tooltip={s.description}>{s.url}{#if s.description}<span class="desc">{` — ${s.description}`}</span>{/if}</span>
            {/each}
          </div>
        {/if}
      </div>
      {#if summary.warnings.length}
        <Banner severity="warning">
          <button class="warn-toggle" onclick={() => (showWarnings = !showWarnings)}>
            {summary.warnings.length} warning{summary.warnings.length === 1 ? "" : "s"} while reading the specification
            <Icon name={showWarnings ? "chevron-down" : "chevron-right"} size={13} />
          </button>
          {#if showWarnings}
            <ul class="warn-list selectable">
              {#each summary.warnings as w, i (i)}<li>{w}</li>{/each}
            </ul>
          {/if}
        </Banner>
      {/if}

      <div class="body">
        <div class="ops">
          <div class="ops-toolbar">
            <div class="filter">
              <Icon name="search" size={13} />
              <input {...textFieldAttrs} class="input" placeholder="Filter operations" bind:value={filter} />
            </div>
            <div class="spacer"></div>
            <span class="muted small-text">{selected.size} of {total} selected</span>
            <button class="btn small ghost" onclick={() => selectAll(true)} disabled={allSelected}>Select all</button>
            <button class="btn small ghost" onclick={() => selectAll(false)} disabled={!selected.size}>None</button>
          </div>
          <div class="op-list">
            {#each filtered as g (g.name)}
              {@const count = g.ops.filter((o) => selected.has(o.id)).length}
              <div class="group">
                <div class="group-head">
                  <button class="icon-btn" onclick={() => (collapsed[g.name] = !collapsed[g.name])} aria-label={collapsed[g.name] ? "Expand" : "Collapse"} use:tooltip>
                    <Icon name={collapsed[g.name] ? "chevron-right" : "chevron-down"} size={14} />
                  </button>
                  <Checkbox
                    checked={count === g.ops.length}
                    indeterminate={count > 0 && count < g.ops.length}
                    onchange={() => toggleGroup(g.ops)}
                    label="Select all in {g.name}"
                  />
                  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                  <span class="group-name" onclick={() => (collapsed[g.name] = !collapsed[g.name])}>{g.name}</span>
                  <span class="muted small-text">{count}/{g.ops.length}</span>
                </div>
                {#if !collapsed[g.name]}
                  {#each g.ops as op (op.id)}
                    <Checkbox class="op{op.deprecated ? ' deprecated' : ''}" checked={selected.has(op.id)} onchange={() => toggleOp(op.id)}>
                      <Badge method={op.method}>{op.method}</Badge>
                      <span class="path mono ellipsis" use:tooltip={op.path}>{op.path}</span>
                      <span class="summary muted ellipsis" use:tooltip={op.summary ?? op.operationId}>{op.summary ?? op.operationId ?? ""}</span>
                      {#if op.deprecated}<span class="dep">deprecated</span>{/if}
                    </Checkbox>
                  {/each}
                {/if}
              </div>
            {:else}
              <div class="empty-state">No operations match “{filter}”.</div>
            {/each}
          </div>
        </div>

        <div class="options">
          <h3>Output</h3>
          <div class="field">
            <span>Organize files by</span>
            <SegmentedControl label="Organize files by" options={groupings} value={grouping} onchange={(v) => (grouping = v)} />
          </div>
          <div class="field">
            <span>Base URL</span>
            <SegmentedControl label="Base URL" options={baseUrlModes} value={baseUrlMode} onchange={(v) => (baseUrlMode = v)} />
            {#if baseUrlMode === "fixed"}
              {#if serverOptions.length}
                <Select label="Server" options={serverOptions} value={fixedBaseUrl.trim()} onchange={(v) => (fixedBaseUrl = v)} placeholder="Typed URL" />
              {/if}
              <input {...textFieldAttrs} class="input mono" aria-label="Fixed URL" bind:value={fixedBaseUrl} placeholder="https://api.example.com" />
              <small class="muted">Written as <span class="mono">@{baseVar} = …</span> at the top of each file. No per-server environments.</small>
            {:else}
              <small class="muted">Each server's URL goes to an environment in <span class="mono">http-client.env.json</span>.</small>
            {/if}
            <label class="var-name">
              <span class="muted">Variable</span>
              <input {...textFieldAttrs} class="input mono" aria-label="Base URL variable" bind:value={baseUrlVariable} placeholder="baseUrl" />
            </label>
          </div>
          <div class="field">
            <span>Parameter descriptions</span>
            <Toggle checked={paramDescriptions} onchange={(v) => (paramDescriptions = v)} label={paramDescriptions ? "Included" : "Not included"} title="Write each parameter's description, allowed values and default as # @param / # @header comments" />
            <small class="muted">Shown next to params and headers. Request descriptions are always included.</small>
          </div>
          <div class="field">
            <span>OAuth 2.0</span>
            <Toggle
              checked={authConfigurations}
              onchange={(v) => (authConfigurations = v)}
              label="Generate Auth configurations"
              title={'Write an Auth configuration for each oauth2 scheme to http-client.env.json, and have its requests use {{$auth.token("scheme")}}'}
            />
            <small class="muted">
              {#if authConfigurations}
                Each <span class="mono">oauth2</span> scheme becomes an Auth configuration in every environment, and its requests get their own token with <span class="mono">{'{{$auth.token("scheme")}}'}</span>. Rider reads that; VS Code does not.
              {:else}
                Requests of an <span class="mono">oauth2</span> scheme use <span class="mono">{"Bearer {{accessToken}}"}</span>, a token you supply.
              {/if}
            </small>
          </div>
          <label class="field">
            <span>Output directory</span>
            <input {...textFieldAttrs} class="input mono" bind:value={outputDir} placeholder="Choose a folder" use:tooltip={outputDir} />
            <button class="btn small browse" onclick={browseOutput}>Browse…</button>
          </label>
          <div class="estimate">
            <Icon name="file" size={14} />
            <span><strong>{selected.size}</strong> operation{selected.size === 1 ? "" : "s"} → <strong>{fileCount}</strong> file{fileCount === 1 ? "" : "s"}</span>
          </div>
          <p class="note muted">Required parameters are enabled; optional query parameters and headers are added disabled so you can switch them on when needed. Credentials become variables stored in <span class="mono">http-client.private.env.json</span>.</p>
        </div>
      </div>
    </div>
  {/if}

  {#snippet footer()}
    {#if step === "select"}
      <button class="btn ghost" onclick={() => (step = "source")} disabled={generating}>Back</button>
    {/if}
    <div class="spacer"></div>
    <button class="btn" onclick={close}>Cancel</button>
    {#if step === "source"}
      <button class="btn primary" onclick={load} disabled={loading || !(kind === "file" ? filePath : url).trim()}>
        {#if loading}<span class="spinner"></span>Loading…{:else}Load specification{/if}
      </button>
    {:else}
      <button class="btn primary" onclick={generate} disabled={generating || !selected.size || !outputDir.trim() || !baseUrlReady}>
        {#if generating}<span class="spinner"></span>Generating…{:else}Generate {selected.size} request{selected.size === 1 ? "" : "s"}{/if}
      </button>
    {/if}
  {/snippet}
</Modal>

<style>
  .source {
    padding: 22px 26px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    max-width: 640px;
  }
  .intro {
    margin: 0;
    line-height: 1.55;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .field > span {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-2);
  }
  .grow {
    flex: 1;
  }
  .select {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .spec-head {
    padding: 12px 18px;
    border-bottom: 1px solid var(--border);
  }
  .spec-title {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
  }
  .servers {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    margin-top: 6px;
    font-size: 12px;
  }
  .desc {
    font-family: var(--font);
  }
  .warn-toggle {
    display: flex;
    align-items: center;
    gap: 8px;
    border: none;
    background: none;
    color: inherit;
    padding: 0;
    cursor: pointer;
    font-size: 12px;
  }
  .warn-list {
    margin: 6px 0 2px;
    padding-left: 16px;
    max-height: 90px;
    overflow: auto;
    color: var(--text-2);
  }
  .body {
    flex: 1;
    display: flex;
    min-height: 0;
  }
  .ops {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--border);
  }
  .ops-toolbar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
  }
  .filter {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
  }
  .filter .input {
    height: 26px;
    width: 220px;
  }
  .small-text {
    font-size: 12px;
  }
  .op-list {
    flex: 1;
    overflow: auto;
    padding: 4px 0 10px;
  }
  .group-head {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 12px 4px 6px;
    position: sticky;
    top: 0;
    background: var(--panel);
    z-index: 1;
  }
  .group-name {
    font-weight: 600;
    flex: 1;
    cursor: pointer;
  }
  .op-list :global(.op) {
    display: flex;
    width: 100%;
    gap: 10px;
    padding: 4px 12px 4px 38px;
  }
  .op-list :global(.op:hover) {
    background: var(--hover);
  }
  .path {
    flex: none;
    max-width: 50%;
    font-size: 12px;
  }
  .summary {
    flex: 1;
    min-width: 0;
    font-size: 12px;
  }
  :global(.op.deprecated) .path,
  :global(.op.deprecated) .summary {
    text-decoration: line-through;
    text-decoration-color: var(--faint);
  }
  .dep {
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    padding: 1px 5px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--warning) 18%, transparent);
    color: var(--warning);
    flex: none;
  }
  .options {
    width: 290px;
    flex: none;
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    overflow: auto;
    background: var(--panel-2);
  }
  h3 {
    margin: 0;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  .var-name {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
  }
  .var-name .input {
    flex: 1;
  }
  .browse {
    align-self: flex-start;
  }
  small {
    font-size: 11.5px;
    line-height: 1.4;
  }
  .estimate {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 9px 11px;
    border-radius: var(--radius);
    background: var(--accent-soft);
    color: var(--text-2);
  }
  .note {
    margin: 0;
    font-size: 11.5px;
    line-height: 1.5;
  }
  .spinner {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2px solid color-mix(in srgb, var(--on-accent) 40%, transparent);
    border-top-color: var(--on-accent);
    animation: spin 0.7s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>

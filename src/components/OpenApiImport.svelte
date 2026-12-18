<script lang="ts">
  // OpenAPI → .http generation wizard: pick a spec, select operations, generate.
  // An Output directory that already holds an OpenAPI import puts it in update mode
  // (ADR-0019): Update import, through a review step, with Replace as the other choice.
  import { open } from "@tauri-apps/plugin-dialog";
  import { untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { api, errorMessage } from "../lib/api";
  import { joinPath, slugify } from "../lib/http";
  import { app } from "../lib/store.svelte";
  import type { BaseUrlMode, GenerateOptions, GenerateReport, Grouping, ImportStatus, OperationInfo, SpecSummary, UpdateChoices, UpdateReport } from "../lib/types";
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

  let step = $state<"source" | "select" | "review">("source");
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

  // The OpenAPI import the Output directory holds, if any: what puts the wizard in update mode.
  let existing = $state<ImportStatus | null>(null);
  const updating = $derived(existing !== null);
  // A grouping other than the import's: the merge never moves requests between files, so only Replace applies it (story 82).
  const regrouped = $derived(!!existing?.recorded && !!existing.options && grouping !== existing.options.grouping);
  const isNew = $derived(new Set(existing?.new ?? []));
  // The update's plan, shown in the review step before anything is written.
  let review = $state<UpdateReport | null>(null);
  let reviewFiles = $state<string[]>([]);
  // The choices made in the review step (#402). Each defaults to keeping what is the user's.
  let takeSpec = $state(new Set<string>());
  let removeAnyway = $state(new Set<string>());
  let serverUrls = $state(new Set<string>());
  const removed = $derived(review?.removals.filter((r) => !r.edited) ?? []);
  const editedRemovals = $derived(review?.removals.filter((r) => r.edited) ?? []);
  const removedCount = $derived(removed.length + editedRemovals.filter((r) => removeAnyway.has(r.name)).length);
  const keptCount = $derived((review?.kept.length ?? 0) + editedRemovals.filter((r) => !removeAnyway.has(r.name)).length);
  const nothingToDo = $derived(
    !!review && !review.updated.length && !review.added.length && !review.removals.length && !review.environments.length && !review.serverUrls.length,
  );
  const choices = (): UpdateChoices => ({ takeSpec: [...takeSpec], removeAnyway: [...removeAnyway], serverUrls: [...serverUrls] });
  const toggled = (set: Set<string>, key: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  };
  const conflictOptions = [
    { value: "mine", label: "Keep mine" },
    { value: "spec", label: "Take spec's" },
  ] as const;

  // Reads the Output directory's import whenever the directory (or the loaded spec)
  // changes, and starts from it: last time's operations and options, plus what is new.
  // Leaving an import's folder for one without picks every operation again, as a new import does.
  let detection = 0;
  // The Output directory whose import has been read, once it has.
  let detected = $state<string | null>(null);
  $effect(() => {
    const dir = outputDir.trim();
    const spec = summary;
    const src = source;
    detected = null;
    if (!spec || !dir) {
      existing = null;
      return;
    }
    const run = ++detection;
    const timer = setTimeout(async () => {
      const found = await api.openapiImportStatus(src, dir).catch(() => null);
      if (run !== detection) return;
      const was = existing;
      existing = found;
      if (found) {
        selected.clear();
        for (const id of [...found.picked, ...found.new]) selected.add(id);
        if (found.options) {
          grouping = found.options.grouping;
          baseUrlVariable = found.options.baseUrlVariable;
          baseUrlMode = found.options.baseUrlMode ?? "variable";
          if (baseUrlMode === "fixed") fixedBaseUrl = found.options.fixedBaseUrl;
          paramDescriptions = found.options.paramDescriptions;
          authConfigurations = found.options.authConfigurations;
        }
      } else if (was) {
        selected.clear();
        for (const op of spec.operations) selected.add(op.id);
      }
      detected = dir;
    }, 150);
    return () => clearTimeout(timer);
  });

  // What generating would write, from a dry run (nothing is written): the files new to the
  // Output directory and those that replace existing ones. Asked again when the files can
  // change (the folder, once its import is read, the operations picked, the grouping).
  let written = $state<{ created: number; replaced: number } | null>(null);
  let preview = 0;
  $effect(() => {
    const dir = outputDir.trim();
    const picked = [...selected];
    void grouping;
    const run = ++preview;
    if (!summary || detected !== dir || !picked.length) {
      written = null;
      return;
    }
    const request = { source, options: untrack(options), outputDir: dir, overwrite: false, dryRun: true };
    const timer = setTimeout(async () => {
      const report = await api.openapiGenerate(request).catch(() => null);
      if (run !== preview) return;
      written = report && { created: report.files.length - report.conflicts.length, replaced: report.conflicts.length };
    }, 150);
    return () => clearTimeout(timer);
  });

  const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  function writtenSummary({ created, replaced }: { created: number; replaced: number }) {
    const parts = [];
    if (created) parts.push(`${plural(created, "new file")}`);
    if (replaced) parts.push(replaced === 1 ? "1 file replacing an existing one" : `${replaced} files replacing existing ones`);
    return parts.join(", ") || "no files";
  }

  // Opened by Update import… in the Explorer: the import's folder, and its spec loaded from
  // the recorded source. A source that can't be loaded leaves the source step showing it and the error.
  const updateFolder = app.openapiUpdateFolder;
  app.openapiUpdateFolder = null;
  if (updateFolder) startFromImport(updateFolder);

  async function startFromImport(dir: string) {
    outputDir = dir;
    let recorded: string | null;
    try {
      recorded = await api.openapiImportSource(dir);
    } catch (e) {
      loadError = errorMessage(e);
      return;
    }
    if (!recorded) return;
    kind = /^https?:\/\//.test(recorded) ? "url" : "file";
    if (kind === "url") url = recorded;
    else filePath = recorded;
    await load();
  }

  /** Whether the update may go ahead: not while the import's files have unsaved edits. */
  async function refused(): Promise<boolean> {
    const refusal = await app.updateImportRefusal(outputDir.trim());
    if (refusal) app.toast("error", refusal);
    return !!refusal;
  }

  const groupOf = (op: OperationInfo) => op.tags[0] ?? "default";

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

  function options(): GenerateOptions {
    return {
      operationIds: allSelected ? [] : (summary?.operations ?? []).filter((o) => selected.has(o.id)).map((o) => o.id),
      grouping,
      baseUrlVariable: baseVar,
      baseUrlMode,
      fixedBaseUrl: baseUrlMode === "fixed" ? fixedBaseUrl.trim() : "",
      singleFileName: null,
      paramDescriptions,
      authConfigurations,
    };
  }

  /** After a write: the Explorer, the open tabs of the files written and the environments show what is on disk now. */
  async function showWritten(report: GenerateReport, dir: string) {
    await app.refreshTree();
    // Open documents among them (unsaved edits included, as confirmed) now show the new contents.
    await app.reloadOpen(report.files);
    await app.loadEnvironments();
    app.expanded[dir] = true;
    if (report.gitignoreUpdated) app.gitignoreUpdated("");
    if (report.warnings.length) {
      // The core lists a redirect URL to register first, so it is among the three shown.
      app.toast("info", `${report.warnings.length} warning${report.warnings.length === 1 ? "" : "s"}: ${report.warnings.slice(0, 3).join("; ")}${report.warnings.length > 3 ? "…" : ""}`);
    }
  }

  /** Generate, or Replace in update mode: the generated files, over those that exist once that is confirmed. */
  async function generate() {
    if (!summary || !selected.size || !outputDir.trim() || !baseUrlReady) return;
    generating = true;
    const dir = outputDir.trim();
    try {
      const preview = await api.openapiGenerate({ source, options: options(), outputDir: dir, overwrite: false, dryRun: true });
      const overwrite = preview.conflicts.length > 0;
      if (overwrite && !(await app.confirmOverwrite(preview.conflicts))) return;
      const report = await api.openapiGenerate({ source, options: options(), outputDir: dir, overwrite, dryRun: false });
      if (!report.written) {
        app.toast("error", "Nothing was written — the target files already exist.");
        return;
      }
      await showWritten(report, dir);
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
      app.modal = null;
    } catch (e) {
      app.toast("error", `Generation failed: ${errorMessage(e)}`);
    } finally {
      generating = false;
    }
  }

  /** Update import, first half: asks what the update will do and shows it. Nothing is written. */
  async function planUpdate() {
    if (!summary || !selected.size || !outputDir.trim() || !baseUrlReady) return;
    if (await refused()) return;
    generating = true;
    try {
      const plan = await api.openapiGenerate({ source, options: options(), outputDir: outputDir.trim(), mode: "update", overwrite: false, dryRun: true });
      review = plan.update ?? null;
      reviewFiles = plan.files;
      takeSpec = new Set();
      removeAnyway = new Set();
      serverUrls = new Set();
      if (review) step = "review";
    } catch (e) {
      app.toast("error", `Update failed: ${errorMessage(e)}`);
    } finally {
      generating = false;
    }
  }

  /** Update import, confirmed in the review step: writes it. */
  async function update() {
    if (!review) return;
    if (await refused()) return;
    generating = true;
    const dir = outputDir.trim();
    try {
      const report = await api.openapiGenerate({ source, options: options(), outputDir: dir, mode: "update", choices: choices(), overwrite: false, dryRun: false });
      await showWritten(report, dir);
      const done = report.update ?? review;
      const removedAnyway = (r: { name: string; edited: boolean }) => r.edited && removeAnyway.has(r.name);
      const kept = done.kept.length + done.removals.filter((r) => r.edited && !removedAnyway(r)).length;
      const counts = [
        [done.updated.length, "updated"],
        [done.added.length, "added"],
        [done.removals.filter((r) => !r.edited || removedAnyway(r)).length, "removed"],
        [kept, "kept as yours"],
      ].filter(([n]) => n);
      app.toast("success", counts.length ? `Import updated: ${counts.map(([n, what]) => `${n} ${what}`).join(", ")}.` : "The import is up to date.");
      app.modal = null;
    } catch (e) {
      app.toast("error", `Update failed: ${errorMessage(e)}`);
    } finally {
      generating = false;
    }
  }

  const basename = (path: string) => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

  function close() {
    if (app.dialog) return;
    app.modal = null;
  }
</script>

<Modal title="Import OpenAPI specification" width="900px" height="720px" onclose={close}>
  {#if step === "source"}
    <div class="source">
      <p class="intro muted">
        Generate standard <span class="mono">.http</span> files from an OpenAPI 3.0 or 3.1 specification (JSON or YAML). Requests stay plain, portable text you can edit anywhere.
      </p>
      <p class="intro muted">
        Required parameters are enabled; optional query parameters and headers are added disabled so you can switch them on when needed. Credentials become variables stored in <span class="mono">http-client.private.env.json</span>.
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
  {:else if step === "review" && review}
    <section class="review" aria-label="Review update">
      <p class="intro muted">
        Updating the OpenAPI import in <span class="mono">{outputDir.trim()}</span>. What the specification changed is merged into your requests, and what you changed is kept. Nothing is written until you choose Update import.
      </p>
      <div class="counts">
        <div class="count"><strong>{review.updated.length}</strong><span>Updated</span></div>
        <div class="count"><strong>{review.added.length}</strong><span>Added</span></div>
        <div class="count"><strong>{removedCount}</strong><span>Removed</span></div>
        <div class="count"><strong>{keptCount}</strong><span>Kept as yours</span></div>
        <div class="count"><strong>{review.conflicts.length}</strong><span>Conflicts</span></div>
      </div>
      {#if nothingToDo}
        <p class="muted">The import is up to date with the specification: there is nothing to update, add or remove.</p>
      {/if}
      {#if review.updated.length}
        <div class="change">
          <h3>Updated</h3>
          <p class="muted">Changes in the specification are merged in. Your own changes stay.</p>
          <ul class="selectable">
            {#each review.updated as name (name)}<li><span class="mono">{name}</span></li>{/each}
          </ul>
        </div>
      {/if}
      {#if review.conflicts.length}
        <div class="change">
          <h3>Conflicts</h3>
          <p class="muted">You and the specification both changed these. Choose which to keep for each.</p>
          {#each review.conflicts as c (c.id)}
            {@const who = c.request ?? c.file}
            <div class="conflict" role="group" aria-label="{who}: {c.part}">
              <div class="conflict-head">
                <span><span class="mono">{who}</span> <span class="muted">{c.part}</span></span>
                <SegmentedControl
                  label="Keep for {who}: {c.part}"
                  options={conflictOptions}
                  value={takeSpec.has(c.id) ? "spec" : "mine"}
                  onchange={(v) => (takeSpec = toggled(takeSpec, c.id, v === "spec"))}
                />
              </div>
              <div class="sides">
                <div class="side" class:chosen={!takeSpec.has(c.id)}>
                  <span class="side-label">Mine</span>
                  {#if c.mine}<pre class="mono selectable">{c.mine}</pre>{:else}<span class="muted">(none)</span>{/if}
                </div>
                <div class="side" class:chosen={takeSpec.has(c.id)}>
                  <span class="side-label">Specification's</span>
                  {#if c.spec}<pre class="mono selectable">{c.spec}</pre>{:else}<span class="muted">(none)</span>{/if}
                </div>
              </div>
            </div>
          {/each}
        </div>
      {/if}
      {#if review.added.length}
        <div class="change">
          <h3>Added</h3>
          <ul class="selectable">
            {#each review.added as r (r.name)}<li><span class="mono">{r.name}</span> <span class="muted">in {r.file}</span></li>{/each}
          </ul>
        </div>
      {/if}
      {#if removed.length}
        <div class="change">
          <h3>Removed</h3>
          <p class="muted">No longer in the specification or no longer picked, and unchanged since they were generated.</p>
          <ul class="selectable" aria-label="Removed">
            {#each removed as r (r.name)}<li><span class="mono">{r.name}</span> <span class="muted">from {r.file}</span></li>{/each}
          </ul>
        </div>
      {/if}
      {#if editedRemovals.length}
        <div class="change">
          <h3>Changed by you, gone from the specification</h3>
          <p class="muted">No longer in the specification or no longer picked, but you changed them since they were generated. They are kept unless you remove them.</p>
          <ul class="choices" aria-label="Changed by you, gone from the specification">
            {#each editedRemovals as r (r.name)}
              <li>
                <span><span class="mono selectable">{r.name}</span> <span class="muted">in {r.file}</span></span>
                <Checkbox checked={removeAnyway.has(r.name)} onchange={(on) => (removeAnyway = toggled(removeAnyway, r.name, on))}>Remove anyway</Checkbox>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
      {#if review.kept.length}
        <div class="change">
          <h3>Kept as yours</h3>
          <ul class="selectable">
            {#each review.kept as name (name)}<li><span class="mono">{name}</span> <span class="muted">differs from what the specification generates now</span></li>{/each}
          </ul>
        </div>
      {/if}
      {#if review.serverUrls.length}
        <div class="change">
          <h3>Changed server URLs</h3>
          <p class="muted">The specification changed these servers' URLs. Your environments keep theirs unless you tick them.</p>
          <ul class="choices" aria-label="Changed server URLs">
            {#each review.serverUrls as u (u.environment)}
              <li>
                <Checkbox checked={serverUrls.has(u.environment)} onchange={(on) => (serverUrls = toggled(serverUrls, u.environment, on))}>
                  Update <span class="mono">{u.variable}</span> in <strong>{u.environment}</strong>
                </Checkbox>
                <span class="url-change selectable"><span class="mono">{u.mine}</span> <span class="muted">→</span> <span class="mono">{u.spec}</span></span>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
      {#if review.environments.length}
        <div class="change">
          <h3>Environments</h3>
          <p class="muted">Added only. Values you already have are never changed.</p>
          <ul class="selectable">
            {#each review.environments as e (e.name)}
              {@const names = [...e.variables, ...e.secrets, ...e.authConfigurations.map((c) => `Auth configuration ${c}`)]}
              <li><span class="mono">{e.name}</span><span class="muted">{e.created ? " (new): " : ": "}</span><span class="mono">{names.join(", ")}</span></li>
            {/each}
          </ul>
        </div>
      {/if}
      {#if reviewFiles.length}
        <p class="muted small-text">Files to write: <span class="mono">{reviewFiles.map(basename).join(", ")}</span></p>
      {/if}
    </section>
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
      {#if existing?.title && existing.title !== summary.title}
        <Banner severity="warning">
          This folder holds an OpenAPI import of “{existing.title}”, and the loaded specification is “{summary.title}”. Choose another folder to keep them apart.
        </Banner>
      {/if}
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
                      {#if isNew.has(op.id)}<span class="new">New</span>{/if}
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

        <section class="options" aria-labelledby="openapi-output-heading">
          <div class="fields">
            <h3 id="openapi-output-heading">Output</h3>
            <div class="field">
              <span id="openapi-output-dir">Output directory</span>
              <div class="row">
                <input {...textFieldAttrs} class="input mono grow" aria-labelledby="openapi-output-dir" bind:value={outputDir} placeholder="Choose a folder" use:tooltip={outputDir} />
                <button class="btn small" onclick={browseOutput}>Browse…</button>
              </div>
            </div>
            <div class="field">
              <span>Organize files by</span>
              <SegmentedControl label="Organize files by" options={groupings} value={grouping} onchange={(v) => (grouping = v)} />
              {#if regrouped}
                <small class="muted">Update import keeps the import's grouping; Replace applies this one.</small>
              {:else if existing?.recorded}
                <small class="muted">Fixed for an import. Replace is how to change it.</small>
              {/if}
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
                <small class="muted">One environment per server.</small>
              {/if}
              <label class="var-name">
                <span class="muted">Variable</span>
                <input {...textFieldAttrs} class="input mono" aria-label="Base URL variable" bind:value={baseUrlVariable} placeholder="baseUrl" />
              </label>
            </div>
            <div class="field">
              <span>Parameter descriptions</span>
              <Toggle checked={paramDescriptions} onchange={(v) => (paramDescriptions = v)} label={paramDescriptions ? "Included" : "Not included"} title="Write each parameter's description, allowed values and default as # @param / # @header comments, next to its param or header. Request descriptions are always included." />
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
          </div>
          <div class="estimate" role="status">
            <Icon name="file" size={14} />
            {#if updating}
              <span>This folder holds an OpenAPI import{#if written}{`: ${plural(written.replaced, "existing file")}${written.created ? `, ${written.created} new` : ""}`}{/if}. <strong>Update import</strong> keeps your changes; <strong>Replace</strong> writes over them.</span>
            {:else if written}
              <span>{plural(selected.size, "request")} → {writtenSummary(written)}</span>
            {:else}
              <span>{plural(selected.size, "request")}</span>
            {/if}
          </div>
        </section>
      </div>
    </div>
  {/if}

  {#snippet footer()}
    {#if step === "select"}
      <button class="btn ghost" onclick={() => (step = "source")} disabled={generating}>Back</button>
    {:else if step === "review"}
      <button class="btn ghost" onclick={() => (step = "select")} disabled={generating}>Back</button>
    {/if}
    <div class="spacer"></div>
    <button class="btn" onclick={close}>Cancel</button>
    {#if step === "source"}
      <button class="btn primary" onclick={load} disabled={loading || !(kind === "file" ? filePath : url).trim()}>
        {#if loading}<span class="spinner"></span>Loading…{:else}Load specification{/if}
      </button>
    {:else if step === "review"}
      <button class="btn primary" onclick={update} disabled={generating}>
        {#if generating}<span class="spinner"></span>Updating…{:else}Update import{/if}
      </button>
    {:else if updating}
      <button class="btn" onclick={generate} disabled={generating || !selected.size || !outputDir.trim() || !baseUrlReady} use:tooltip={"Write the generated files over what is there"}>Replace</button>
      <button class="btn primary" onclick={planUpdate} disabled={generating || regrouped || !selected.size || !outputDir.trim() || !baseUrlReady}>
        {#if generating}<span class="spinner"></span>Reading…{:else}Update import{/if}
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
  .new {
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    padding: 1px 5px;
    border-radius: 3px;
    background: var(--accent-soft);
    color: var(--accent);
    flex: none;
  }
  .review {
    padding: 22px 26px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    overflow: auto;
    height: 100%;
  }
  .review p {
    margin: 0;
    line-height: 1.5;
  }
  .counts {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 10px;
  }
  .count {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel-2);
  }
  .count strong {
    font-size: 20px;
  }
  .count span {
    font-size: 12px;
    color: var(--text-2);
  }
  .change {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .change ul {
    margin: 0;
    padding-left: 18px;
    line-height: 1.6;
  }
  .change ul.choices {
    list-style: none;
    padding-left: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .choices li {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .url-change {
    font-size: 12px;
  }
  .conflict {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .conflict-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .sides {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .side {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel-2);
    opacity: 0.6;
  }
  .side.chosen {
    opacity: 1;
    border-color: var(--accent);
  }
  .side-label {
    font-size: 11px;
    color: var(--text-2);
  }
  .side pre {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 12px;
  }
  .options {
    width: 320px;
    flex: none;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--panel-2);
  }
  /* The options scroll if they must (a Fixed URL, a narrow window); the summary of what
     will be written stays in view, above the button. */
  .fields {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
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
  small {
    font-size: 11.5px;
    line-height: 1.4;
  }
  .estimate {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin: 0 16px 14px;
    padding: 9px 11px;
    line-height: 1.4;
    border-radius: var(--radius);
    background: var(--accent-soft);
    color: var(--text-2);
  }
  .estimate > :global(svg) {
    flex: none;
    margin-top: 2px;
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

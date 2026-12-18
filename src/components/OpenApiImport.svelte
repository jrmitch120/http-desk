<script lang="ts">
  // OpenAPI → .http generation wizard: pick a spec, select operations, generate.
  // An Output folder that already holds an OpenAPI import puts it in update mode
  // (ADR-0019): Update import, through a review step, with Replace as the other choice.
  import { open } from "@tauri-apps/plugin-dialog";
  import { tick, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { api, errorMessage } from "../lib/api";
  import { basename, counted, joinAnd, joinPath, slugify, workspaceLabel } from "../lib/http";
  import { app } from "../lib/store.svelte";
  import type { BaseUrlMode, GenerateOptions, GenerateReport, Grouping, ImportStatus, OperationInfo, SpecSummary, UpdateChoices, UpdateReport } from "../lib/types";
  import Badge from "./Badge.svelte";
  import Banner from "./Banner.svelte";
  import Checkbox from "./Checkbox.svelte";
  import Icon from "./Icon.svelte";
  import InfoTip from "./InfoTip.svelte";
  import { friendlyLoadError, outputFolder, shownFolder } from "../lib/openapiImport";
  import Summary, { type SummaryRow } from "./Summary.svelte";
  import { verb } from "./MultiEditPlan.svelte";
  import { revealTooltip, tooltip } from "../lib/popup/tooltip.svelte";
  import Modal from "./Modal.svelte";
  import SegmentedControl, { type SegmentedOption } from "./SegmentedControl.svelte";
  import SizedLabel from "./SizedLabel.svelte";
  import Toggle from "./Toggle.svelte";
  import { textFieldAttrs } from "../lib/textField";
  import { rovingList } from "../lib/rovingList";
  import { environmentAfterImport, generatedMessage } from "../lib/openapiGenerated";

  const sources: SegmentedOption<"file" | "url">[] = [
    { value: "url", label: "URL", icon: "globe" },
    { value: "file", label: "File", icon: "file" },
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
  let kind = $state<"file" | "url">("url");
  let filePath = $state("");
  let url = $state("");
  let loading = $state(false);
  let loadError = $state<string | null>(null);
  // Focus starts at the field that needs an answer (docs/controls.md "Modal and Dialog"):
  // the source field on open, and again when a click switches the source. Arrowing
  // through the source switch leaves focus on it.
  let focusSource = true;
  const sourceField = (node: HTMLInputElement) => {
    if (focusSource) node.focus();
    focusSource = false;
  };
  /** Focuses `node` once it is shown (the filter as the operations show). */
  const focusOnShow = (node: HTMLElement) => node.focus();
  /** The review step starts on the first conflict's choice, else on its Update import. */
  const focusReview = (node: HTMLElement) => {
    const choice = node.querySelector<HTMLElement>('.conflict [role="radio"][tabindex="0"]');
    (choice ?? node.closest('[role="dialog"]')?.querySelector<HTMLElement>("footer .btn.primary"))?.focus();
  };

  let source = $state("");
  let summary = $state<SpecSummary | null>(null);
  const selected = new SvelteSet<string>();
  let collapsed = $state<Record<string, boolean>>({});
  let filter = $state("");
  let showWarnings = $state(false);

  let grouping = $state<Grouping>("tag");
  let baseUrlVariable = $state("baseUrl");
  let baseUrlMode = $state<BaseUrlMode>("variable");
  // Fixed URL: the spec's first server to start with, as typed after that.
  let fixedBaseUrl = $state("");
  let paramDescriptions = $state(true);
  // Opt-in (#276): the reference it writes is read by Rider, not by VS Code (ADR-0007).
  let authConfigurations = $state(false);
  // The Output folder as typed, relative to the workspace or absolute; `outputDir` is the folder it names.
  let outputText = $state("");
  const folder = $derived(outputFolder(app.root, outputText));
  const outputDir = $derived(folder.path);
  // What is running, so the button that was pressed is the one that spins.
  let busy = $state<"generate" | "replace" | "plan" | "update" | null>(null);
  const generating = $derived(busy !== null);
  // The import's Request files open with unsaved edits: Update import waits until they are saved (#5.4).
  let unsaved = $state<string[]>([]);
  // The import's recorded source, when the wizard was opened from it (Update import… in the Explorer).
  let recordedSource = $state<string | null>(null);
  // Loading the recorded source failed: the source step says so as the import's (#5.3).
  let recordedUnreadable = $state(false);
  let sourceInput = $state<HTMLInputElement | null>(null);
  let outputInput = $state<HTMLInputElement | null>(null);

  // The OpenAPI import the Output folder holds, if any: what puts the wizard in update mode.
  let existing = $state<ImportStatus | null>(null);
  const updating = $derived(existing !== null);
  // A grouping other than the import's: the merge never moves requests between files, so only Replace applies it (story 82).
  const regrouped = $derived(!!existing?.recorded && !!existing.options && grouping !== existing.options.grouping);
  // The folder's import is of another specification: Update import doesn't merge one API into another, so only Replace
  // applies, and the wizard says it as an import, not an update (N7). Said under the Output folder.
  const otherTitle = $derived(existing?.title && summary && existing.title !== summary.title ? existing.title : null);
  // The folder holds an import of this specification: Update import applies (unless regrouped).
  const sameImport = $derived(updating && !otherTitle);
  const isNew = $derived(new Set(sameImport ? (existing?.new ?? []) : []));
  // The update's plan, shown in the review step before anything is written.
  let review = $state<UpdateReport | null>(null);
  let reviewFiles = $state<string[]>([]);
  let reviewDir = $state("");
  // The choices made in the review step (#402). Each defaults to keeping what is the user's.
  let takeSpec = $state(new Set<string>());
  let removeAnyway = $state(new Set<string>());
  let serverUrls = $state(new Set<string>());
  const removed = $derived(review?.removals.filter((r) => !r.edited) ?? []);
  const editedRemovals = $derived(review?.removals.filter((r) => r.edited) ?? []);
  const removedCount = $derived(removed.length + editedRemovals.filter((r) => removeAnyway.has(r.name)).length);
  const keptCount = $derived((review?.kept.length ?? 0) + editedRemovals.filter((r) => !removeAnyway.has(r.name)).length);
  /** A request of the review, by its title as the Explorer shows it (#5.5). */
  const titled = (name: string) => review?.titles?.[name] ?? name;
  /** The titles of `requests`, by the file of the import's they are in: what a row's count opens. */
  const byFile = (requests: readonly { name: string; file: string }[]) => {
    const files = new Map<string, string[]>();
    for (const r of requests) files.set(r.file, [...(files.get(r.file) ?? []), titled(r.name)]);
    return [...files].map(([file, names]) => ({ path: joinPath(reviewDir, file), names }));
  };
  /** What the update will do, as the review step's Summary shows it (docs/controls.md): a row per group that isn't empty. */
  const reviewRows = $derived.by((): SummaryRow[] => {
    if (!review) return [];
    const rows: SummaryRow[] = [];
    const group = (key: string, n: number, one: string, many: string, more: Partial<SummaryRow> = {}) => {
      if (n) rows.push({ key, count: counted(n, "request"), text: verb(n, one, many), ...more });
    };
    const updated = review.updated;
    group("updated", updated.length, "is updated, keeping your changes.", "are updated, keeping your changes.", { items: [{ path: reviewDir, names: updated.map(titled) }] });
    group("added", review.added.length, "is added (new in the specification).", "are added (new in the specification).", { items: byFile(review.added) });
    group("removed", removed.length, "is removed (gone from the specification, or unpicked).", "are removed (gone from the specification, or unpicked).", { items: byFile(removed) });
    for (const r of editedRemovals) {
      const on = removeAnyway.has(r.name);
      rows.push({
        key: `edited:${r.name}`,
        count: titled(r.name),
        text: on ? "is gone or unpicked, and is removed although you changed it." : "is gone or unpicked, but you changed it, so it's kept.",
        tone: on ? undefined : "muted",
        detail: `@name ${r.name} in ${r.file}: gone from the specification, or no longer picked`,
        option: { label: "Remove anyway", checked: on, onchange: (v) => (removeAnyway = toggled(removeAnyway, r.name, v)) },
      });
    }
    group("kept", review.kept.length, "is kept as yours.", "are kept as yours.", { tone: "muted", items: [{ path: reviewDir, names: review.kept.map(titled) }] });
    const n = review.conflicts.length;
    if (n) rows.push({ key: "conflicts", count: counted(n, "conflict"), text: verb(n, "keeps yours unless you choose below.", "keep yours unless you choose below."), tone: "warning" });
    const urls = review.serverUrls.length;
    if (urls) rows.push({ key: "servers", count: counted(urls, "server URL"), text: verb(urls, "changed in the specification: yours is kept unless you choose below.", "changed in the specification: yours are kept unless you choose below.") });
    for (const e of review.environments) {
      const names = [...e.variables, ...e.secrets, ...e.authConfigurations.map((c) => `Auth configuration ${c}`)];
      const text = `${e.created ? "environment is added, with" : "environment gets"} ${joinAnd(names)}.`;
      rows.push({ key: `env:${e.name}`, count: e.name, text, detail: `${e.name} ${text}` });
    }
    return rows;
  });
  /** The total, where several groups of requests change. */
  const reviewHeading = $derived.by(() => {
    if (!review) return null;
    if (nothingToDo) return "The import is up to date with the specification: there is nothing to update, add or remove.";
    const changing = [review.updated.length, review.added.length, removedCount].filter((n) => n);
    if (changing.length < 2) return null;
    const into = reviewFiles.length === 1 ? basename(reviewFiles[0]) : counted(reviewFiles.length, "file");
    return `${counted(changing.reduce((a, b) => a + b, 0), "request")} in ${into} will change.`;
  });
  const newFiles = $derived(new Set(review?.newFiles ?? []));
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
  const sideOptions = [
    { value: "mine", label: "Mine" },
    { value: "spec", label: "Specification" },
  ] as const;
  /** A conflict's part as written (``Header `Accept`: value``), in pieces: the odd ones are names, shown in monospace. */
  const pieces = (part: string) => part.split("`");
  const plain = (part: string) => part.replaceAll("`", "");
  const allTaken = $derived(!!review && review.conflicts.every((c) => takeSpec.has(c.id)));
  function takeAll() {
    takeSpec = allTaken ? new Set() : new Set(review?.conflicts.map((c) => c.id));
  }
  /** The lines of `text`, those that `other` doesn't have marked: what differs, where there are several lines to tell apart. */
  const differing = (text: string, other: string) => {
    const theirs = new Set(other.split("\n"));
    const lines = text.split("\n");
    const several = lines.length > 1 || theirs.size > 1;
    return lines.map((line) => ({ line, differs: several && !!other && !theirs.has(line) }));
  };
  // The recorded source as the record keeps it: relative to the workspace when inside it.
  const recordedLabel = $derived(!recordedSource || /^https?:\/\//.test(recordedSource) ? recordedSource : workspaceLabel(app.root, recordedSource));
  // The folder the wizard updates, as its title's target (#5.1).
  const folderLabel = $derived.by(() => {
    const dir = outputDir.trim();
    return app.root && dir.startsWith(app.root) ? workspaceLabel(app.root, dir) : dir;
  });

  // Reads the Output folder's import whenever the folder (or the loaded spec)
  // changes, and starts from it: last time's operations and options, plus what is new.
  // Leaving an import's folder for one without picks every operation again, as a new import does.
  let detection = 0;
  // The Output folder whose import has been read, once it has.
  let detected = $state<string | null>(null);
  $effect(() => {
    const dir = outputDir.trim();
    const spec = summary;
    const src = source;
    detected = null;
    if (!spec || !dir || !folder.inside) {
      existing = null;
      unsaved = [];
      return;
    }
    const run = ++detection;
    const timer = setTimeout(async () => {
      const found = await api.openapiImportStatus(src, dir).catch(() => null);
      if (run !== detection) return;
      const was = existing;
      const open = found ? await app.unsavedInImport(dir).catch(() => []) : [];
      if (run !== detection) return;
      existing = found;
      unsaved = open;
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

  // What the primary action would write, from a dry run (nothing is written) asked again when
  // the files can change (the folder, once its import is read, the operations picked, the
  // grouping, the base URL mode and Auth configurations, which decide the environments): for Generate, or Replace with another grouping, the files new to the Output
  // folder and those that replace existing ones; for Update import, the files it creates
  // and those it rewrites, from the update's own plan (story 88). Both also name the
  // environments the import creates, which the workspace doesn't have yet.
  let written = $state<Written | null>(null);
  let preview = 0;
  $effect(() => {
    const dir = outputDir.trim();
    const picked = [...selected];
    void grouping;
    void baseUrlMode;
    void authConfigurations;
    const mode = sameImport && !regrouped ? "update" : "generate";
    const run = ++preview;
    if (!summary || !folder.inside || !picked.length) {
      written = null;
      return;
    }
    // While it is asked again, the last outcome of the same action stays, so the line doesn't flicker.
    if (untrack(() => written?.mode) !== mode) written = null;
    if (detected !== dir) return;
    const request = { source, options: untrack(options), outputDir: dir, mode, overwrite: false, dryRun: true } as const;
    const timer = setTimeout(async () => {
      const report = await api.openapiGenerate(request).catch(() => null);
      if (run !== preview) return;
      written = report && filesWritten(report);
    }, 150);
    return () => clearTimeout(timer);
  });

  type Written = { created: number; replaced: number; environments: string[]; mode: "update" | "generate" };

  /** The files a report writes that are new, those that are there already (not counting the import record), and the environments it creates. */
  function filesWritten(report: GenerateReport): Written {
    const created = report.update ? report.update.newFiles.length : report.files.filter((f) => !report.conflicts.includes(f)).length;
    return { created, replaced: report.files.length - created, environments: report.newEnvironments, mode: report.update ? "update" : "generate" };
  }

  /** The files part of the footer's outcome: "2 files", "2 files (1 replaced)"; for Update import, "1 file updated, 1 new". */
  function filesOutcome({ created, replaced }: Written, update: boolean) {
    if (update) {
      const parts = [];
      if (replaced) parts.push(`${counted(replaced, "file")} updated`);
      if (created) parts.push(replaced ? `${created} new` : counted(created, "new file"));
      return parts.join(", ") || "no file changes";
    }
    const all = created + replaced;
    if (!all) return "no files";
    if (replaced === all) return `${counted(all, "file")} replaced`;
    return replaced ? `${counted(all, "file")} (${replaced} replaced)` : counted(all, "file");
  }

  // What the primary action writes, on one line in the footer (the Output panel keeps its
  // height for the options): "5 requests → 2 files · 3 environments", the environments'
  // names in a tooltip on a button (the keyboard reaches it, and it holds them as its
  // description, outside the status line); one environment is named. In an import's folder (Update import, Replace) they read "sandbox added", as its toast says them.
  const envNamesId = $props.id();
  const outcome = $derived.by(() => {
    const update = sameImport && !regrouped;
    const lead = !updating ? counted(selected.size, "request") : update ? "Update import" : "Replace";
    if (!written) return { lead, files: null, environments: null };
    const envs = written.environments;
    const environments =
      envs.length === 0
        ? null
        : envs.length === 1
          ? { text: updating ? `${envs[0]} added` : `${envs[0]} environment`, names: null }
          : { text: updating ? `${envs.length} environments added` : counted(envs.length, "environment"), names: `New environments: ${envs.join(", ")}` };
    return { lead, files: filesOutcome(written, update), environments };
  });

  // What the Output folder holds, or what is wrong with it, on the line reserved under it.
  const folderNote = $derived.by((): { text: string; warning?: boolean } | null => {
    if (outputText.trim() && !folder.inside) return { text: "Choose a folder inside this workspace", warning: true };
    if (otherTitle) return { text: `Holds “${otherTitle}” · choose another folder`, warning: true };
    if (regrouped) return { text: `Grouped by ${groupings.find((g) => g.value === existing?.options?.grouping)?.label ?? ""} · to regroup, use Replace` };
    if (updating) return { text: "Already imported · your changes are kept" };
    return null;
  });

  // Opened by Update import… in the Explorer: the import's folder, and its spec loaded from
  // the recorded source. A source that can't be loaded leaves the source step showing it and the error.
  const updateFolder = app.openapiUpdateFolder;
  app.openapiUpdateFolder = null;
  if (updateFolder) startFromImport(updateFolder);

  async function startFromImport(dir: string) {
    outputText = shownFolder(app.root, dir);
    let recorded: string | null;
    try {
      recorded = await api.openapiImportSource(dir);
    } catch (e) {
      loadError = errorMessage(e);
      return;
    }
    if (!recorded) return;
    recordedSource = recorded;
    kind = /^https?:\/\//.test(recorded) ? "url" : "file";
    if (kind === "url") url = recorded;
    else filePath = recorded;
    await load();
    if (recordedUnreadable) {
      // What to fix is the source: focused, its text selected to type over (#5.3).
      await tick();
      sourceInput?.focus();
      sourceInput?.select();
    }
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

  const baseUrlReady = $derived(baseUrlMode === "variable" || fixedBaseUrl.trim() !== "");
  const total = $derived(summary?.operations.length ?? 0);
  const allSelected = $derived(total > 0 && selected.size === total);
  // While a filter is set, Select all and Clear act on the operations it shows.
  const filtering = $derived(filter.trim() !== "");
  const shown = $derived(filtered.flatMap((g) => g.ops));
  const allShownSelected = $derived(shown.length > 0 && shown.every((o) => selected.has(o.id)));
  const someShownSelected = $derived(shown.some((o) => selected.has(o.id)));
  // In update mode, while the selection is the one the folder's import started it with.
  const asLastTime = $derived.by(() => {
    if (!existing || otherTitle) return null;
    const picks = new Set([...existing.picked, ...existing.new]);
    if (picks.size !== selected.size || ![...selected].every((id) => picks.has(id))) return null;
    return existing.new.length ? `As last time, plus ${existing.new.length} new` : "As last time";
  });

  async function browseSpec() {
    const picked = await open({ multiple: false, filters: [{ name: "OpenAPI", extensions: ["yaml", "yml", "json"] }] });
    if (typeof picked === "string") filePath = picked;
  }

  async function browseOutput() {
    const picked = await open({ directory: true, defaultPath: outputDir || app.root || undefined });
    if (typeof picked === "string") outputText = shownFolder(app.root, picked);
  }

  async function load() {
    const src = (kind === "file" ? filePath : url).trim();
    if (!src) return;
    loading = true;
    loadError = null;
    recordedUnreadable = false;
    try {
      const s = await api.openapiLoad(src);
      source = src;
      summary = s;
      selected.clear();
      for (const op of s.operations) selected.add(op.id);
      collapsed = {};
      filter = "";
      if (!outputText.trim() && app.root) outputText = slugify(s.title);
      fixedBaseUrl = s.servers[0]?.url ?? "http://localhost";
      step = "select";
    } catch (e) {
      loadError = errorMessage(e);
      recordedUnreadable = src === recordedSource;
    } finally {
      loading = false;
    }
  }

  function toggleGroup(ops: OperationInfo[]) {
    const all = ops.every((o) => selected.has(o.id));
    for (const o of ops) all ? selected.delete(o.id) : selected.add(o.id);
  }

  /** Space on a row of the operations: picks the operation, or the group. */
  const pickRow = (row: HTMLElement) => row.querySelector<HTMLElement>('[role="checkbox"]')?.click();
  /** Enter on a row: a group head folds, an operation is picked. */
  const activateRow = (row: HTMLElement) => (row.dataset.group !== undefined ? row.querySelector<HTMLElement>(".disclosure")?.click() : pickRow(row));

  function toggleOp(id: string) {
    selected.has(id) ? selected.delete(id) : selected.add(id);
  }

  function selectAll(on: boolean) {
    for (const op of filtering ? shown : (summary?.operations ?? [])) on ? selected.add(op.id) : selected.delete(op.id);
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
      app.toast("warning", `${report.warnings.length} warning${report.warnings.length === 1 ? "" : "s"}: ${report.warnings.slice(0, 3).join("; ")}${report.warnings.length > 3 ? "…" : ""}`);
    }
  }

  /** Replace's confirmation: what it writes over, in the words of the import rather than its files (#5.11). */
  async function confirmReplace(import_: ImportStatus, preview: GenerateReport): Promise<boolean> {
    const writes = new Set(preview.files.map((p) => basename(p).toLowerCase()));
    const lost = import_.changed.filter((c) => writes.has(c.file.toLowerCase())).length;
    const left = import_.files.filter((f) => !writes.has(f.toLowerCase()));
    let message = "The import's files are written again from the specification";
    if (!import_.recorded) message += ", and any changes you made to its requests are lost.";
    else if (lost) message += `, and your changes to ${counted(lost, "request")} are lost.`;
    else message += ".";
    if (left.length) message += ` ${joinAnd(left)} ${left.length === 1 ? "is left as it is" : "are left as they are"}.`;
    const open = preview.conflicts.filter((p) => app.isDocDirty(p)).map(basename);
    if (open.length) message += ` ${joinAnd(open)} ${open.length === 1 ? "is" : "are"} open with unsaved edits, which will be lost.`;
    const r = await app.choose(`Replace the import in ${folderLabel}?`, message, [
      { label: "Cancel", value: "cancel", role: "cancel", focus: true },
      { label: "Replace", value: "replace", role: "primary", danger: true },
    ]);
    return r.button === "replace";
  }

  /** Generate, or Replace in update mode: the generated files, over those that exist once that is confirmed. */
  async function generate() {
    if (!summary || !selected.size || !folder.inside || !baseUrlReady) return;
    const replacing = existing;
    busy = replacing ? "replace" : "generate";
    const dir = outputDir.trim();
    try {
      const preview = await api.openapiGenerate({ source, options: options(), outputDir: dir, overwrite: false, dryRun: true });
      const overwrite = preview.conflicts.length > 0;
      if (replacing ? !(await confirmReplace(replacing, preview)) : overwrite && !(await app.confirmOverwrite(preview.conflicts))) return;
      const report = await api.openapiGenerate({ source, options: options(), outputDir: dir, overwrite, dryRun: false });
      if (!report.written) {
        app.toast("error", "Nothing was written — the target files already exist.");
        return;
      }
      await showWritten(report, dir);
      // The first Send goes to the import's server once an environment the import wrote, with its base URL, is in use:
      // the toast offers it, and the workspace's own stays as it is, so other files' variables still resolve (N2, N4).
      const fixed = baseUrlMode === "fixed";
      const hasBaseUrl = (env: string) => fixed || !!app.envSetFor(report.files[0] ?? dir)?.environments.find((e) => e.name === env)?.variables.some((v) => v.name === baseVar);
      const offer = environmentAfterImport(app.envName, report.environments, hasBaseUrl);
      if (report.files[0]) {
        await app.openRequest(report.files[0], { index: 0 });
        revealOpened(report.files[0]);
      }
      focusOpened();
      const message = generatedMessage({ requests: selected.size, folder: basename(dir), newEnvironments: report.newEnvironments, fixed, replaced: !!replacing });
      app.toast("success", message, offer ? { label: `Use ${offer}`, run: () => void app.selectEnvironment(offer) } : undefined);
      app.modal = null;
    } catch (e) {
      app.toast("error", `Couldn't generate: ${errorMessage(e)}`);
    } finally {
      busy = null;
    }
  }

  /** Update import, first half: asks what the update will do and shows it. Nothing is written. */
  async function planUpdate() {
    if (!summary || !selected.size || !folder.inside || !baseUrlReady || !sameImport) return;
    if (await refused()) return;
    busy = "plan";
    try {
      const plan = await api.openapiGenerate({ source, options: options(), outputDir: outputDir.trim(), mode: "update", overwrite: false, dryRun: true });
      review = plan.update ?? null;
      reviewFiles = plan.files;
      reviewDir = outputDir.trim();
      takeSpec = new Set();
      removeAnyway = new Set();
      serverUrls = new Set();
      if (review) step = "review";
    } catch (e) {
      app.toast("error", `Couldn't update the import: ${errorMessage(e)}`);
    } finally {
      busy = null;
    }
  }

  /** Update import, confirmed in the review step: writes it. */
  async function update() {
    if (!review) return;
    if (await refused()) return;
    busy = "update";
    const dir = outputDir.trim();
    try {
      const chosen = choices();
      const report = await api.openapiGenerate({ source, options: options(), outputDir: dir, mode: "update", choices: chosen, overwrite: false, dryRun: false });
      await showWritten(report, dir);
      await openFirstAdded(report);
      // What changed, and what the user decided (#5.10).
      const said = [
        [review.updated.length, "updated"],
        [review.added.length, "added"],
        [removedCount, "removed"],
        [keptCount, "kept as yours"],
      ]
        .filter(([n]) => n)
        .map(([n, what]) => `${n} ${what}`);
      const taken = chosen.takeSpec?.length ?? 0;
      if (taken) said.push(`${counted(taken, "conflict")} took the specification's`);
      for (const u of review.serverUrls.filter((u) => chosen.serverUrls?.includes(u.environment))) said.push(`${u.environment}'s ${u.variable} updated`);
      app.toast("success", said.length ? `Import updated: ${said.join(", ")}.` : "The import is up to date.");
      app.modal = null;
    } catch (e) {
      app.toast("error", `Couldn't update the import: ${errorMessage(e)}`);
    } finally {
      busy = null;
    }
  }

  /** After an update, the first request it added, opened, as Generate opens its first: the new request is the result to see (#5.10). */
  async function openFirstAdded(report: GenerateReport) {
    const first = review?.added[0];
    const path = first && report.files.find((p) => basename(p).toLowerCase() === first.file.toLowerCase());
    if (!first || !path) return;
    app.expanded[path] = true;
    const doc = await app.loadDoc(path);
    const index = doc?.file.requests.findIndex((r) => r.directives.some((d) => d.name.toLowerCase() === "name" && d.value.trim() === first.name)) ?? -1;
    if (index < 0) return;
    await app.openRequest(path, { index });
    revealOpened(path);
    focusOpened();
  }

  // Once the import opened a request, focus goes on to it as the wizard closes, not back to
  // the Import OpenAPI button (docs/controls.md "Modal and Dialog": `focusOnClose`). Read
  // as the Modal is destroyed, so not state: a prop's last change may not reach it then.
  let opened: string | null = null;
  /** The active tab, the request the import just opened, takes focus as the wizard closes. */
  function focusOpened() {
    const tab = app.activeTab;
    if (tab?.kind === "request") opened = tab.id;
  }
  /** The Modal's `focusOnClose`: focus to the opened request's editor (its URL), if there is one. */
  function focusOnClose(): boolean {
    if (!opened) return false;
    app.editorFocusWanted = opened;
    return true;
  }

  /** The Explorer shows the request Generate opened: its folders expanded, its row selected and scrolled into view. */
  function revealOpened(file: string) {
    for (let d = file; d.length > (app.root?.length ?? 0) && d.includes("/"); d = d.slice(0, d.lastIndexOf("/"))) app.expanded[d] = true;
    const key = app.activeTab?.kind === "request" && app.activeTab.path === file ? app.activeTab.key : null;
    if (key) app.treeSelection = [{ path: file, key }];
    requestAnimationFrame(() => document.querySelector("aside .row-item.active")?.scrollIntoView({ block: "nearest" }));
  }

  /** ⌘Enter, or Enter in a field: the step's primary action, if it can apply (docs/controls.md "Modal and Dialog"). */
  function submit() {
    if (loading || generating) return;
    if (step === "source") load();
    else if (step === "review") update();
    else if (!updating) generate();
    else if (sameImport && !regrouped && !unsaved.length) planUpdate();
  }

  function close() {
    if (app.dialog) return;
    app.modal = null;
  }

  /** Escape in the review step goes back to the operations rather than closing, keeping what was chosen there until the next plan (#5.9). */
  function reviewEscape(e: KeyboardEvent) {
    if (e.key !== "Escape" || step !== "review" || generating || app.dialog || e.defaultPrevented) return;
    const modals = document.querySelectorAll('[aria-modal="true"]');
    const ours = modals[modals.length - 1];
    if (!ours?.querySelector('[aria-label="Review update"]')) return;
    e.preventDefault();
    e.stopPropagation();
    step = "select";
  }
</script>

{#snippet sides(mine: string, spec: string, specChosen: boolean)}
  <div class="sides">
    {@render side("Mine", mine, spec, !specChosen)}
    {@render side("Specification", spec, mine, specChosen)}
  </div>
{/snippet}

{#snippet side(label: string, text: string, other: string, chosen: boolean)}
  <!-- Both sides stay readable; the one kept says so, and the lines that differ are marked (#5.7). -->
  <div class="side" class:chosen>
    <span class="side-label">{label}<span class="keep" class:shown={chosen} aria-hidden={!chosen}><Icon name="check" size={12} />Will keep</span></span>
    {#if text}<pre class="mono selectable">{#each differing(text, other) as l, i (i)}{#if i}{"\n"}{/if}<span class:differs={l.differs}>{l.line}</span>{/each}</pre>{:else}<span class="muted">(none)</span>{/if}
  </div>
{/snippet}

<svelte:window onkeydowncapture={reviewEscape} />

<!-- The source step is as tall as its content, held at the top so a load error grows it downward; the specification's steps take the room they need. -->
<Modal
  title={sameImport ? "Update import" : "Import OpenAPI specification"}
  target={sameImport ? folderLabel : undefined}
  width={step === "source" ? "640px" : "900px"}
  height={step === "source" ? undefined : "min(800px, calc(100vh - 48px))"}
  anchor={step === "source" ? "top" : "center"}
  {focusOnClose}
  onclose={close}
  onsubmit={submit}
>
  {#if step === "source"}
    <div class="source">
      <p class="intro">
        Turn an OpenAPI 3.0 or 3.1 specification into plain <span class="mono">.http</span> files you can edit anywhere.
        <InfoTip
          label="About the generated requests"
          text={"JSON or YAML.\nRequired parameters are enabled; optional query parameters and headers are added disabled, to switch on when needed.\nCredentials become variables stored in http-client.private.env.json."}
        />
      </p>
      <!-- A pointer switches to a source to fill in; the arrow keys leave focus on the switch. -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="source-kind" onpointerdown={() => (focusSource = true)}>
        <SegmentedControl label="Specification source" options={sources} value={kind} onchange={(v) => ((kind = v), (loadError = null))} />
      </div>
      {#if kind === "file"}
        <label class="field">
          <span>Specification file</span>
          <div class="row">
            <input {...textFieldAttrs} class="input mono grow" placeholder="/path/to/openapi.yaml" bind:this={sourceInput} bind:value={filePath} oninput={() => (loadError = null)} use:sourceField />
            <button class="btn" onclick={browseSpec}>Browse…</button>
          </div>
        </label>
      {:else}
        <label class="field">
          <span>Specification URL</span>
          <input {...textFieldAttrs} class="input mono" placeholder="https://petstore3.swagger.io/api/v3/openapi.json" bind:this={sourceInput} bind:value={url} oninput={() => (loadError = null)} use:sourceField />
        </label>
      {/if}
      {#if loadError && recordedUnreadable && recordedSource}
        <!-- The import's own source can't be read: said as such, with what to do (#5.3). -->
        <Banner severity="error" inline heading="Can't read this import's specification.">
          <p class="banner-text">
            It was imported from <span class="mono">{recordedLabel}</span>, which can't be read now. Choose where it is now; the import will remember it.
          </p>
          <p class="banner-text muted selectable">{loadError}</p>
        </Banner>
      {:else if loadError}
        {@const friendly = friendlyLoadError(loadError)}
        <Banner severity="error" inline><span class="selectable" use:tooltip={friendly === loadError ? null : loadError}>{friendly}</span></Banner>
      {/if}
    </div>
  {:else if step === "review" && review}
    <section class="review" aria-label="Review update" use:focusReview>
      <p class="intro muted">What the specification changed is merged into your requests, and what you changed is kept. Nothing is written until you choose Update import.</p>
      <Summary heading={reviewHeading} tone={nothingToDo ? "muted" : undefined} rows={reviewRows} label="What the update will do" rowsLabel="Changes" files={reviewFiles.length ? { files: reviewFiles.map((path) => ({ path, detail: newFiles.has(path) ? "New file" : "Updated" })), label: "Files to write" } : null} />
      {#if review.conflicts.length}
        <div class="change">
          <div class="change-head">
            <h3>Conflicts</h3>
            {#if review.conflicts.length > 1}
              <button class="btn small ghost" onclick={takeAll}><SizedLabel text={allTaken ? "Keep mine for all" : "Use the specification for all"} widest={["Keep mine for all", "Use the specification for all"]} /></button>
            {/if}
          </div>
          <p class="muted">You and the specification both changed these. Choose which to keep for each.</p>
          {#each review.conflicts as c (c.id)}
            {@const who = c.request ? titled(c.request) : c.file}
            <div class="conflict" role="group" aria-label="{who}: {plain(c.part)}">
              <div class="conflict-head">
                <span class="conflict-name">
                  <span class="who" use:tooltip={c.request ? `@name ${c.request} in ${c.file}` : c.file}>{who}</span>
                  <span class="part muted">{#each pieces(c.part) as piece, i (i)}{#if i % 2}<span class="mono">{piece}</span>{:else}{piece}{/if}{/each}</span>
                </span>
                <SegmentedControl label="Keep for {who}: {plain(c.part)}" options={sideOptions} value={takeSpec.has(c.id) ? "spec" : "mine"} onchange={(v) => (takeSpec = toggled(takeSpec, c.id, v === "spec"))} />
              </div>
              {@render sides(c.mine, c.spec, takeSpec.has(c.id))}
            </div>
          {/each}
        </div>
      {/if}
      {#if review.serverUrls.length}
        <!-- A server URL change is shown whole, as a choice like a conflict's (#5.8). -->
        <div class="change">
          <h3>Server URLs</h3>
          <p class="muted">The specification changed these servers. Each environment keeps its URL unless you choose the specification's.</p>
          {#each review.serverUrls as u (u.environment)}
            {@const what = `${u.environment} · ${u.variable}`}
            <div class="conflict" role="group" aria-label={what}>
              <div class="conflict-head">
                <span class="mono">{what}</span>
                <SegmentedControl label="Keep for {what}" options={sideOptions} value={serverUrls.has(u.environment) ? "spec" : "mine"} onchange={(v) => (serverUrls = toggled(serverUrls, u.environment, v === "spec"))} />
              </div>
              {@render sides(u.mine, u.spec, serverUrls.has(u.environment))}
            </div>
          {/each}
        </div>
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
              <!-- Enter stays in the filter: it doesn't generate. -->
              <input {...textFieldAttrs} class="input" placeholder="Filter operations" bind:value={filter} use:focusOnShow onkeydown={(e) => e.key === "Enter" && e.preventDefault()} />
            </div>
            {#if asLastTime && !filtering}<span class="muted small-text ellipsis last-time" use:tooltip={asLastTime}>{asLastTime}</span>{/if}
            <div class="spacer"></div>
            <span class="muted small-text count"><span>{selected.size} of {total} selected</span>{#if filtering}<span>{` · ${shown.length} shown`}</span>{/if}</span>
            {#if filtering}
              <button class="btn small ghost" onclick={() => selectAll(true)} disabled={allShownSelected}>Select {shown.length} shown</button>
              <button class="btn small ghost" onclick={() => selectAll(false)} disabled={!someShownSelected}>Clear {shown.length} shown</button>
            {:else}
              <button class="btn small ghost" onclick={() => selectAll(true)} disabled={allSelected}>Select all</button>
              <button class="btn small ghost" onclick={() => selectAll(false)} disabled={!selected.size}>None</button>
            {/if}
          </div>
          <!-- One Tab stop (use:rovingList): the arrows move, Space picks, Enter folds a group or picks an operation. -->
          <div class="op-list" role="list" aria-label="Operations" use:rovingList={{ activate: activateRow, space: pickRow }}>
            {#each filtered as g (g.name)}
              {@const count = g.ops.filter((o) => selected.has(o.id)).length}
              <div class="group">
                <div class="group-head list-row" role="listitem" tabindex="-1" data-group={g.name}>
                  <!-- The disclosure button spans the chevron and the name; the group's box sits on it, between the two. -->
                  <button class="disclosure" tabindex="-1" aria-expanded={!collapsed[g.name]} onclick={() => (collapsed[g.name] = !collapsed[g.name])}>
                    <Icon name={collapsed[g.name] ? "chevron-right" : "chevron-down"} size={14} />
                    <span class="group-name">{g.name}</span>
                  </button>
                  <span class="group-box">
                    <Checkbox
                      checked={count === g.ops.length}
                      indeterminate={count > 0 && count < g.ops.length}
                      onchange={() => toggleGroup(g.ops)}
                      label="Select all in {g.name}"
                      tabindex={-1}
                    />
                  </span>
                  <span class="muted small-text group-count">{count}/{g.ops.length}</span>
                </div>
                {#if !collapsed[g.name]}
                  {#each g.ops as op (op.id)}
                    <div class="op-row list-row" role="listitem" tabindex="-1">
                      <Checkbox
                        class="op{op.deprecated ? ' deprecated' : ''}"
                        checked={selected.has(op.id)}
                        onchange={() => toggleOp(op.id)}
                        tabindex={-1}
                        tooltip={sameImport && existing && !existing.picked.includes(op.id) && !isNew.has(op.id) ? "Not picked in the last import" : undefined}
                      >
                        <Badge method={op.method}>{op.method}</Badge>
                        <span class="path mono ellipsis" use:tooltip={op.path}>{op.path}</span>
                        <span class="summary muted ellipsis" use:tooltip={op.summary ?? op.operationId}>{op.summary ?? op.operationId ?? ""}</span>
                        <span class="mark-slot">{#if isNew.has(op.id)}<Badge tone="success">New</Badge>{/if}</span>
                        {#if op.deprecated}<span class="dep">deprecated</span>{/if}
                      </Checkbox>
                    </div>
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
              <span id="openapi-output-dir">Output folder</span>
              <div class="row">
                <!-- Its tooltip, the whole path, only while the path is cut off and the field isn't being typed in: it would cover the note below (N6). -->
                <input
                  {...textFieldAttrs}
                  class="input mono grow"
                  aria-labelledby="openapi-output-dir"
                  bind:this={outputInput}
                  bind:value={outputText}
                  placeholder="Choose a folder"
                  use:tooltip={() => (outputInput && document.activeElement !== outputInput && outputInput.scrollWidth > outputInput.clientWidth ? outputDir : null)}
                />
                <button class="btn small" onclick={browseOutput}>Browse…</button>
              </div>
              <!-- A line always there, so what it says once the folder's import is read moves nothing (stable layout). -->
              <small class="folder-note ellipsis" class:warning={folderNote?.warning} role="status" use:tooltip={folderNote?.text}>
                {#if folderNote?.warning}<Icon name="alert" size={12} />{/if}{folderNote?.text ?? ""}
              </small>
            </div>
            <div class="field">
              <span>Organize files by</span>
              <SegmentedControl label="Organize files by" options={groupings} value={grouping} onchange={(v) => (grouping = v)} />
            </div>
            <div class="field">
              <span>Base URL</span>
              <SegmentedControl label="Base URL" options={baseUrlModes} value={baseUrlMode} onchange={(v) => (baseUrlMode = v)} />
              {#if baseUrlMode === "fixed"}
                <input {...textFieldAttrs} class="input mono" aria-label="Fixed URL" bind:value={fixedBaseUrl} placeholder="https://api.example.com" />
                <!-- One line in every mode, the rest in the ⓘ, so at 1280×720 nothing is cut off at the column's bottom (N5). -->
                <small class="muted">Written into each request. <InfoTip label="About Fixed URL" text="To change the URL later in one place, use Environment variable: one environment per server, with the URL in a variable." /></small>
              {:else}
                <div class="input boxed mono var-braces">
                  <label class="input-start" for="base-url-variable" aria-hidden="true">{"{{"}</label>
                  <input {...textFieldAttrs} id="base-url-variable" aria-label="Base URL variable" bind:value={baseUrlVariable} placeholder="baseUrl" />
                  <label class="input-end" for="base-url-variable" aria-hidden="true">{"}}"}</label>
                </div>
                <small class="muted">One environment per server.</small>
              {/if}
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
                  Each <span class="mono">oauth2</span> scheme gets its own token.
                  <InfoTip
                    label="About OAuth 2.0"
                    text={'Each oauth2 scheme becomes an Auth configuration in every environment, and its requests use {{$auth.token("scheme")}}.\nRider reads that; VS Code does not.'}
                  />
                {:else}
                  Requests use <span class="mono">{"Bearer {{accessToken}}"}</span>.
                  <InfoTip label="About OAuth 2.0" text={"Requests of an oauth2 scheme use Bearer {{accessToken}}, a token you supply."} />
                {/if}
              </small>
            </div>
          </div>
        </section>
      </div>
    </div>
  {/if}

  {#snippet footer()}
    {#if step === "select"}
      <button class="btn ghost" onclick={() => (step = "source")} disabled={generating}>Back</button>
      <!-- What the primary action writes, from the dry run: one line, so it covers no option and its updates move nothing. -->
      <span class="outcome ellipsis" role="status">
        {outcome.lead}{#if outcome.files}{` → ${outcome.files}`}{/if}{#if outcome.environments}{" · "}{@const names = outcome.environments.names}{#if names}<button type="button" class="names" aria-describedby={envNamesId} use:tooltip={names} onclick={(e) => revealTooltip(e.currentTarget, names)}>{outcome.environments.text}</button>{:else}{outcome.environments.text}{/if}{/if}
      </span>
      {#if outcome.environments?.names}<span id={envNamesId} hidden>{outcome.environments.names}</span>{/if}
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
        {#if busy === "update"}<span class="spinner"></span>Updating…{:else}Update import{/if}
      </button>
    {:else if updating}
      <button class="btn" onclick={generate} disabled={generating || !selected.size || !folder.inside || !baseUrlReady} use:tooltip={"Write the generated files over what is there"}>
        {#if busy === "replace"}<span class="spinner"></span>Replacing…{:else}Replace{/if}
      </button>
      {#if otherTitle}
        <!-- Update import merges only an import of the same specification: the way through is another folder, or Replace (N7). -->
        <span use:tooltip={`This folder holds “${otherTitle}”. Update import only updates an import of the same specification: choose another folder, or Replace it.`}>
          <button class="btn primary" disabled>Choose another folder</button>
        </span>
      {:else if unsaved.length}
        <!-- Said at the button once the folder is read, not after it is pressed (#5.4). -->
        <span use:tooltip={`${joinAnd(unsaved)} ${unsaved.length === 1 ? "has" : "have"} unsaved edits. Save or revert ${unsaved.length === 1 ? "it" : "them"} first.`}>
          <button class="btn primary" disabled>Save {unsaved.length === 1 ? unsaved[0] : counted(unsaved.length, "file")} first</button>
        </span>
      {:else}
        <button class="btn primary" onclick={planUpdate} disabled={generating || regrouped || !selected.size || !folder.inside || !baseUrlReady}>
          {#if busy === "plan"}<span class="spinner"></span>Checking…{:else}Update import{/if}
        </button>
      {/if}
    {:else}
      <button class="btn primary" onclick={generate} disabled={generating || !selected.size || !folder.inside || !baseUrlReady}>
        {#if generating}<span class="spinner"></span>Generating…{:else if !outputText.trim()}Choose an output folder{:else}Generate {selected.size} request{selected.size === 1 ? "" : "s"}{/if}
      </button>
    {/if}
  {/snippet}
</Modal>

<style>
  .source {
    padding: 22px 26px 26px;
    display: flex;
    flex-direction: column;
    gap: 16px;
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
    font-size: 12.5px;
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
    width: 150px;
  }
  .small-text {
    font-size: 12px;
  }
  .op-list {
    flex: 1;
    overflow: auto;
    padding: 4px 0 10px;
  }
  /* Rows of a rovingList, laid out as before: .list-row gives the focus ring and hover. */
  .op-list .list-row {
    min-height: 0;
    padding: 0;
    border-left: none;
    color: inherit;
    font-size: inherit;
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
  .op-list .group-head.list-row {
    padding: 4px 12px 4px 6px;
  }
  .disclosure {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    padding: 0;
    border: none;
    background: none;
    color: var(--text-2);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .disclosure > :global(svg) {
    flex: none;
    width: 26px;
  }
  .disclosure:hover {
    color: var(--text);
  }
  /* The group's box, on the disclosure button between its chevron and its name, in the operations' column. */
  .group-box {
    position: absolute;
    left: 38px;
    top: 50%;
    transform: translateY(-50%);
    display: flex;
  }
  .group-name {
    margin-left: 28px;
    font-weight: 600;
    color: var(--text);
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
    font-size: 13px;
  }
  .summary {
    flex: 1;
    min-width: 0;
    font-size: 13px;
  }
  /* Always there, so a New mark appearing once the folder's import is read moves nothing. */
  .mark-slot {
    flex: none;
    display: flex;
    justify-content: flex-end;
    width: 40px;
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
  .review {
    padding: 22px 26px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    overflow: auto;
    height: 100%;
  }
  /* The page scrolls as a whole: its Summary and conflicts keep their height. */
  .review > :global(*) {
    flex: none;
  }
  .review p {
    margin: 0;
    line-height: 1.5;
  }
  .change {
    display: flex;
    flex-direction: column;
    gap: 6px;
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
  }
  .side.chosen {
    border-color: var(--text-2);
  }
  .side-label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;
    color: var(--text-2);
  }
  /* Always there, so choosing a side moves nothing. */
  .keep {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-weight: 600;
    color: var(--text);
    visibility: hidden;
  }
  .keep > :global(svg) {
    color: var(--success);
  }
  .keep.shown {
    visibility: visible;
  }
  .side pre .differs {
    background: color-mix(in srgb, var(--warning) 22%, transparent);
    border-radius: 2px;
  }
  .change-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .conflict-name {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
  }
  .who {
    font-weight: 600;
  }
  .banner-text {
    margin: 0;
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
    padding: 12px 16px;
    display: flex;
    flex-direction: column;
    gap: 11px;
  }
  h3 {
    margin: 0;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  .var-braces .input-start,
  .var-braces .input-end {
    color: var(--faint);
    user-select: none;
    cursor: text;
  }
  .var-braces .input-start {
    flex: none;
    display: flex;
    align-items: center;
    height: 100%;
    padding-left: var(--input-pad-x);
  }
  .var-braces .input-end {
    flex: 1;
    padding-left: 5px;
  }
  /* The field is as wide as its name, so the braces hug it. */
  .var-braces > input {
    flex: 0 1 auto;
    field-sizing: content;
    min-width: 7ch;
    padding-left: 5px;
  }
  small {
    font-size: 12px;
    line-height: 1.4;
  }

  /* The outcome, in the footer after Back: one line, cut off with an ellipsis rather than
     wrapping, so the buttons beside it never move. */
  .outcome {
    flex: 0 1 auto;
    min-width: 0;
    font-size: 13px;
    color: var(--text-2);
  }
  /* The environments' count: a button for its names' tooltip, set as the line's text. */
  .outcome .names {
    all: unset;
    cursor: default;
    text-decoration: underline dotted var(--faint);
    text-underline-offset: 3px;
    border-radius: var(--radius-sm);
  }
  /* Inside its box: the line clips (.ellipsis). */
  :global(:root[data-focus-marks]) .outcome .names:focus {
    outline: var(--focus-ring);
    outline-offset: var(--focus-ring-inset);
  }
  /* The Output folder's note: one line, always there. */
  .folder-note {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 1.4em;
    color: var(--muted);
  }
  .folder-note.warning {
    color: var(--warning);
  }
  .folder-note > :global(svg) {
    flex: none;
  }
  .count {
    flex: none;
    white-space: nowrap;
  }
  .last-time {
    min-width: 0;
    line-height: 16px;
  }
  /* On a button that isn't the primary, the spinner takes the text's colour. */
  .btn:not(.primary) .spinner {
    border-color: color-mix(in srgb, var(--text) 30%, transparent);
    border-top-color: var(--text);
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

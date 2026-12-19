<script lang="ts">
  // Graphical editor for http-client.env.json / http-client.private.env.json: one
  // folder's own pair at a time (ADR-0004), picked with the Folder selector. In the List
  // view an environment shows its variables or its Auth configurations
  // (AuthConfigurations.svelte): both are part of the set this modal edits and saves.
  import { api, errorMessage } from "../lib/api";
  import { app, CANCEL, type WantedDefinition } from "../lib/store.svelte";
  import type { AuthConfigurationEntry, EnvironmentSet, EnvironmentSettings, EnvVar } from "../lib/types";
  import AuthConfigurations from "./AuthConfigurations.svelte";
  import { envColor, envColorShade } from "../lib/envColors";
  import Badge from "./Badge.svelte";
  import Banner from "./Banner.svelte";
  import ChoiceCards from "./ChoiceCards.svelte";
  import ColorSwatches from "./ColorSwatches.svelte";
  import Select, { type SelectOption } from "./Select.svelte";
  import Icon from "./Icon.svelte";
  import KeyValueGrid, { type Column, type GridCell } from "./KeyValueGrid.svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { tick, untrack } from "svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import Modal from "./Modal.svelte";
  import VarField from "../lib/codemirror/VarField.svelte";
  import { envValueProvider, SHARED } from "../lib/vars";
  import type { Definition } from "../lib/codemirror/setup";
  import SegmentedControl from "./SegmentedControl.svelte";
  import EnvironmentMatrix from "./EnvironmentMatrix.svelte";
  import { addToAllEnvironments, setCell } from "../lib/envMatrix";
  import { lastNamed } from "../lib/http";
  import { menu, type MenuItem } from "../lib/menu.svelte";
  import { environmentsFor, folderLabel, workspaceFolders } from "../lib/envFolders";
  import { textFieldAttrs } from "../lib/textField";
  import { fullOrder, moveName, orderedNames, placeName, renameName } from "../lib/envOrder";
  import { saveProblems, saveProblemsText, type SaveProblem } from "../lib/authConfiguration";

  /** List (one environment at a time) unless the user picked the matrix; remembered in the app settings. */
  const view = $derived(app.settings?.envView === "matrix" ? "matrix" : "list");
  const viewOptions = [
    { value: "list", label: "List", icon: "rows" },
    { value: "matrix", label: "Matrix", icon: "columns" },
  ] as const;

  function clean(s: EnvironmentSet): EnvironmentSet {
    const vars = (list: EnvVar[]) =>
      list.filter((v) => v.name.trim() !== "").map((v) => ({ name: v.name.trim(), value: v.value, secret: v.secret, jsonType: v.jsonType }));
    // An environment's Auth configurations are saved as the set has them, so they are always sent.
    return {
      shared: vars(s.shared),
      environments: s.environments.map((e) => ({ name: e.name, variables: vars(e.variables), authConfigurations: e.authConfigurations ?? [] })),
      privateFileIgnored: s.privateFileIgnored,
    };
  }

  const empty = (): EnvironmentSet => ({ shared: [], environments: [], privateFileIgnored: null });
  const rootPair = (): EnvironmentSet => (app.envSet ? structuredClone($state.snapshot(app.envSet) as EnvironmentSet) : empty());
  const firstSelected = (s: EnvironmentSet) =>
    app.envName && s.environments.some((e) => e.name === app.envName) ? app.envName : (s.environments[0]?.name ?? SHARED);

  // The folder whose own pair of files is shown, relative to the root ("" for the root):
  // where a hover card's Edit points, else the active request's nearest folder with env files.
  const opening = app.definitionWanted;
  const firstFolder = opening?.kind === "env" && opening.dir !== undefined ? opening.dir : app.activeTab ? app.envFolderFor(app.activeTab.path) : "";
  let folder = $state(firstFolder);
  /** True while a folder's files are being read. */
  let loading = $state(false);

  const initial: EnvironmentSet = firstFolder === "" ? rootPair() : empty();
  /** What's on disk, to tell unsaved edits apart. */
  let savedJson = $state(JSON.stringify(clean(initial)));
  /** The environments saved in this folder's files; sending only sees saved ones. */
  const savedNames = $derived((JSON.parse(savedJson) as EnvironmentSet).environments.map((e) => e.name));

  let set = $state<EnvironmentSet>(initial);
  let selected = $state<string>(firstSelected(initial));
  /** Environment that should be active after saving (tracks renames/deletes). */
  let activeEnv = $state<string | null>(app.envName);
  let filter = $state("");
  /** Secrets whose value is shown in plain text. */
  const revealed = new SvelteSet<EnvVar>();
  let saving = $state(false);
  /** Auth configurations created in this window and not saved yet (`freshKey`): their problems wait until the user has had a go. */
  const freshAuth = new SvelteSet<string>();
  /** Save was tried while an Auth configuration had problems: they all show, and the footer says which until they are gone. */
  let attempted = $state(false);
  /** The Auth configurations pane, to show a field Save refused. */
  let authPane = $state<AuthConfigurations>();

  const selectedEnv = $derived(selected === SHARED ? undefined : set.environments.find((e) => e.name === selected));
  const vars = $derived(selectedEnv?.variables ?? set.shared);
  function setVars(list: EnvVar[]) {
    if (selectedEnv) selectedEnv.variables = list;
    else set.shared = list;
  }
  /** What the List view shows of the selected environment. The shared variables have no Auth configurations or Settings. */
  let pane = $state<"variables" | "auth" | "settings">("variables");
  const showing = $derived(selectedEnv ? pane : "variables");
  const paneOptions = $derived([
    { value: "variables", label: "Variables", count: vars.filter((v) => v.name.trim()).length },
    { value: "auth", label: "Auth configurations", count: selectedEnv?.authConfigurations?.length ?? 0 },
    { value: "settings", label: "Settings" },
  ] as const);
  /** Below the root, what this folder's requests get from its own files as saved and from farther
   *  folders' files (ADR-0004): values here can refer to those, and their Edit opens the supplying folder. */
  const inherited = $derived(folder === "" ? null : environmentsFor(app.envSet, app.envFolders, folder));
  /** What the values being edited can refer to: the environment shown (as edited, saved or not) and the shared variables.
   *  A hover card's Edit focuses the defining row here (e.g. a shared variable used in an environment's value). */
  const variables = $derived({
    ...envValueProvider(set, inherited, selected),
    edit: (d: Definition) => {
      app.definitionWanted = d;
    },
  });
  /** Production and colour per environment name, for every folder (they're keyed by name).
   *  Saved to the app settings, not the env files; a rename below carries them over, and
   *  an environment no folder has any more drops them when saved. */
  let meta = $state<Record<string, EnvironmentSettings>>({});
  /** The names settings are kept for: every environment in the workspace's files, and this folder's as edited. */
  const metaNames = () => [...new Set([...app.envNames, ...set.environments.map((e) => e.name)])];
  /** The settings to save: the environments in the list, with what's set. */
  function cleanMeta(): Record<string, EnvironmentSettings> {
    const out: Record<string, EnvironmentSettings> = {};
    for (const name of metaNames()) {
      const m = meta[name];
      const color = envColor(m?.color);
      if (m?.production || color) out[name] = { production: !!m?.production, color };
    }
    return out;
  }
  let savedMetaJson = $state("");
  function resetMeta() {
    meta = Object.fromEntries(metaNames().map((name) => [name, { ...app.environmentSettings(name) }]));
    savedMetaJson = JSON.stringify(cleanMeta());
  }
  resetMeta();
  function setMeta(name: string, patch: EnvironmentSettings) {
    meta[name] = { ...meta[name], ...patch };
  }
  /** An environment's Sending: Standard, or Protected (the `production` setting). */
  const sendingOptions = [
    { value: "standard", label: "Standard", description: "Requests send straight away" },
    { value: "protected", label: "Protected", icon: "shield-alert", tone: "var(--danger)", description: "Asks before sending anything but GET, HEAD or OPTIONS" },
  ] as const;
  const PROTECTED_TIP = "Protected: asks before sending anything but GET, HEAD or OPTIONS";

  /** The selected environment's Rename, Duplicate and Delete, from the menu button in its title row. */
  let actionsButton = $state<HTMLButtonElement>();
  function toggleActions(e: MouseEvent, name: string) {
    if (menu.isOpenFrom(actionsButton)) return menu.close(false);
    menu.show(e, environmentActions(name), { anchor: actionsButton, align: "end", label: `Actions for ${name}` });
  }

  /** The Environment order as edited, saved to the app settings, never the env files: the saved
   *  order (names missing from the files kept in place), then the workspace's names it doesn't
   *  include yet. It is the workspace's, not a folder's, so showing another folder keeps it. */
  let order = $state<string[]>([]);
  let savedOrderJson = $state("");
  /** The pending order as it was when this folder was shown: discarding the folder's changes
   *  (on showing another) puts it back, undoing everything done to the order here. */
  let folderOrder: string[] = [];
  function resetOrder() {
    order = fullOrder(metaNames(), app.environmentOrder());
    savedOrderJson = JSON.stringify(order);
    folderOrder = $state.snapshot(order) as string[];
  }
  resetOrder();
  const orderDirty = $derived(JSON.stringify(order) !== savedOrderJson);
  /** Whether another folder's own files (as saved) define an environment `name`: then it keeps its
   *  place in the order. A sub-folder's set is its requests' (inherited ones included), so it
   *  defines `name` only where the files supplying it are its own. */
  const definedInOtherFolder = (name: string) =>
    (folder !== "" && !!app.envSet?.environments.some((e) => e.name === name)) ||
    app.envFolders.some((f) => f.dir !== folder && f.set.environments.some((e) => e.name === name && (e.source?.public === f.dir || e.source?.private === f.dir)));
  /** This folder's environments in the Environment order (pending moves included). */
  const orderedEnvs = $derived.by(() => {
    const byName = new Map(set.environments.map((e) => [e.name, e]));
    return orderedNames([...byName.keys()], order).map((name) => byName.get(name)!);
  });
  /** Their names, as the sidebar and the matrix show them. */
  const shownNames = $derived(orderedEnvs.map((e) => e.name));
  /** Moves `name` to index `to` among the shown names, in the one workspace order (`moveName`). */
  function moveShown(name: string, to: number) {
    order = moveName(fullOrder(shownNames, order), shownNames, name, to);
  }

  /** Unsaved edits to the folder's files or to the environments' settings. */
  const filesDirty = $derived(JSON.stringify(clean($state.snapshot(set) as EnvironmentSet)) !== savedJson || JSON.stringify(cleanMeta()) !== savedMetaJson);
  const dirty = $derived(filesDirty || orderDirty || activeEnv !== app.envName);
  const hasSecrets = $derived(set.shared.some((v) => v.secret) || set.environments.some((e) => e.variables.some((v) => v.secret)));

  /** The filter matches names, and the values of shareable variables (never a Secret's). */
  const matches = $derived.by(() => {
    const q = filter.trim().toLowerCase();
    return (v: EnvVar) => !q || v.name.toLowerCase().includes(q) || (!v.secret && v.value.toLowerCase().includes(q));
  });
  const blankVar = (): EnvVar => ({ name: "", value: "", secret: false });
  const valueColumn: Column<EnvVar> = { id: "value", header: "Value", width: "1fr", cell: valueCell };
  const lockColumn: Column<EnvVar> = { id: "secret", header: "", width: "34px", cell: lockCell };

  function countOf(list: EnvVar[]) {
    return list.filter((v) => v.name.trim()).length;
  }

  function nameTaken(name: string, except?: string) {
    return name === SHARED || set.environments.some((e) => e.name === name && e.name !== except);
  }

  async function addEnv() {
    const name = (await app.prompt("New environment", "", "e.g. dev, staging, production"))?.trim();
    if (!name) return;
    if (nameTaken(name)) return app.toast("error", `An environment named "${name}" already exists`);
    set.environments.push({ name, variables: [] });
    // Last in the Environment order, unless another folder already has it placed.
    if (!definedInOtherFolder(name)) order = placeName(order, name, null);
    selected = name;
    // In the matrix it's a new column at the end: bring it into view.
    await tick();
    matrix?.revealColumn(name);
  }

  async function renameEnv(name: string) {
    const next = (await app.prompt("Rename environment", name))?.trim();
    if (!next || next === name) return;
    if (nameTaken(next, name)) return app.toast("error", `An environment named "${next}" already exists`);
    const env = set.environments.find((e) => e.name === name);
    if (!env) return;
    env.name = next;
    // Another folder may still have `name`; its settings (and matrix column width) are dropped on save if none does.
    if (meta[name]) meta[next] = { ...meta[name] };
    void app.carryMatrixWidth(name, next);
    // It keeps its place in the Environment order, unless another folder's `name` keeps that
    // place (the new name then goes right after it) or another folder's `next` already has one.
    if (!definedInOtherFolder(next)) order = definedInOtherFolder(name) ? placeName(order, next, name) : renameName(order, name, next);
    else if (!definedInOtherFolder(name)) order = order.filter((n) => n !== name);
    if (selected === name) selected = next;
    if (activeEnv === name) activeEnv = next;
  }

  function duplicateEnv(name: string) {
    const env = set.environments.find((e) => e.name === name);
    if (!env) return;
    let copy = `${name} copy`;
    for (let n = 2; nameTaken(copy); n++) copy = `${name} copy ${n}`;
    set.environments.splice(set.environments.indexOf(env) + 1, 0, {
      name: copy,
      variables: structuredClone($state.snapshot(env.variables) as EnvVar[]),
      authConfigurations: structuredClone($state.snapshot(env.authConfigurations ?? []) as AuthConfigurationEntry[]),
    });
    // A copy of production is production too, until the user says otherwise.
    if (meta[name]) meta[copy] = { ...meta[name] };
    // In the Environment order it goes right after the original (unless another folder has it placed).
    if (!definedInOtherFolder(copy)) order = placeName(fullOrder([name], order), copy, name);
    selected = copy;
  }

  async function deleteEnv(name: string) {
    const r = await app.choose("Delete environment", `Delete environment "${name}" and all of its variables?`, [
      CANCEL,
      { label: "Delete", value: "delete", role: "primary", danger: true },
    ]);
    if (r.button !== "delete") return;
    set.environments = set.environments.filter((e) => e.name !== name);
    // Out of the Environment order too (unless another folder still has it).
    if (!definedInOtherFolder(name)) order = order.filter((n) => n !== name);
    if (selected === name) selected = set.environments[0]?.name ?? SHARED;
    if (activeEnv === name) activeEnv = null;
  }

  /** Whether an environment of this name is saved in this folder; sending only sees saved ones. */
  const onDisk = (name: string) => savedNames.includes(name);

  /** Switches to the environment right away. One that isn't saved yet (new or
   *  renamed) is saved first, along with the other edits, so it can be used. */
  async function useEnv(name: string) {
    if (!onDisk(name) && !(await persist())) return;
    activeEnv = name;
    await app.selectEnvironment(name);
  }

  /** What a value resolves to in environment `env` as edited, or null where a variable isn't known: for judging an Auth configuration. */
  const resolverFor = (env: string) => (text: string) => {
    const r = envValueProvider(set, inherited, env).resolve(text);
    return r.undefined.length || r.circular.length || r.asked.length ? null : r.value;
  };
  /** The new or edited Auth configurations Save refuses, once it was tried. */
  const problems = $derived<SaveProblem[]>(attempted ? saveProblems($state.snapshot(set) as EnvironmentSet, JSON.parse(savedJson) as EnvironmentSet, resolverFor) : []);

  /**
   * Refuses to save while a new or edited Auth configuration has errors: shows them all,
   * and the first of them, with focus in its field. True when there are none.
   */
  async function checkAuth(): Promise<boolean> {
    const found = saveProblems($state.snapshot(set) as EnvironmentSet, JSON.parse(savedJson) as EnvironmentSet, resolverFor);
    if (!found.length) return true;
    attempted = true;
    const [{ environment, name, errors }] = found;
    if (view === "matrix") await app.updateSettings({ envView: "list" });
    selected = environment;
    pane = "auth";
    await tick();
    await authPane?.showField(name, errors[0].key);
    return false;
  }

  async function persist(): Promise<boolean> {
    if (!(await checkAuth())) return false;
    saving = true;
    try {
      const cleaned = clean($state.snapshot(set) as EnvironmentSet);
      if (!(await app.writeEnvironments(cleaned, folder))) return false;
      savedJson = JSON.stringify(cleaned);
      // Production and colour go to the app settings (a failed save is reported there).
      const settings = cleanMeta();
      if (!(await app.saveEnvironmentSettings(settings))) return false;
      savedMetaJson = JSON.stringify(settings);
      // So do the matrix's column widths, kept for the environments still in the workspace.
      if (!(await app.keepMatrixWidths(metaNames()))) return false;
      // And the Environment order, only once it was changed here.
      if (orderDirty) {
        const saved = $state.snapshot(order) as string[];
        if (!(await app.saveEnvironmentOrder(saved))) return false;
        savedOrderJson = JSON.stringify(saved);
      }
      app.toast("success", "Environments saved");
      freshAuth.clear();
      attempted = false;
      return true;
    } finally {
      saving = false;
    }
  }

  let envList = $state<HTMLElement>();
  /**
   * Moves environment `name` by `delta` rows among the ones the sidebar shows, in the pending
   * Environment order; nothing happens past the first or last row (Shared variables stay pinned
   * above). Focus stays on the moved row.
   */
  async function moveEnv(name: string, delta: number) {
    const to = shownNames.indexOf(name) + delta;
    if (to < 0 || to >= shownNames.length) return;
    moveShown(name, to);
    await tick();
    envList?.querySelector<HTMLElement>(`[data-env="${CSS.escape(name)}"]`)?.focus();
  }

  /** Alt+↑ / Alt+↓ on an environment row move it, in any folder: a sub-folder's move
   *  rearranges only the names it shows in the one workspace order (`moveName`). */
  function envRowKeydown(e: KeyboardEvent, name: string) {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    void moveEnv(name, e.key === "ArrowUp" ? -1 : 1);
  }

  /** Drag to reorder (#378): the row being dragged, and where it would drop (the drop line). */
  const ENV_DRAG = "text/x-httpdesk-env";
  let dragging = $state<string | null>(null);
  let dropAt = $state<{ name: string; where: "before" | "after" } | null>(null);
  /** The index `dragging` would move to among the shown rows if dropped at `at`, or -1 for no move. */
  function dropIndex(at: { name: string; where: "before" | "after" }): number {
    const from = dragging === null ? -1 : shownNames.indexOf(dragging);
    if (from < 0) return -1;
    const gap = shownNames.indexOf(at.name) + (at.where === "after" ? 1 : 0);
    const to = gap > from ? gap - 1 : gap;
    return to === from ? -1 : to;
  }
  function envDragOver(e: DragEvent, name: string) {
    if (dragging === null || !e.dataTransfer?.types.includes(ENV_DRAG)) return;
    e.preventDefault();
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const at = { name, where: e.clientY < box.top + box.height / 2 ? ("before" as const) : ("after" as const) };
    dropAt = dropIndex(at) < 0 ? null : at;
  }
  function envDragLeave(e: DragEvent, name: string) {
    // Moving onto a part of the same row (its name, a badge) isn't leaving it.
    if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) return;
    if (dropAt?.name === name) dropAt = null;
  }
  function envDrop(e: DragEvent) {
    if (dragging === null || !e.dataTransfer?.types.includes(ENV_DRAG)) return;
    e.preventDefault();
    const to = dropAt ? dropIndex(dropAt) : -1;
    if (to >= 0) moveShown(dragging, to);
    endEnvDrag();
  }
  function endEnvDrag() {
    dragging = null;
    dropAt = null;
  }

  async function save() {
    if (!(await persist())) return;
    if (activeEnv !== app.envName) await app.selectEnvironment(activeEnv);
    app.modal = null;
  }

  /** Adds a variable, empty, to every environment that doesn't have it, and focuses its first cell. */
  async function addToAll() {
    const name = (await app.prompt("Add variable to all environments", "", "Variable name"))?.trim();
    if (!name) return;
    if (!addToAllEnvironments(set, name)) return app.toast("info", `Every environment already has "${name}"`);
    filter = "";
    await tick();
    matrix?.focusCell(set.environments[0].name, name);
  }

  // A hover card's Edit: show the environment that supplies the variable, and focus its row
  // (or, in the matrix, its cell). "Add … to <environment>" (the Undefined-variable strip)
  // adds an empty one first.
  let grid = $state<KeyValueGrid<EnvVar>>();
  let matrix = $state<EnvironmentMatrix>();
  /** A definition to focus once its folder is showing. */
  let wanted = $state<(WantedDefinition & { kind: "env" }) | null>(null);
  $effect(() => {
    const want = app.definitionWanted;
    if (want?.kind !== "env") return;
    app.definitionWanted = null;
    untrack(() => void takeWanted(want));
  });
  async function takeWanted(want: WantedDefinition & { kind: "env" }) {
    if (want.dir !== undefined && want.dir !== folder && !(await switchFolder(want.dir))) return;
    wanted = want;
  }
  $effect(() => {
    const want = wanted;
    if (!want || loading) return;
    if (want.auth) {
      // An Auth configuration problem's "Open Environments": that environment's Auth
      // configurations, which only the List view shows. A request's "Create Auth
      // configuration…" opens the New Auth configuration dialog there too.
      wanted = null;
      if (!set.environments.some((e) => e.name === want.env)) return;
      if (view === "matrix") void app.updateSettings({ envView: "list" });
      selected = want.env;
      pane = "auth";
      if (want.create) createAuth = want.create;
      return;
    }
    if (!(grid || matrix)) return;
    wanted = null;
    if (want.env !== SHARED && !set.environments.some((e) => e.name === want.env)) return;
    filter = "";
    if (matrix) {
      // An empty patch adds the variable, empty, only where the column lacks it.
      if (want.add) setCell(set, want.env, want.name, {});
      tick().then(() => matrix?.focusCell(want.env, want.name));
      return;
    }
    selected = want.env;
    if (want.add && !vars.some((v) => v.name === want.name)) setVars([...vars, { name: want.name, value: "", secret: false }]);
    tick().then(() => {
      const row = lastNamed(vars, want.name);
      if (row) grid?.focusValue(row);
    });
  });

  /** The folder's selector label: `api/users/`, or "Workspace root". */
  const folderName = (dir: string) => (dir ? `${dir}/` : "Workspace root");
  /** Where this folder's files are, for the hints: `api/` (nothing at the root). */
  const filePrefix = $derived(folder ? `${folder}/` : "");
  /** The root and every folder with env files; then one being added (no files yet), then the
   *  workspace's other folders, where env files can be added. */
  const folderOptions = $derived.by((): SelectOption[] => {
    const withFiles = ["", ...app.envFolders.map((f) => f.dir)];
    if (!withFiles.includes(folder)) withFiles.push(folder);
    const others = workspaceFolders(app.tree, app.root ?? "").filter((d) => !withFiles.includes(d));
    return [
      ...withFiles.map((d) => ({ value: d, label: folderName(d) })),
      ...others.map((d) => ({ value: d, label: folderName(d), note: "Add environment files here…" })),
    ];
  });

  /** Shows folder `dir`'s own pair of files (read from disk; the root's as the app has it), with
   *  the pending Environment order set to `pendingOrder` if given. False if it can't be read. */
  async function openFolder(dir: string, pendingOrder?: string[]): Promise<boolean> {
    loading = true;
    try {
      const next = dir === "" ? rootPair() : await api.loadEnvironments(dir);
      folder = dir;
      set = next;
      savedJson = JSON.stringify(clean(next));
      selected = firstSelected(next);
      freshAuth.clear();
      attempted = false;
      filter = "";
      revealed.clear();
      resetMeta();
      if (pendingOrder) order = pendingOrder;
      folderOrder = $state.snapshot(order) as string[];
      return true;
    } catch (e) {
      app.toast("error", `Could not read the environments of ${folderLabel(dir)}: ${errorMessage(e)}`);
      return false;
    } finally {
      loading = false;
    }
  }
  if (firstFolder !== "") {
    void openFolder(firstFolder).then((ok) => {
      if (!ok) void openFolder("");
    });
  }

  /** Switches to folder `dir`, asking first about unsaved changes; false if it stays on this one. */
  async function switchFolder(dir: string): Promise<boolean> {
    if (dir === folder) return true;
    if (filesDirty) {
      const r = await app.choose("Unsaved changes", `Save the changes to the environments of ${folderLabel(folder)} first?`, [
        CANCEL,
        { label: "Discard", value: "discard", role: "destructive", danger: true },
        { label: "Save", value: "save", role: "primary" },
      ]);
      if (r.button === "cancel") return false;
      if (r.button === "save" && !(await persist())) return false;
      // Discard undoes this folder's changes to the order too (moves made here included).
      if (r.button === "discard") return openFolder(dir, folderOrder);
    }
    return openFolder(dir);
  }

  /** Closes the modal, asking first about unsaved changes; false if it stays open. */
  async function requestClose(): Promise<boolean> {
    if (app.dialog || app.renaming || app.authRenaming) return false; // a nested prompt/confirm/form is handling this keypress
    if (dirty) {
      const r = await app.choose("Discard changes?", "You have unsaved environment changes.", [
        CANCEL,
        { label: "Discard", value: "discard", role: "primary", danger: true },
      ]);
      if (r.button !== "discard") return false;
    }
    app.modal = null;
    return true;
  }

  /** Rename variable: renaming saves the env files (and the files referencing it), so
   *  unsaved edits here are saved first, if the user agrees. Afterwards the modal shows
   *  the environments as saved, with the new name. */
  async function renameVariable(name: string) {
    if (dirty) {
      const r = await app.choose("Save changes first?", "Renaming a variable saves the environments. Your unsaved changes to them will be saved too.", [
        CANCEL,
        { label: "Save", value: "save", role: "primary" },
      ]);
      if (r.button !== "save" || !(await persist())) return;
    }
    if (!(await app.renameVariable(name, folder))) return;
    await reloadFolder();
  }

  /** A request's "Create Auth configuration…": the dialog opens over the Auth configurations, and this is told the name made. */
  let createAuth = $state<((name: string) => void) | null>(null);

  /** The Auth configuration just renamed: the Auth configurations show it, as saved. */
  let renamedAuth = $state<string | null>(null);

  /** Rename on an Auth configuration of environment `environment`: like Rename variable, it
   *  saves the env file (and the files referring to it), so unsaved edits here are saved
   *  first, if the user agrees. Afterwards the modal shows the environments as saved. */
  async function renameAuthConfiguration(name: string, environment: string) {
    if (dirty) {
      const r = await app.choose("Save changes first?", "Renaming an Auth configuration saves the environments. Your unsaved changes to them will be saved too.", [
        CANCEL,
        { label: "Save", value: "save", role: "primary" },
      ]);
      if (r.button !== "save" || !(await persist())) return;
    }
    const next = await app.renameAuthConfiguration(name, folder, environment);
    if (next === null) return;
    renamedAuth = next;
    await reloadFolder();
  }

  /** Shows this folder's files as saved again (after the store wrote them), keeping the view. */
  async function reloadFolder() {
    try {
      const next = folder === "" ? rootPair() : await api.loadEnvironments(folder);
      set = next;
      savedJson = JSON.stringify(clean(next));
    } catch (e) {
      app.toast("error", `Could not read the environments of ${folderLabel(folder)}: ${errorMessage(e)}`);
    }
  }

  /** A matrix column header's menu: the same Rename, Duplicate and Delete as the List view's buttons. */
  function environmentActions(name: string): MenuItem[] {
    return [
      { label: "Rename…", icon: "edit", action: () => void renameEnv(name) },
      { label: "Duplicate", icon: "copy", action: () => duplicateEnv(name) },
      { separator: true },
      { label: "Delete environment…", icon: "trash", danger: true, action: () => void deleteEnv(name) },
    ];
  }

  /** A variable's own actions, in both views (a matrix row's menu, a List row's actions
   *  button and its name field's right-click menu). Find usages lists, in the sidebar behind
   *  this modal, what references the variable, so it closes the modal (the search reads env
   *  files from disk, so unsaved edits are asked about first). Rename everywhere… renames it
   *  in every environment of the folder and its references; typing in a List row's name
   *  field only renames it in that environment. */
  function rowActions(name: string): MenuItem[] {
    return [
      {
        label: "Find usages",
        icon: "search",
        action: async () => {
          if (await requestClose()) void app.findUsages(name);
        },
      },
      { label: "Rename everywhere…", icon: "edit", action: () => void renameVariable(name) },
    ];
  }
</script>

{#snippet valueCell({ row, ghost, set: setRow }: GridCell<EnvVar>)}
  {@const shown = !row.secret || revealed.has(row)}
  <VarField class="cell" value={row.value} placeholder="Value" label="Value" masked={!shown} {variables} onchange={(value) => setRow({ value })} />
  {#if row.secret && !ghost}
    <button class="icon-btn reveal" aria-label={shown ? "Hide value" : "Show value"} use:tooltip onclick={() => (shown ? revealed.delete(row) : revealed.add(row))}>
      <Icon name={shown ? "eye-off" : "eye"} size={14} />
    </button>
  {/if}
{/snippet}

{#snippet lockCell({ row, ghost, set: setRow }: GridCell<EnvVar>)}
  {#if !ghost}
    <button
      class="icon-btn lock"
      class:active={row.secret}
      aria-label="Secret"
      aria-pressed={row.secret}
      use:tooltip={row.secret
        ? "Secret: saved only in http-client.private.env.json. Click to make it shareable."
        : "Shareable: saved in http-client.env.json. Click to make it a Secret."}
      onclick={() => setRow({ secret: !row.secret })}
    >
      <Icon name={row.secret ? "lock" : "unlock"} size={14} />
    </button>
  {/if}
{/snippet}

{#snippet filterField()}
  <div class="filter">
    <Icon name="search" size={13} />
    <input {...textFieldAttrs} class="input" placeholder="Filter variables" bind:value={filter} />
  </div>
{/snippet}

{#snippet secretsWarning()}
  {#each set.authNotices ?? [] as notice (notice)}
    <Banner severity="warning">{notice}</Banner>
  {/each}
  {#if hasSecrets && set.privateFileIgnored === false}
    <Banner severity="warning">
      <span class="mono">{filePrefix}http-client.private.env.json</span> is not ignored by git. Secrets could be committed — add it to <span class="mono">.gitignore</span>.
    </Banner>
  {/if}
{/snippet}

<!-- As tall as the app allows, less a margin (up to a limit): an Auth configuration's form needs the room. -->
<Modal title="Environments" width="960px" height="min(1000px, calc(100vh - 48px))" onclose={requestClose}>
  <div class="frame">
    <div class="view-bar">
      <Select
        class="env-folder"
        options={folderOptions}
        value={folder}
        onchange={(d) => void switchFolder(d)}
        label="Folder"
        tooltip="Edit the env files of this folder: its requests (and those in its subfolders without env files) use them first"
      />
      <SegmentedControl options={viewOptions} value={view} onchange={(v) => app.updateSettings({ envView: v })} label="View" />
      {#if view === "matrix"}
        <div class="spacer"></div>
        <button class="btn small" disabled={!set.environments.length} onclick={addToAll}>
          <Icon name="plus" size={13} />Add variable to all environments
        </button>
        <div class="filter">
          <Icon name="search" size={13} />
          <input {...textFieldAttrs} class="input" placeholder="Filter variables" bind:value={filter} />
        </div>
      {/if}
    </div>
    {#if view === "matrix"}
      <section class="matrix-pane">
        {@render secretsWarning()}
        <div class="vars">
          <EnvironmentMatrix bind:this={matrix} {set} {inherited} {filter} {rowActions} {environmentActions} environments={shownNames} onaddenvironment={addEnv} />
        </div>
      </section>
    {:else}
      <div class="layout">
        <aside>
          <div class="side-head">
            <span class="muted">Environments</span>
            <button class="icon-btn" aria-label="New environment" use:tooltip onclick={addEnv}><Icon name="plus" /></button>
          </div>
          <div class="list" bind:this={envList}>
            <button class="env" class:selected={selected === SHARED} onclick={() => (selected = SHARED)}>
              <Icon name="globe" size={14} />
              <span class="ellipsis grow">Shared variables</span>
              <span class="count">{countOf(set.shared)}</span>
            </button>
            <div class="divider"></div>
            {#each orderedEnvs as env (env.name)}
              {@const color = envColor(meta[env.name]?.color)}
              <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
              <div class="env" class:selected={selected === env.name} onclick={() => (selected = env.name)} ondblclick={() => renameEnv(env.name)} onkeydown={(e) => envRowKeydown(e, env.name)} data-env={env.name} role="button" tabindex="0"
                draggable="true"
                class:drop-before={dropAt?.name === env.name && dropAt.where === "before"}
                class:drop-after={dropAt?.name === env.name && dropAt.where === "after"}
                ondragstart={(e) => {
                  e.dataTransfer?.setData(ENV_DRAG, env.name);
                  if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
                  dragging = env.name;
                }}
                ondragenter={(e) => envDragOver(e, env.name)}
                ondragover={(e) => envDragOver(e, env.name)}
                ondragleave={(e) => envDragLeave(e, env.name)}
                ondrop={envDrop}
                ondragend={endEnvDrag}>
                <span class="env-icon" style:color={color ? envColorShade(color, app.effectiveTheme) : null}><Icon name="layers" size={14} /></span>
                <span class="ellipsis grow">{env.name}</span>
                {#if meta[env.name]?.production}<span class="protected" role="img" aria-label="Protected" use:tooltip={PROTECTED_TIP}><Icon name="shield-alert" size={14} /></span>{/if}
                {#if activeEnv === env.name}<Badge tone="success">Active</Badge>{/if}
                <span class="count">{countOf(env.variables)}</span>
              </div>
            {:else}
              <div class="none muted">No environments yet.<br /><button class="link" onclick={addEnv}>Create one</button></div>
            {/each}
          </div>
        </aside>

        <section class="main">
          <div class="main-head">
            <div class="title">
              {#if selected === SHARED}
                <strong>Shared variables</strong>
                <span class="muted">Available in every environment (<span class="mono">$shared</span>)</span>
              {:else}
                <div class="name">
                  <strong class="ellipsis">{selected}</strong>
                  {#if meta[selected]?.production}
                    <span class="protected" role="img" aria-label="Protected" use:tooltip={PROTECTED_TIP}><Icon name="shield-alert" size={16} /></span>
                  {/if}
                </div>
              {/if}
            </div>
            <div class="spacer"></div>
            {#if selected !== SHARED}
              {@const inUse = activeEnv === selected && app.envName === selected}
              {@const name = selected}
              <button
                class="btn small"
                disabled={saving || inUse}
                onclick={() => useEnv(name)}
                use:tooltip={inUse ? "Requests are sent with this environment" : onDisk(name) ? "Send requests with this environment" : "Save environments and send requests with this one"}
              >
                <Icon name="check" size={13} />{inUse ? "Active" : onDisk(name) ? "Set active" : "Save & set active"}
              </button>
              <button
                bind:this={actionsButton}
                class="icon-btn"
                aria-label="Environment actions"
                aria-haspopup="menu"
                aria-expanded={menu.isOpenFrom(actionsButton)}
                use:tooltip={"Rename, Duplicate, Delete"}
                onclick={(e) => toggleActions(e, name)}
              >
                <Icon name="more" size={14} />
              </button>
            {/if}
            {#if selected === SHARED}
              {@render filterField()}
            {/if}
          </div>

          {#if selectedEnv}
            <div class="panes">
              <SegmentedControl options={paneOptions} value={showing} onchange={(v) => (pane = v)} label="Show" />
              {#if showing === "variables"}
                <div class="spacer"></div>
                {@render filterField()}
              {/if}
            </div>
          {/if}

          {@render secretsWarning()}

          {#if selectedEnv && showing === "settings"}
            {@const name = selectedEnv.name}
            <!-- Kept in HttpDesk's settings, not in the env files. -->
            <div class="settings">
              <section>
                <h3>Sending</h3>
                <ChoiceCards
                  label="Sending"
                  options={sendingOptions}
                  value={meta[name]?.production ? "protected" : "standard"}
                  onchange={(v) => setMeta(name, { production: v === "protected" })}
                />
              </section>
              <section>
                <h3>Color</h3>
                <ColorSwatches value={envColor(meta[name]?.color)} onchange={(color) => setMeta(name, { color })} theme={app.effectiveTheme} />
                <span class="hint muted">Tints the environment picker in the top bar.</span>
              </section>
              <p class="hint muted local"><Icon name="info" size={13} />These settings are only on this computer.</p>
            </div>
          {/if}

          {#if selectedEnv && showing === "auth"}
            {#key selectedEnv}
              <AuthConfigurations
                bind:this={authPane}
                bind:environment={() => selectedEnv, () => {}}
                bind:set
                bind:create={createAuth}
                {variables}
                {filePrefix}
                rename={renameAuthConfiguration}
                first={renamedAuth}
                fresh={freshAuth}
                {attempted}
                edited={filesDirty}
              />
            {/key}
          {/if}
          <div class="vars" hidden={showing !== "variables"}>
            <KeyValueGrid
              bind:this={grid}
              bind:items={() => vars, setVars}
              columns={[{ id: "name", width: "34%" }, valueColumn, lockColumn, "delete"]}
              blank={blankVar}
              label="Variables"
              visible={matches}
              bulkEdit={false}
              namePlaceholder="Variable"
              rowActions={(row) => rowActions(row.name.trim())}
            />
          </div>
        </section>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    {#if problems.length}
      <!-- Save refused: what to fix, in the hint's place, until it is fixed. -->
      <span class="hint save-problems" role="alert"><Icon name="alert" size={13} />{saveProblemsText(problems)}</span>
    {:else}
      <span class="hint muted">
        Saved to <span class="mono">{filePrefix}http-client.env.json</span> (shared) and <span class="mono">{filePrefix}http-client.private.env.json</span> (secrets)
      </span>
    {/if}
    <div class="spacer"></div>
    <button class="btn" onclick={requestClose}>Cancel</button>
    <button class="btn primary" disabled={saving || !dirty} onclick={save}>{saving ? "Saving…" : "Save"}</button>
  {/snippet}
</Modal>

<style>
  .frame {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .view-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--border);
  }
  .view-bar :global(.env-folder) {
    min-width: 150px;
    max-width: 240px;
  }
  .matrix-pane {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .layout {
    display: flex;
    flex: 1;
    min-height: 0;
  }
  aside {
    width: 220px;
    flex: none;
    border-right: 1px solid var(--border);
    background: var(--panel-2);
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .side-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 8px 6px 12px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    font-weight: 600;
  }
  .list {
    overflow: auto;
    padding: 0 6px 8px;
    flex: 1;
  }
  .env {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 6px 8px;
    border: none;
    background: none;
    border-radius: 5px;
    color: var(--text-2);
    text-align: left;
    cursor: pointer;
  }
  /* Drag to reorder: a line where the dragged row will drop, as in the Explorer. */
  .env.drop-before,
  .env.drop-after {
    position: relative;
  }
  .env.drop-before::before,
  .env.drop-after::after {
    content: "";
    position: absolute;
    left: 4px;
    right: 4px;
    height: 2px;
    border-radius: 1px;
    background: var(--accent);
    pointer-events: none;
  }
  .env.drop-before::before {
    top: -1px;
  }
  .env.drop-after::after {
    bottom: -1px;
  }
  .env:hover {
    background: var(--hover);
  }
  .env.selected {
    background: var(--accent-soft);
    color: var(--text);
  }
  .env :global(svg) {
    color: var(--muted);
    flex: none;
  }
  /* Shows the environment's colour, when it has one. */
  .env-icon {
    display: flex;
    flex: none;
    color: var(--muted);
  }
  .env .env-icon :global(svg) {
    color: inherit;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .name {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  /* A Protected environment's shield, by its name here and in the list. */
  .protected {
    display: flex;
    flex: none;
  }
  .env .protected :global(svg),
  .protected :global(svg) {
    color: var(--danger);
  }
  .settings {
    flex: 1;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
    padding: var(--space-4) 14px;
  }
  .settings section {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .settings h3 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
  }
  .settings .local {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    padding-top: var(--space-3);
    border-top: 1px solid var(--border);
    max-width: 560px;
  }
  .panes {
    display: flex;
    align-items: center;
    padding: 8px 14px;
    border-bottom: 1px solid var(--border);
  }
  .save-problems {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    color: var(--danger);
    min-width: 0;
  }
  .save-problems :global(svg) {
    flex: none;
  }
  .vars[hidden] {
    display: none;
  }
  .count {
    font-size: 11px;
    color: var(--faint);
  }
  .divider {
    height: 1px;
    background: var(--border);
    margin: 6px 4px;
  }
  .none {
    padding: 14px 10px;
    font-size: 12px;
    line-height: 1.7;
  }
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .main-head {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 10px 14px;
    border-bottom: 1px solid var(--border);
  }
  .title {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .title .muted {
    font-size: 11.5px;
  }
  .filter {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-left: 6px;
    color: var(--muted);
  }
  .filter .input {
    height: 26px;
    width: 160px;
  }
  .danger-hover:hover {
    color: var(--danger);
  }
  .vars {
    flex: 1;
    overflow: auto;
    padding: 10px 14px 14px;
  }
  .reveal,
  .lock {
    align-self: center;
    flex: none;
    width: 24px;
    height: 24px;
  }
  .reveal {
    margin-right: 4px;
  }
  .lock {
    margin: 0 auto;
  }
  .hint {
    font-size: 11.5px;
  }
</style>

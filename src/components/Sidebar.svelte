<script module lang="ts">
  /** The Explorer row last focused (`rowId`), kept while the Explorer isn't shown
   *  (the History view in its place), for Focus Explorer to go back to. */
  let lastRow: string | null = null;
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { app } from "../lib/store.svelte";
  import { usageRows } from "../lib/usages";
  import { runCommand, shortcutHint } from "../lib/commands";
  import { currentOS, matchesShortcut, plainEnter } from "../lib/platform";
  import { errorMessage } from "../lib/api";
  import { basename } from "../lib/http";
  import { carries, DRAGGED_ROWS, droppedRows } from "../lib/treeDrag";
  import type { SearchHit } from "../lib/types";
  import TreeItem from "./TreeItem.svelte";
  import Badge from "./Badge.svelte";
  import Icon from "./Icon.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import { menu } from "../lib/menu.svelte";
  import { focusList, rovingList } from "../lib/rovingList";
  import SegmentedControl, { type SegmentedOption } from "./SegmentedControl.svelte";
  import WorkspaceHistory from "./WorkspaceHistory.svelte";
  import type { ExplorerRow, SidebarView } from "../lib/store.svelte";
  import { textFieldAttrs } from "../lib/textField";
  import { handFocusOver } from "../lib/modal.svelte";

  // Each hints the command that shows it and focuses its list.
  const VIEWS: SegmentedOption<SidebarView>[] = [
    { value: "explorer", label: "Explorer", tooltip: `Explorer (${shortcutHint("focus-explorer")})` },
    { value: "history", label: "History", tooltip: `History (${shortcutHint("focus-history")})` },
  ];

  let query = $state("");
  let hits = $state<SearchHit[]>([]);
  /** Index of the result Enter opens; Up/Down move it. */
  let selected = $state(0);
  let searching = $state(false);
  let searchInput: HTMLInputElement | undefined = $state();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;

  // Each ask once, even when the box only appears later (the sidebar shown, or the
  // Explorer view picked, for it), and not again when the Explorer comes back.
  $effect(() => {
    if (app.searchFocusWanted && searchInput) {
      app.searchFocusWanted = false;
      searchInput.focus();
    }
  });

  // Find usages takes the place of search results.
  $effect(() => {
    if (app.usages) untrack(() => (query = ""));
  });

  $effect(() => {
    const q = query.trim();
    clearTimeout(timer);
    const run = ++seq;
    if (!q) {
      hits = [];
      searching = false;
      return;
    }
    searching = true;
    timer = setTimeout(async () => {
      try {
        const found = await app.searchRequests(q);
        if (run !== seq) return; // a newer query is on its way
        hits = found;
        selected = 0;
      } catch (e) {
        app.toast("error", errorMessage(e));
      } finally {
        if (run === seq) searching = false;
      }
    }, 150);
  });

  $effect(() => {
    if (hits.length) document.getElementById(`search-hit-${selected}`)?.scrollIntoView({ block: "nearest" });
  });

  let newButton: HTMLButtonElement | undefined = $state();
  function newMenu(e: MouseEvent) {
    if (menu.isOpenFrom(newButton)) return menu.close(false);
    menu.show(
      e,
      [
        { label: "New .http file", icon: "plus", action: () => app.createFile(app.root!) },
        { label: "New folder", icon: "folder", action: () => app.createFolder(app.root!) },
        { separator: true },
        { label: "Import OpenAPI…", icon: "import", action: () => (app.modal = "openapi") },
      ],
      { anchor: newButton, align: "end", label: "New" },
    );
  }

  function collapseAll() {
    app.collapseAll();
  }

  function onSearchKey(e: KeyboardEvent) {
    if (e.key === "Escape") query = "";
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length) selected = Math.max(0, Math.min(hits.length - 1, selected + (e.key === "ArrowDown" ? 1 : -1)));
    } else if (plainEnter(e) && hits[selected]) app.openSearchHit(hits[selected]);
  }

  let rootDrop = $state(false);

  // Explorer keyboard: one row is in the Tab order at a time (the last one
  // focused, else the active request, else the first), and the arrow keys move
  // between rows. TreeItem renders rows with tabindex -1; this sets the one at 0.
  let treeEl: HTMLDivElement | undefined = $state();
  let usagesEl: HTMLElement | undefined = $state();
  let closeUsages: HTMLButtonElement | undefined = $state();
  const rows = () => [...(treeEl?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])];
  const level = (row: HTMLElement | undefined) => Number(row?.getAttribute("aria-level") ?? 0);
  const isRow = (t: EventTarget | null): t is HTMLElement => t instanceof HTMLElement && t.getAttribute("role") === "treeitem";

  function makeCurrent(row: HTMLElement) {
    for (const r of rows()) r.tabIndex = r === row ? 0 : -1;
  }

  /** What identifies a row across the tree being rebuilt: its request, else its path. */
  const rowId = (row: HTMLElement) => (row.dataset.key ? `${row.dataset.file}#${row.dataset.key}` : (row.dataset.path ?? ""));

  /**
   * Focus Explorer: the row last focused, else the Tab stop (the open request's row,
   * else the first), else the empty tree. A search or Find usages in the tree's place
   * takes focus instead: the search box, or the usages list's Tab stop (its Close
   * button while there are none). False while there's nothing to focus yet (the tree
   * still loading).
   */
  function focusExplorer(): boolean {
    if (query.trim() && searchInput) {
      searchInput.focus();
      return true;
    }
    if (usagesEl) {
      if (!focusList(usagesEl)) closeUsages?.focus();
      return true;
    }
    if (!treeEl) return false;
    const all = rows();
    (all.find((r) => rowId(r) === lastRow) ?? all.find((r) => r.tabIndex === 0) ?? treeEl.querySelector<HTMLElement>('[role="treeitem"].active') ?? all[0] ?? treeEl).focus();
    return true;
  }

  // Each ask once, when the Explorer is on screen (the sidebar shown, the tree listed).
  $effect(() => {
    if (!app.explorerFocusWanted || !app.sidebarShown || app.sidebarView !== "explorer") return;
    // Again as the tree, search results or usages come and go, until one takes focus.
    void [treeEl, usagesEl, searchInput, query];
    if (untrack(focusExplorer)) app.explorerFocusWanted = false;
  });

  $effect(() => {
    const el = treeEl;
    if (!el) return;
    const ensureCurrent = () => {
      const all = rows();
      if (all.length && !all.some((r) => r.tabIndex === 0)) makeCurrent(el.querySelector<HTMLElement>('[role="treeitem"].active') ?? all[0]);
    };
    ensureCurrent();
    const observer = new MutationObserver(ensureCurrent);
    observer.observe(el, { childList: true, subtree: true });
    return () => observer.disconnect();
  });

  // After a Delete or an Alt+Up/Down: the row the store names (a neighbour of those
  // deleted, the request moved) takes focus.
  $effect(() => {
    const wanted = app.explorerRowWanted;
    if (!wanted || !treeEl) return;
    void app.tree;
    untrack(() => {
      app.explorerRowWanted = null;
      const row = rows().find((r) => {
        const shown = rowOf(r);
        return shown?.path === wanted.path && shown.key === wanted.key;
      });
      if (!row) return;
      makeCurrent(row);
      lastRow = rowId(row);
      row.focus();
    });
  });

  // Show all files turned off: a file shown only under it, focused or last focused, is
  // about to go, so the folder the store names (`folderReplacingShownFile`) takes its place
  // in the Tab order, for Focus Explorer and for a modal opened from it (at the
  // workspace's root, the usual Tab stop does).
  let hadAllFiles = app.showAllFiles;
  $effect(() => {
    const on = app.showAllFiles;
    if (hadAllFiles && !on) untrack(leaveShownFileRow);
    hadAllFiles = on;
  });

  /** Where the row would go with Show all files off (`folderReplacingShownFile`); undefined when it stays. */
  const replacingFolder = (row: HTMLElement) => (row.dataset.key || !row.dataset.path ? undefined : app.folderReplacingShownFile(row.dataset.path));

  function leaveShownFileRow() {
    const all = rows();
    const row = all.find((r) => rowId(r) === lastRow);
    const folderPath = row && replacingFolder(row);
    if (!row || folderPath === undefined) return;
    const folder = folderPath === null ? undefined : all.find((r) => r.dataset.path === folderPath);
    lastRow = folder ? rowId(folder) : null;
    const standIn = folder ?? all.find((r) => replacingFolder(r) === undefined);
    if (standIn) makeCurrent(standIn);
    handFocusOver(row, () => app.focusSidebar("explorer"));
    if (document.activeElement === row) standIn?.focus();
  }

  /** The request a row shows, if it's a request row. */
  const requestOf = (row: HTMLElement | undefined) =>
    row?.dataset.file && row.dataset.key ? { path: row.dataset.file, key: row.dataset.key } : undefined;

  /** The Explorer row a row element shows: its request, else its folder or file. */
  const rowOf = (row: HTMLElement): ExplorerRow | undefined => requestOf(row) ?? (row.dataset.path ? { path: row.dataset.path } : undefined);

  /** What was typed for type-ahead, and when it was last typed to. */
  let typed = "";
  let typedAt = 0;
  /** How long a pause starts type-ahead afresh, in ms. */
  const TYPE_AHEAD_PAUSE = 700;

  /** A printable key with no modifier other than Shift; a Space only once something was typed. */
  const typeAheadKey = (e: KeyboardEvent) =>
    e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key !== " " || (typed !== "" && Date.now() - typedAt < TYPE_AHEAD_PAUSE));

  /**
   * Type-ahead: the row whose name starts with what was typed (case-insensitive),
   * from the focused row on (it included, so typing more of its name keeps it), wrapping
   * around. A pause starts afresh, and then the search starts below the focused row.
   */
  function typeAhead(all: HTMLElement[], i: number, key: string): HTMLElement | undefined {
    const now = Date.now();
    const fresh = now - typedAt >= TYPE_AHEAD_PAUSE;
    typed = (fresh ? "" : typed) + key.toLowerCase();
    typedAt = now;
    const start = fresh ? i + 1 : i;
    const order = [...all.slice(start), ...all.slice(0, start)];
    return order.find((r) => (r.querySelector(".label")?.textContent ?? "").trim().toLowerCase().startsWith(typed));
  }

  /** Delete's key on a row: ⌘⌫ on macOS (plain Backspace does nothing), Delete elsewhere. */
  const deleteKey = (e: KeyboardEvent) => matchesShortcut(e, currentOS() === "mac" ? { key: "Backspace", mod: true } : { key: "Delete" });

  /**
   * Up/Down/Home/End move; Right expands, then enters; Left collapses, then goes to the
   * parent. On a row of any kind, Space toggles it in the selection and Shift+Up/Down
   * extend the selection; Escape goes back to just the open request; Delete (⌘⌫ on
   * macOS) deletes the selection, else the row. Typing a name moves to it (type-ahead).
   * On a request row, Alt+Up/Down move the request itself (`stepRequests`).
   * ⌘Z (Ctrl+Z off macOS) is the command registry's Undo (commands.ts).
   */
  function onTreeKey(e: KeyboardEvent) {
    const row = e.target;
    if (!isRow(row)) return;
    const all = rows();
    const i = all.indexOf(row);
    const expanded = row.getAttribute("aria-expanded");
    const path = row.dataset.path;
    const current = rowOf(row);
    const request = requestOf(row);
    let to: HTMLElement | undefined;
    if (e.key === " " && current && !typeAheadKey(e)) {
      app.selectRow(current, "toggle");
    } else if (e.key === "Escape" && (app.treeSelection.length || app.selectedPath !== null)) {
      app.clearTreeSelection();
    } else if (current && deleteKey(e)) {
      void app.deleteRows(app.treeSelection.length ? app.selectedRows : app.actingRows(current));
    } else if (request && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      void app.stepRequests(request, e.key === "ArrowDown" ? 1 : -1);
    } else if (e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      to = all[i + (e.key === "ArrowDown" ? 1 : -1)];
      const next = to && rowOf(to);
      if (next) app.selectRow(next, "range", current);
    } else if (e.key === "ArrowDown") to = all[i + 1];
    else if (e.key === "ArrowUp") to = all[i - 1];
    else if (e.key === "Home") to = all[0];
    else if (e.key === "End") to = all[all.length - 1];
    else if (e.key === "ArrowRight") {
      if (expanded === "false" && path) app.expanded[path] = true;
      else if (expanded === "true" && level(all[i + 1]) > level(row)) to = all[i + 1];
    } else if (e.key === "ArrowLeft") {
      if (expanded === "true" && path) app.collapse(path);
      else to = all.slice(0, i).reverse().find((r) => level(r) === level(row) - 1);
    } else if (typeAheadKey(e)) {
      to = typeAhead(all, i, e.key);
    } else return;
    e.preventDefault();
    to?.focus();
  }
</script>

<div class="sidebar">
  <!-- As tall as the tab bar beside it, with the same divider below, so the two rows'
       controls share a centre line. -->
  <div class="head">
    <div class="views"><SegmentedControl label="Sidebar" options={VIEWS} value={app.sidebarView} onchange={(v) => (app.sidebarView = v)} /></div>
    <button
      class="icon-btn"
      aria-label="Collapse sidebar"
      use:tooltip={`Collapse sidebar (${shortcutHint("toggle-sidebar")})`}
      onclick={() => runCommand("toggle-sidebar")}><Icon name="sidebar-collapse" /></button
    >
  </div>

  {#if app.sidebarView === "history"}
    <WorkspaceHistory />
  {:else}
  <div class="search-row">
    <div class="search">
      <Icon name="search" size={13} />
      <input
        {...textFieldAttrs}
        bind:this={searchInput}
        bind:value={query}
        placeholder="Search requests"
        onkeydown={onSearchKey}
        role="combobox"
        aria-expanded={!!query.trim() && hits.length > 0}
        aria-controls="search-results"
        aria-activedescendant={hits.length ? `search-hit-${selected}` : undefined}
      />
      {#if query}<button class="icon-btn" aria-label="Clear search" use:tooltip onclick={() => (query = "")}><Icon name="x" size={12} /></button>{/if}
    </div>
    <button
      bind:this={newButton}
      class="icon-btn new"
      aria-label="New"
      aria-haspopup="menu"
      aria-expanded={menu.isOpenFrom(newButton)}
      use:tooltip={"New .http file, folder or OpenAPI import"}
      onclick={newMenu}><Icon name="plus" /></button
    >
  </div>

  <div class="scroll">
    {#if query.trim()}
      {#if !hits.length && !searching}
        <div class="none muted">No requests match “{query}”.</div>
      {/if}
      <div id="search-results" role="listbox" aria-label="Search results">
        {#each hits as h, i (h.path + h.index)}
          <button
            id="search-hit-{i}"
            class="hit"
            class:selected={i === selected}
            role="option"
            aria-selected={i === selected}
            tabindex="-1"
            onclick={() => app.openSearchHit(h)}
          >
            <Badge method={h.method} />
            <span class="hit-text">
              <span class="ellipsis">{h.name}</span>
              <span class="file ellipsis">{basename(h.path)} · {h.url}</span>
            </span>
          </button>
        {/each}
      </div>
    {:else if app.usages}
      {@const rows = app.usages.usages && usageRows(app.usages.usages, app.root ?? "")}
      <section class="usages" bind:this={usagesEl} aria-label="Usages of {app.usages.name}">
        <div class="usages-head">
          <span class="usages-title ellipsis">Usages of <code>{`{{${app.usages.name}}}`}</code></span>
          <button class="icon-btn" bind:this={closeUsages} aria-label="Close usages" use:tooltip onclick={() => app.closeUsages()}><Icon name="x" size={12} /></button>
        </div>
        {#if !rows}
          <div class="none muted">Searching…</div>
        {:else if !rows.length}
          <div class="none muted">Nothing in the workspace uses <code>{`{{${app.usages.name}}}`}</code>.</div>
        {:else}
          <div class="usages-count muted">{rows.length} {rows.length === 1 ? "place" : "places"}</div>
          <!-- One Tab stop, the arrow keys move (rovingList); Enter clicks the row. -->
          <div role="list" aria-label="Usages" use:rovingList>
            {#each rows as row (row.key)}
              <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
              <div role="listitem" tabindex="-1" class="list-row hit usage" class:disabled={row.disabled} onclick={() => app.openUsage(row.usage)}>
                {#if row.method}<Badge method={row.method} />{:else}<span class="usage-icon"><Icon name={row.usage.kind === "environment" ? "globe" : "code"} size={13} /></span>{/if}
                <span class="hit-text">
                  <span class="ellipsis">{row.title}</span>
                  <span class="file ellipsis">{row.where}{row.disabled ? " · disabled" : ""}</span>
                </span>
              </div>
            {/each}
          </div>
        {/if}
      </section>
    {:else if app.tree}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="tree"
        bind:this={treeEl}
        role="tree"
        aria-label="Explorer"
        data-explorer
        aria-multiselectable="true"
        tabindex="-1"
        onkeydown={onTreeKey}
        onfocusin={(e) => {
          if (!isRow(e.target)) return;
          makeCurrent(e.target);
          lastRow = rowId(e.target);
        }}
        class:drop={rootDrop}
        ondragover={(e) => {
          if (e.target === e.currentTarget && carries(e, DRAGGED_ROWS)) {
            e.preventDefault();
            rootDrop = true;
          }
        }}
        ondragleave={() => (rootDrop = false)}
        ondrop={(e) => {
          rootDrop = false;
          const rows = droppedRows(e);
          if (rows && e.target === e.currentTarget) app.moveRows(rows, app.root!);
        }}
      >
        {#each app.tree.children ?? [] as node (node.path)}
          <TreeItem {node} depth={0} />
        {/each}
        {#if app.tree.truncated}
          <div class="left-out muted">Some files aren't shown</div>
        {/if}
        {#if !app.tree.children?.length}
          <div class="none muted">
            No .http files yet.<br />
            <button class="link" onclick={() => app.createFile(app.root!)}>Create one</button> or
            <button class="link" onclick={() => (app.modal = "openapi")}>import OpenAPI</button>.
          </div>
        {/if}
      </div>
    {/if}
  </div>

  <!-- How the tree is shown: under it, so the header keeps to the view switch. -->
  <div class="foot">
    <button class="btn small ghost" use:tooltip={"Collapse all folders"} onclick={collapseAll}><Icon name="fold" size={14} />Collapse all</button>
    <button
      class="btn small ghost"
      class:on={app.showAllFiles}
      aria-label="Show all files"
      aria-pressed={app.showAllFiles}
      use:tooltip={app.showAllFiles ? "Show all files: on, so other files are listed too" : "Show all files: off, so only request files are listed"}
      onclick={() => void app.setShowAllFiles(!app.showAllFiles)}><Icon name="explorer" size={14} />All files</button
    >
  </div>
  {/if}
</div>

<style>
  .sidebar {
    height: 100%;
    display: flex;
    flex-direction: column;
  }
  /* The tab bar's height and divider (TabBar.svelte), so the view switch and Collapse
     sidebar centre on the same line as the tabs and its New request button (6 px down
     from the row's top there, as here with the 1 px above). */
  .head {
    height: 38px;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    padding: 1px 6px 0 8px;
    border-bottom: 1px solid var(--border);
  }
  .views {
    flex: none;
  }
  .search-row {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 8px 10px;
  }
  /* As tall as the search field beside it, framed like it. */
  .new {
    width: 28px;
    height: 28px;
    border: 1px solid var(--border);
    background: var(--panel-2);
    color: var(--text);
  }
  .new[aria-expanded="true"] {
    background: var(--hover);
  }
  .foot {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: var(--bottom-strip-h);
    padding: 0 6px;
    border-top: 1px solid var(--border);
  }
  .foot .btn {
    color: var(--muted);
    padding: 0 6px;
  }
  .foot .btn:hover {
    color: var(--text);
  }
  .foot .btn.on {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .search {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 4px 0 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--panel-2);
    color: var(--muted);
  }
  .search:focus-within {
    border-color: var(--focus);
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: none;
    outline: none;
    background: none;
    font-size: 12.5px;
  }
  .search .icon-btn {
    width: 20px;
    height: 20px;
  }
  .scroll {
    flex: 1;
    overflow: auto;
    padding-bottom: 20px;
  }
  .tree {
    min-height: 100%;
  }
  .tree.drop {
    background: var(--accent-soft);
  }
  .left-out {
    padding: var(--space-1) var(--space-3);
    font-size: 12px;
  }
  .none {
    padding: 16px;
    line-height: 1.7;
    font-size: 12.5px;
  }
  .hit {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 5px 12px;
    border: none;
    background: none;
    text-align: left;
    cursor: pointer;
    color: var(--text);
  }
  .hit:hover {
    background: var(--hover);
  }
  .hit.selected {
    background: var(--accent-soft);
  }
  .hit-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .file {
    font-size: 11px;
    color: var(--muted);
  }
  .usages-head {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px 2px 14px;
  }
  .usages-title {
    flex: 1;
    min-width: 0;
    font-size: 12px;
    font-weight: 600;
  }
  .usages-head .icon-btn {
    width: 20px;
    height: 20px;
  }
  code {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .usages-count {
    padding: 0 14px 4px;
    font-size: 11px;
  }
  .usage-icon {
    display: inline-flex;
    justify-content: center;
    width: 38px;
    flex: none;
    color: var(--muted);
  }
  .usage.disabled .hit-text > :first-child {
    color: var(--muted);
  }
</style>

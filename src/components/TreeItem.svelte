<script lang="ts">
  import { revealItemInDir } from "@tauri-apps/plugin-opener";
  import { app, type DiscardScope, type ExplorerRow, type MultiEditScope } from "../lib/store.svelte";
  import { menu, type MenuItem } from "../lib/menu.svelte";
  import { discardChangesItem } from "../lib/discardMenu";
  import { currentOS, plainEnter } from "../lib/platform";
  import { basename, dirname, displayName, joinPath } from "../lib/http";
  import { api, errorMessage } from "../lib/api";
  import type { FileKind, TreeNode } from "../lib/types";
  import { fileKindOf } from "../lib/tree";
  import { DRAGGED_ROWS, draggedRows } from "../lib/treeDrag";
  import TreeItem from "./TreeItem.svelte";
  import Badge from "./Badge.svelte";
  import Icon from "./Icon.svelte";
  import TestMark from "./TestMark.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import { wording } from "../lib/platform";

  let { node, depth }: { node: TreeNode; depth: number } = $props();

  const isDir = $derived(node.kind === "dir");
  /** What the row is: a folder, or a file of one of the `FileKind`s. */
  const folderOrFileKind = $derived<"dir" | FileKind>(isDir ? "dir" : fileKindOf(node)!);
  const open = $derived(!!app.expanded[node.path]);
  const doc = $derived(app.docs[node.path]);
  const dirty = $derived(folderOrFileKind === "request" && app.isDocDirty(node.path));
  let dropping = $state(false);

  function toggle() {
    if (open) app.collapse(node.path);
    else app.expanded[node.path] = true;
  }

  // Load requests whenever a Request file is expanded (by click, import, new request, …).
  $effect(() => {
    if (open && folderOrFileKind === "request" && !app.docs[node.path]) app.loadDoc(node.path);
  });

  const reveal = () => revealItemInDir(node.path).catch((e) => app.toast("error", String(e)));

  /** Copy path / Copy relative path: the paths of the selection when the row (with `key`,
   *  a request) is in a selection of several rows, else the row's own path (a request's
   *  is its file's), absolute or relative to the workspace folder, as the menu opened. */
  const copyItems = (key?: string): MenuItem[] => {
    const rows = selectionWith(key) ?? [{ path: node.path }];
    return [
      { label: "Copy path", icon: "copy", action: () => void app.copyRowPaths(rows, false) },
      { label: "Copy relative path", icon: "copy", action: () => void app.copyRowPaths(rows, true) },
    ];
  };

  /** Open in Terminal: a new Terminal in this folder, or in this file's folder. */
  const openInTerminal = (): MenuItem => ({ label: "Open in Terminal", icon: "terminal", action: () => app.newTerminal(isDir ? node.path : dirname(node.path)) });

  /** How every folder and file menu ends: Rename, Reveal, then `extra` (all three left
   *  out in a selection of several rows), the Copy items and the danger group: `discard`
   *  (Discard changes, if offered) and Move to Trash, which deletes the Explorer selection
   *  when the row is in it. Danger items go together in the menu's last group
   *  (docs/controls.md). */
  const pathItems = (discard: MenuItem[], ...extra: MenuItem[]): MenuItem[] => [
    ...aloneOnly(selectionWith(), { label: "Rename…", icon: "edit", action: () => app.renamePath(node.path) }, { label: wording().reveal, icon: "reveal", action: reveal }, ...extra),
    { separator: true },
    ...copyItems(),
    { separator: true },
    ...discard,
    { label: wording().moveToTrash, icon: "trash", danger: true, action: () => app.deleteRows(app.actingRows({ path: node.path })) },
  ];

  /** Discard changes, offered only while there are unsaved edits to throw away (GLOSSARY).
   *  On a row of a selection of several rows, it acts on the whole selection, as the menu
   *  opened. */
  function discardItem(scope: Exclude<DiscardScope, { kind: "selection" }>): MenuItem[] {
    const key = scope.kind === "request" ? scope.key : undefined;
    const rows = app.isTreeSelected(scope.path, key) ? [...app.selectedRows] : [];
    return discardChangesItem(rows.length > 1 ? { kind: "selection", rows } : scope);
  }

  /** The Explorer selection as the menu opens, when this row (with `key`, a request) is
   *  in it along with other rows: then Run selection and the Multi-request edits act on
   *  it. Else they act on the row alone. */
  const selectionWith = (key?: string): ExplorerRow[] | null =>
    app.isTreeSelected(node.path, key) && app.selectedRows.length > 1 ? [...app.selectedRows] : null;
  /** `items` when the menu acts on the row alone; none when it opened on a row of a
   *  selection of several rows (`rows`, from `selectionWith`), where only actions on the
   *  whole selection are offered. */
  const aloneOnly = (rows: ExplorerRow[] | null, ...items: MenuItem[]): MenuItem[] => (rows ? [] : items);
  /** `items` without the separators that leaving items out strands: at either end, or
   *  next to another separator. */
  const tidy = (items: MenuItem[]): MenuItem[] =>
    items.filter((item, i) => !item.separator || (i > 0 && !items[i - 1].separator && items.slice(i + 1).some((next) => !next.separator)));
  const runSelectionItem = (): MenuItem => ({ label: "Run selection", icon: "send", disabled: app.running, action: () => app.runSelection() });
  /** Save on a selection of several rows: every unsaved Request file it covers, greyed
   *  out while there's none. */
  const saveSelectionItem = (rows: ExplorerRow[]): MenuItem => ({ label: "Save", icon: "save", disabled: !app.canSaveRows(rows), action: () => app.saveRows(rows) });
  /** Set authorization… and Set header… on the requests `rows` stands for (a selection),
   *  or on `own`, the row's scope. */
  const multiEditItems = (own: MultiEditScope, rows: ExplorerRow[] | null): MenuItem[] => {
    const scope = async (): Promise<MultiEditScope> => (rows ? { kind: "selection", requests: await app.selectionRequests(rows) } : own);
    return [
      { label: "Set authorization…", icon: "lock", action: async () => void app.setAuthorization(await scope()) },
      { label: "Set header…", icon: "rows", action: async () => void app.setHeader(await scope()) },
    ];
  };

  const dirMenu = (): MenuItem[] => {
    const rows = selectionWith();
    return tidy([
      ...aloneOnly(
        rows,
        { label: "New .http file", icon: "plus", action: () => app.createFile(node.path) },
        { label: "New folder", icon: "folder", action: () => app.createFolder(node.path) },
        { label: "Run folder", icon: "send", disabled: app.running, action: () => app.runFolder(node.path) },
      ),
      ...(rows ? [runSelectionItem(), saveSelectionItem(rows)] : []),
      { separator: true },
      ...multiEditItems({ kind: "folder", path: node.path }, rows),
      ...(node.openapiImport ? [{ separator: true }, ...aloneOnly(rows, { label: "Update import…", icon: "import", action: () => app.updateImport(node.path) })] : []),
      { separator: true },
      ...pathItems(discardItem({ kind: "folder", path: node.path }), openInTerminal()),
    ]);
  };
  const requestFileMenu = (): MenuItem[] => {
    const rows = selectionWith();
    return tidy([
      ...aloneOnly(
        rows,
        { label: "New request", icon: "plus", action: () => app.addRequest(node.path) },
        { label: "Run file", icon: "send", disabled: app.running, action: () => app.runFile(node.path) },
      ),
      ...(rows ? [runSelectionItem()] : []),
      ...aloneOnly(rows, { label: "View file as text", icon: "code", action: () => app.openFileView(node.path, {}, { preview: true }) }),
      rows ? saveSelectionItem(rows) : { label: "Save", icon: "save", disabled: !dirty, action: () => app.save(node.path) },
      { separator: true },
      ...multiEditItems({ kind: "file", path: node.path }, rows),
      { separator: true },
      ...pathItems(discardItem({ kind: "file", path: node.path }), openInTerminal()),
    ]);
  };
  /** Open in default app: the shell opens the file in the app the OS opens it with. Offered
   *  only on an other file the tree says the OS wouldn't run (`runsAsProgram: false`). */
  const openInDefaultApp = (): MenuItem[] =>
    node.runsAsProgram === false
      ? [{ label: "Open in default app", icon: "reveal", action: () => api.openInDefaultApp(node.path).catch((e) => app.toast("error", errorMessage(e))) }]
      : [];
  /** The menu of a file shown only under Show all files (an environment file or other
   *  file): the file actions, and no Open in Terminal. */
  const shownFileMenu = (): MenuItem[] => tidy([...aloneOnly(selectionWith(), ...openInDefaultApp()), ...pathItems([])]);

  /**
   * What each kind of row looks like and does: the one place a kind's icon, context menu
   * and activation (a double-click or Enter) are decided. A click expands an `expandable`
   * row and selects any other. `muted` rows are files that are only listed (Show all
   * files), not part of the collection.
   */
  type RowBehaviour = { icon: () => string; expandable: boolean; muted: boolean; menu: () => MenuItem[]; activate: () => void };
  const behaviourByKind: Record<"dir" | FileKind, RowBehaviour> = {
    dir: { icon: () => (open ? "folder-open" : "folder"), expandable: true, muted: false, menu: dirMenu, activate: toggle },
    request: { icon: () => "file", expandable: true, muted: false, menu: requestFileMenu, activate: toggle },
    // Opens the Environment editor on the file's folder, as environments' globe says.
    environment: { icon: () => "globe", expandable: false, muted: true, menu: shownFileMenu, activate: () => app.openEnvironmentFile(node.path) },
    // Opens nothing: no tab, not even a Preview tab.
    other: { icon: () => "file", expandable: false, muted: true, menu: shownFileMenu, activate: () => {} },
  };
  const behaviour = $derived(behaviourByKind[folderOrFileKind]);
  const selected = $derived(app.isTreeSelected(node.path));

  /** ⌘-click (Ctrl-click off macOS) toggles the row in the Explorer selection and
   *  Shift-click selects a range, neither expanding it. A plain click drops the selection
   *  and expands or collapses an expandable row, or selects any other. */
  function click(e: MouseEvent) {
    if (toggling(e)) app.selectRow({ path: node.path }, "toggle");
    else if (e.shiftKey) app.selectRow({ path: node.path }, "range");
    else if (behaviour.expandable) {
      app.selectRow({ path: node.path }, "only");
      toggle();
    } else app.selectPath(node.path);
  }

  function contextMenu(e: MouseEvent) {
    menu.show(e, behaviour.menu());
  }

  /**
   * Opens the request, which becomes the explorer's selection: in the Preview tab (a
   * click, Enter), or kept (a double-click). While its file's file view is active, shows
   * it there instead.
   */
  function openRequest(key: string, preview = true) {
    app.selectRow({ path: node.path, key }, "only");
    if (app.activeTab?.kind === "file" && app.activeTab.path === node.path) app.openFileView(node.path, { key }, { preview });
    else app.openRequest(node.path, { key }, { preview });
  }

  /** ⌘ held (Ctrl off macOS): the click toggles the row in the selection. */
  const toggling = (e: MouseEvent) => (currentOS() === "mac" ? e.metaKey : e.ctrlKey);

  /** A double-click opens a kept tab: the Preview tab its first click opened, kept. */
  function doubleClickRequest(e: MouseEvent, key: string) {
    if (e.shiftKey || toggling(e)) return;
    openRequest(key, false);
  }

  /** ⌘-click (Ctrl-click off macOS) toggles the request in the selection and Shift-click
   *  selects a range, neither opening it; a plain click opens it. */
  function clickRequest(e: MouseEvent, key: string) {
    if (toggling(e)) app.selectRow({ path: node.path, key }, "toggle");
    else if (e.shiftKey) app.selectRow({ path: node.path, key }, "range");
    else openRequest(key);
  }

  function requestMenu(e: MouseEvent, key: string) {
    // A request that's part of the selection can run it (GLOSSARY "Run").
    const runSelection: MenuItem[] = app.isTreeSelected(node.path, key) ? [runSelectionItem()] : [];
    // A Multi-request edit takes the selection as the menu opened, when the request is in
    // it; else the request alone (a selection of one).
    const rows = selectionWith(key);
    const selectionEdits: MenuItem[] = [...multiEditItems({ kind: "selection", requests: [{ path: node.path, key }] }, rows), { separator: true }];
    menu.show(e, tidy([
      ...aloneOnly(rows, { label: "Open", icon: "send", action: () => app.openRequest(node.path, { key }, { preview: true }) }),
      ...runSelection,
      ...(rows ? [saveSelectionItem(rows)] : []),
      ...aloneOnly(rows, { label: "Rename…", icon: "edit", action: () => app.renameRequest(node.path, key) }),
      // Duplicate takes the Explorer selection when the request is in it, else the request alone.
      { label: "Duplicate", icon: "copy", action: () => app.duplicateRows(app.actingRows({ path: node.path, key })) },
      ...aloneOnly(rows, { label: "Ask agent about this request…", icon: "bot", action: () => app.askAgentAboutRequest(node.path, key) }),
      { separator: true },
      ...selectionEdits,
      ...copyItems(key),
      { separator: true },
      // The danger group, last (docs/controls.md): Discard changes, then Delete, which
      // takes the Explorer selection when the request is in it, else the request alone.
      ...discardItem({ kind: "request", path: node.path, key }),
      { label: "Delete", icon: "trash", danger: true, action: () => app.deleteRows(app.actingRows({ path: node.path, key })) },
    ]));
  }

  function onDrop(e: DragEvent) {
    dropping = false;
    const rows = draggedRows(e);
    if (!rows || !isDir) return;
    e.preventDefault();
    e.stopPropagation();
    app.moveRows(rows, node.path);
  }

  const pad = $derived(10 + depth * 14);
</script>

<!-- Rows start out of the Tab order; Sidebar's tree puts the current one back
     in (roving tabindex) and handles the arrow keys. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="row-item"
  class:dropping
  style:padding-left="{pad}px"
  draggable="true"
  class:selected
  class:muted={behaviour.muted}
  role="treeitem"
  aria-selected={selected}
  aria-expanded={behaviour.expandable ? open : undefined}
  aria-level={depth + 1}
  data-path={node.path}
  tabindex="-1"
  use:tooltip={{ text: node.path, slow: true }}
  onclick={click}
  ondblclick={(e) => !behaviour.expandable && !e.shiftKey && !toggling(e) && behaviour.activate()}
  onkeydown={(e) => plainEnter(e) && behaviour.activate()}
  oncontextmenu={contextMenu}
  ondragstart={(e) => e.dataTransfer?.setData(DRAGGED_ROWS, JSON.stringify(app.draggedRows({ path: node.path })))}
  ondragover={(e) => {
    if (isDir) {
      e.preventDefault();
      dropping = true;
    }
  }}
  ondragleave={() => (dropping = false)}
  ondrop={onDrop}
>
  <span class="chev">{#if behaviour.expandable}<Icon name={open ? "chevron-down" : "chevron-right"} size={12} />{/if}</span>
  <span class="ico" class:file={folderOrFileKind === "request"}><Icon name={behaviour.icon()} size={14} /></span>
  <span class="label ellipsis">{node.name}</span>
  {#if folderOrFileKind === "request"}
    <!-- The dot and the + share one slot, as a tab's dot and close button do (TabBar),
         the dot at its right edge (in line with the request rows' dots); hovering the
         row swaps the dot for the +, so the dot has no tooltip: it could never show. -->
    <span class="end">
      {#if dirty}<span class="dot" role="img" aria-label="Unsaved changes"></span>{/if}
      <button class="icon-btn add" aria-label="New request in this file" use:tooltip onclick={(e) => (e.stopPropagation(), app.addRequest(node.path))}>
        <Icon name="plus" size={14} />
      </button>
    </span>
  {/if}
</div>

{#if open && behaviour.expandable}
  {#if isDir}
    {#each node.children ?? [] as child (child.path)}
      <TreeItem node={child} depth={depth + 1} />
    {/each}
  {:else if doc}
    {#each doc.file.requests as req (req._key)}
      {@const active = app.activeTab?.kind === "request" && app.activeTab.path === node.path && app.activeTab.key === req._key}
      {@const selected = app.isTreeSelected(node.path, req._key!)}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="row-item req"
        data-testid="req-{displayName(req)}"
        data-file={node.path}
        data-key={req._key}
        class:active
        class:selected
        style:padding-left="{pad + 26}px"
        role="treeitem"
        aria-selected={selected}
        aria-level={depth + 2}
        tabindex="-1"
        onclick={(e) => clickRequest(e, req._key!)}
        ondblclick={(e) => doubleClickRequest(e, req._key!)}
        onkeydown={(e) => plainEnter(e) && openRequest(req._key!)}
        oncontextmenu={(e) => requestMenu(e, req._key!)}
      >
        <Badge method={req.method} />
        <span class="label ellipsis">{displayName(req)}</span>
        <TestMark requestKey={req._key!} />
        {#if app.isRequestDirty(node.path, req._key!)}<span class="dot"></span>{/if}
      </div>
    {:else}
      <div class="row-item empty" style:padding-left="{pad + 26}px">
        <button class="link" onclick={() => app.addRequest(node.path)}>Add a request</button>
      </div>
    {/each}
  {/if}
{/if}

<style>
  .row-item {
    display: flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding-right: 6px;
    cursor: pointer;
    color: var(--text-2);
    outline: none;
    border-left: 2px solid transparent;
  }
  .row-item:hover {
    background-image: linear-gradient(var(--row-hover), var(--row-hover));
    color: var(--text);
  }
  :global(:root[data-focus-marks]) .row-item:focus {
    outline: var(--focus-ring-row);
    outline-offset: var(--focus-ring-row-offset);
  }
  .row-item.selected {
    background-color: var(--accent-soft);
    color: var(--text);
  }
  .row-item.active {
    border-left-color: var(--accent);
    color: var(--text);
  }
  /* The ring beside the accent edge, not over it. */
  :global(:root[data-focus-marks]) .row-item.active:focus {
    outline: none;
    box-shadow: var(--focus-ring-row-inside);
  }
  /* A file that's only listed (Show all files): quieter than the collection's rows. */
  .row-item.muted,
  .row-item.muted:hover {
    color: var(--muted);
  }
  .row-item.dropping {
    background: var(--accent-soft);
    outline: 1px dashed var(--accent);
  }
  .row-item.empty {
    cursor: default;
    font-size: 12px;
  }
  .row-item.empty:hover {
    background-image: none;
  }
  .chev {
    width: 12px;
    display: inline-flex;
    color: var(--faint);
    flex: none;
  }
  .ico {
    display: inline-flex;
    color: var(--muted);
    flex: none;
  }
  .ico.file {
    color: var(--accent);
    opacity: 0.85;
  }
  .label {
    flex: 1;
    min-width: 0;
  }
  /* 8 px, as a tab's dot (TabBar): even, so its centre is on a whole pixel and the
     file row's + can centre on it exactly. */
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    flex: none;
  }
  .end {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    width: 20px;
    height: 20px;
    flex: none;
  }
  /* Centred on the dot (4 px in from the slot's right edge), not on the slot: it
     reaches 6 px into the row's right padding. Its 14 px icon sits a whole 3 px in,
     so it's drawn centred (an odd icon in it would be drawn a pixel off). */
  .add {
    position: absolute;
    top: 0;
    right: -6px;
    width: 20px;
    height: 20px;
    visibility: hidden;
  }
  .row-item:hover .add {
    visibility: visible;
  }
  .row-item:hover .end .dot {
    display: none;
  }
</style>

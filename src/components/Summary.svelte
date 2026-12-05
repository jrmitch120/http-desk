<script lang="ts" module>
  /** One row of a Summary: what happens to `count` things, and an option that changes it. */
  export interface SummaryRow {
    /** Stable key (the group: "set", "replace", a warned folder). */
    key: string;
    /** The things in the group ("2 requests"), shown bold at the row's start. */
    count: string;
    /** What happens to them, after the count ("have none, and get it"). */
    text: string;
    /** `muted` for what is left as it is; `warning` for a group warned about. */
    tone?: "muted" | "warning";
    /** Tooltip on the row's text: detail that doesn't fit one line (the requests' names). */
    detail?: string;
    /** A Checkbox at the row's end that decides whether the group is written. */
    option?: { label: string; checked: boolean; onchange: (on: boolean) => void };
  }
</script>

<script lang="ts">
  // What an edit will do, shown before it is written (docs/controls.md "Summary"): a
  // bordered card with a one-line heading (the total, announced as a status), a row per
  // group that isn't empty, each one line high with its option at its end, and below
  // them the files with their counts (FileCounts, flush). `rows` and `files.rows` keep
  // room for the most it can show, so what's around it never moves while the user
  // chooses (stable layout); the room is plain card, not an empty box. While `hidden`
  // (nothing can be worked out yet), the heading says why, centred in that room.
  import Checkbox from "./Checkbox.svelte";
  import FileCounts from "./FileCounts.svelte";
  import Icon from "./Icon.svelte";
  import { tooltip } from "../lib/popup/tooltip.svelte";

  interface Props {
    /** The total, or why there is none yet ("3 requests in 2 files will change."). */
    heading: string;
    /** `muted` while nothing will change or nothing can be worked out yet. */
    tone?: "muted";
    /** The groups to show (empty ones left out), hidden while `hidden`. */
    rows?: readonly SummaryRow[];
    /** Rows to keep room for: the most groups this edit can show. 0 sizes it to `rows`. */
    room?: number;
    /** The files that will change, below the rows; leave out where there is only one file. */
    files?: { files: readonly { path: string; detail: string }[]; label: string; rows?: number } | null;
    /** Shown in the files' room while there are none ("No file will change."). */
    noFiles?: string;
    /** Hides the rows and files (their room stays): nothing can be worked out yet. */
    hidden?: boolean;
    /** The Summary's accessible name. */
    label?: string;
    /** The rows' list's accessible name ("Requests"). */
    rowsLabel?: string;
  }
  let { heading, tone, rows = [], room = 0, files = null, noFiles = "", hidden = false, label = "Summary", rowsLabel = "Groups" }: Props = $props();
</script>

<section class="summary" class:waiting={hidden} aria-label={label}>
  <!-- While hidden, the heading says why, centred over the room kept below it (an empty state, not an empty box). -->
  <p class="heading" class:muted={tone === "muted"} role="status">{heading}</p>
  {#if hidden}<div class="heading-room"></div>{/if}
  {#if room || rows.length}
    <ul class="rows" class:hidden style:--room={room} aria-label={rowsLabel}>
      {#each rows as row (row.key)}
        <li class="row {row.tone ?? ''}">
          {#if row.tone === "warning"}<span class="mark"><Icon name="alert" size={14} /></span>{/if}
          <span class="what" use:tooltip={row.detail}><strong>{row.count}</strong> {row.text}</span>
          {#if row.option}
            <Checkbox class="option" checked={row.option.checked} onchange={row.option.onchange}>{row.option.label}</Checkbox>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#if files}
    <div class="files" class:hidden>
      <FileCounts files={files.files} label={files.label} rows={files.rows} flush />
      {#if !files.files.length && noFiles}<span class="no-files">{noFiles}</span>{/if}
    </div>
  {/if}
</section>

<style>
  .summary {
    --row: var(--control-h);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel-2);
    font-size: 13px;
    overflow: hidden;
  }
  .heading {
    margin: 0;
    padding: var(--space-2) var(--space-3);
    line-height: 20px;
    font-weight: 600;
  }
  .heading-room {
    height: calc(20px + 2 * var(--space-2));
  }
  .waiting {
    position: relative;
  }
  .waiting .heading {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    text-align: center;
  }
  .heading.muted {
    font-weight: 400;
    color: var(--muted);
  }
  .rows {
    list-style: none;
    margin: 0;
    padding: 0 var(--space-3) var(--space-2);
    box-sizing: content-box;
    min-height: calc(var(--room) * var(--row));
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    height: var(--row);
  }
  .what {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .row.muted .what {
    color: var(--muted);
  }
  .row.muted strong {
    font-weight: 500;
  }
  .mark {
    display: flex;
    flex: none;
    color: var(--warning);
  }
  .row :global(.option) {
    flex: none;
  }
  .files {
    position: relative;
    border-top: 1px solid var(--border);
    background: var(--panel);
  }
  .no-files {
    position: absolute;
    left: var(--space-3);
    top: var(--space-2);
    font-size: 12px;
    line-height: 23px;
    color: var(--muted);
  }
  .hidden {
    visibility: hidden;
  }
</style>

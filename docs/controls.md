# Controls

HttpDesk draws its own controls instead of using native form widgets, so every screen
looks and behaves the same in WebView2, WKWebView and WebKitGTK
([ADR-0002](adr/0002-owned-controls-over-native-widgets.md)). This page lists them: what
each one is for, its variants, and which one to pick. Build new screens from these. If
none fits, add a control here rather than styling a one-off in a screen.

Components live in `src/components/`, actions in `src/lib/popup/`. The props below are
the ones that matter when choosing; each component's `Props` interface has the rest.

## The rule, and the test that enforces it

Never use a native `<select>`, `<input type="checkbox">`, `<input type="radio">`,
`<input type="number">`, `<datalist>`, or a `title=` tooltip. That includes building
them from TypeScript (`createElement("select")`, `el.title = …`, a CodeMirror decoration
with a `title` attribute). `src/guardrail/native-widgets.test.ts` scans every app source
file and fails on any of them. There is no allowlist and no exemption, not even inside
the owned controls themselves.

What it doesn't flag: component props named `title` (`<Modal title=…>`), an
`<iframe title>` (its accessible name), SVG `<title>` elements, and CSS selectors.
`<input type={expr}>` isn't checked, because the type isn't constant; use it only for
text/password switches, never to slip a checkbox or number past the test.

Also not native: confirmation and text prompts go through `app.choose(...)` and
`app.prompt(...)` (rendered by `Dialog.svelte`), never `window.confirm` or `window.prompt`.

Nor is any context menu: the webview's (OS) menu never shows. Every text field gets
the app's [edit menu](#the-edit-menu); anything else shows the app's own
[Menu](#menu) or nothing. `e2e/edit-menu.spec.ts` right-clicks each kind of text
field and checks the event's default was prevented and the app's menu opened; add
a line there for a new kind of field.

## Text fields don't autocorrect

Every `<input>` and `<textarea>` spreads `textFieldAttrs` (`src/lib/textField.ts`):
autocomplete, autocorrect and autocapitalize off, and no spell-check. The app's fields
hold paths, names, URLs, numbers and code, and on macOS WebKit otherwise offers
text-replacement bubbles in them. `src/guardrail/text-fields.test.ts` fails on a field
without the spread; `e2e/text-fields.spec.ts` checks the rendered fields, CodeMirror's
editors included (CodeMirror turns these off itself).

A Settings value naming a file on this computer (an absolute path, such as Settings'
TLS certificate paths) is chosen with a file picker, not typed: show it in a read-only
[boxed `.input`](#input-with-an-end-slot) (still selectable and copyable) that takes up
the row's slack, with a **Clear** ✕ in its end slot (kept whether or not it's shown, so
nothing moves when it appears) and **Browse…** after it, ending on the page's edge with
the switches. The OS picker still takes a typed or pasted path. This is for Settings
only: other path fields stay typed, such as OpenAPI import's file (typed or pasted, then
loaded) and a body's `< ./file` reference (relative to the `.http` file).

## Stable layout

Nothing that appears or goes while someone works may move what's around it: an error,
a hint, a count, a badge, a spinner or a hover affordance. A layout shift moves the
thing the user is looking at or about to click. Prefer a design where the transient
thing isn't needed (NumberField refuses what it can't hold rather than explaining it).
Otherwise reserve the space up front (a fixed width, a slot that is always there) or
float it over the layout (absolutely positioned). A control that gains such a state
gets an e2e test that measures the boxes around it before and after and expects them
unchanged.

One relaxation, for a form in a [Modal](#modal-and-dialog) anchored at the top
(`anchor="top"`): content that appears below every control (a field's error under the
last row of fields, a [Summary](#summary) of what will happen) may grow the dialog
downward, pushing only the footer. Nothing above or beside what the user is working on
may move: the window's top, the fields, and what sits beside the field being edited.
Its e2e test measures those, and may expect the dialog to grow.

## Picking a control

| You need | Use |
|---|---|
| One of 2–8 short, fixed options, all visible | [SegmentedControl](#segmentedcontrol) |
| One of 2–4 options that each need a line saying what they do (an environment's Sending) | [ChoiceCards](#choicecards) |
| An environment's colour | [ColorSwatches](#colorswatches) |
| One value from a longer, dynamic or custom list, or a choice in a grid cell | [Select](#select) |
| Commands, or a button that opens a list of choices applied at once | [Menu](#menu) |
| Turning a setting or a whole request section on or off | [Toggle](#toggle) |
| Including rows or items in a set (enable a row, pick operations), or an option sentence in a form | [Checkbox](#checkbox) |
| A number with limits and a unit | [NumberField](#numberfield) |
| A text field with a unit or a button inside its end | [`.input.boxed`](#input-with-an-end-slot) |
| Free text, paths, or values with their own syntax (`30s`) | [`.input`](#buttons-inputs-and-links) |
| A single-line value that can hold `{{variables}}` | [VarField](#varfield) |
| Text with suggested values from a fixed list | [`use:suggestions`](#usesuggestions) |
| A box that narrows what a panel shows | [FilterField](#filterfield) |
| A list of name/value rows | [KeyValueGrid](#keyvaluegrid) |
| What an edit will do, shown before it is written (a line per group, a total when several change, the files) | [Summary](#summary) |
| A count or a name that opens to what is behind it (the requests of a group, of a file) | [DisclosureButton](#disclosurebutton) |
| The files an edit across files will change, each with a count | [FileCounts](#filecounts) |
| The files an action will create or change, each with the exact text it gets | [FileTexts](#filetexts) |
| A list of rows that each open or show what they name | [`use:rovingList`](#userovinglist), rows styled [`.list-row`](#buttons-inputs-and-links) |
| A column of categories beside the one page shown (the Settings rail) | [`use:rovingTabs`](#userovingtabs), tabs styled [`.list-row`](#buttons-inputs-and-links) |
| Two panes the user can resize | [SplitPane](#splitpane) |
| A grid column the user can resize | a [KeyValueGrid](#keyvaluegrid) column's `resize` ([ColumnResizer](#columnresizer)) |
| A short label next to an item (method, status, OFF, version) | [Badge](#badge) |
| A message about the state of a screen | [Banner](#banner) |
| The outcome of something the user just did | toast (`app.toast(kind, message, action?)`; `action` is one button that follows it up, "Show files") |
| Extra text on hover or focus, or the label of an icon-only button | [Tooltip](#tooltip) |
| Help too long for a short line under its field, behind an ⓘ (short help is the line itself) | [InfoTip](#infotip) |
| A window over the app | [Modal](#modal-and-dialog), or `app.choose` / `app.prompt` |
| Anything else that floats | [`use:popup`](#popup-layer) |

## Selection

### SegmentedControl

`SegmentedControl.svelte`, with `type SegmentedOption` from its module script. A row of
pill buttons for one exclusive choice; an ARIA `radiogroup` of `radio` buttons.

- Props: `options` (`{ value, label, icon?, count?, tooltip? }[]`), `value`, `onchange(value)`,
  `onpick?(value)`, `label` (the group's accessible name, required), `disabled?`.
- `onpick` runs when an option is clicked (or pressed with Enter or Space), the checked one
  included, after any `onchange`; arrow keys don't run it. Use it only for something a
  deliberate pick does beyond selecting: the panel switcher moves focus into the Terminal
  with it, while arrowing through the switcher leaves focus on the switcher.
- `tooltip` puts a tooltip on one option, for a shortcut that picks it (the sidebar's
  Explorer and History hint Focus Explorer and Focus History).
- `count` shows a number after the label and is part of the option's name ("Headers 4").
  Leave it out and nothing shows; pass `0` only where an empty option says something
  (a response with no headers), so empty tabs don't fill up with zeros.
- One look and one size, on purpose: every switch in the app (body type, the response
  viewer's tabs, response view, the response pane's Response | History, Settings Theme
  and Response position, OpenAPI source and grouping) must match.
  `e2e/segmented-control.spec.ts` compares their computed styles, so don't restyle one
  from its parent.
- Keyboard: Tab reaches the checked option; arrows and Home/End move and select (wrapping).
- Controlled: it never changes `value`; set it in `onchange`.
- `disabled` shows the choice but doesn't let it change: the options are dimmed and
  skip clicks and keys. The response view uses it while filter matches are showing,
  since they're always pretty-printed. Put a tooltip on a wrapper to say why.
- It wraps onto a second row when narrow. Past about eight options, or with long labels,
  use a Select.

### ChoiceCards

`ChoiceCards.svelte`, with `type ChoiceCard` from its module script. Bordered cards side
by side, each a label and a line under it saying what picking it does; an ARIA
`radiogroup` of `radio` buttons, with the label as each radio's name and the line as its
description. The environment Settings' Sending (Standard, Protected) uses it.

- Props: `options` (`{ value, label, description, icon?, tone? }[]`), `value`,
  `onchange(value)`, `label` (the group's accessible name, required).
- The checked card is edged and faintly tinted in its `tone` (a CSS colour; the accent if
  left out), which colours its icon too: Protected is `var(--danger)`. No radio circle:
  the edge is the mark, so an icon beside the label isn't mistaken for a second radio.
- Keyboard and control as SegmentedControl: Tab reaches the checked card, arrows and
  Home/End move and select (wrapping); it never changes `value` itself.
- Cards wrap onto more rows when narrow (at least 200px each, the group at most 560px).

### ColorSwatches

`ColorSwatches.svelte`. An environment's colour as a row of round swatches, "No color"
(an empty circle, struck through) first, then `ENV_COLORS` in the given theme's shade; an
ARIA `radiogroup` of `radio` buttons named after the colour, which is also each
swatch's tooltip.

- Props: `value` (an `EnvColor` or null), `onchange(value)`, `theme`, `label?` ("Color").
- The checked swatch has a ring in the text colour; keyboard as SegmentedControl.

### Select

`Select.svelte`, with `type SelectOption` from its module script. A dropdown: the trigger
is a select-only `combobox` button, and the `listbox` opens in the popup layer.

- Props: `options` (`{ value, label, color?, note? }[]`), `value`, `onchange(value)`, `label`
  (accessible name of the trigger and the list, required), `create?`, `size?`, `mono?`,
  `tooltip?`, `class?`, `placeholder?`.
- Variants:
  - `size="md"` (default, `--control-h`) for toolbars and forms; `size="sm"`
    (`--control-h-sm`) inside grid cells (multipart part type).
  - `mono` for code-like values (HTTP methods).
  - `color` per option colours the option and the trigger value (methods pass
    `var(--m-get)` and so on).
  - `note` per option adds a short muted remark after it in the list (not on the
    trigger). The environment picker marks names the active request's folder doesn't
    define with "not defined for api/".
  - `create(query)` offers a `Use <value>` item when the typed text matches no option
    (the method dropdown's custom methods); return `null` to offer nothing.
  - Borderless (the top bar's environment picker): the caller sets `border-color` and
    `background` to `transparent` through `class`.
- Width belongs to the caller: pass `class="x"` and style `.parent :global(.x)`. Don't
  target Select's internal class names.
- `openList()` (through `bind:this`) opens the list from code, focusing the trigger as a
  click would. The send error panel's "Choose environment" and the ⌘⌥E (macOS) /
  Ctrl+Alt+E (Windows, Linux) shortcut use it, through the store's
  `app.chooseEnvironment()`.
- Keyboard: Enter, Space or the arrows open it; typing filters (case-insensitive, anywhere
  in the label); arrows, Home/End and PageUp/PageDown move; Enter picks; Escape and Tab
  close without a change. Focus stays on the trigger throughout. ⌘/Ctrl+Enter reaches
  the app's Send shortcut.
- A value that matches no option still shows (as its raw text), so a stale or custom
  value is visible.
- `placeholder?` is shown, muted, while `value` is empty and no option's: nothing is
  picked yet. The Auth editor's OAuth 2.0 pane shows "Choose…" until an Auth
  configuration is picked.

### Menu

`ContextMenu.svelte`, driven by `menu` in `src/lib/menu.svelte.ts`. A `menu` of
`menuitem`s for commands; it is mounted once in `App.svelte`.

- `menu.show(event, items, options?)`. `MenuItem` is `{ label, icon?, action, danger?,
  disabled?, separator?, checked?, note? }` (`note`: a short muted monospace note at the item's end, a command line such as an agent's program). `options.onclose` runs when the menu closes,
  before a picked item's action.
- Variants:
  - Context menu: call `menu.show(e, items)` from `oncontextmenu` (a tree row, a
    tab, a matrix row); it opens at the pointer, or under the element when opened
    from the keyboard (Shift+F10, or the Menu key). On text, don't: add items to the
    [edit menu](#the-edit-menu) instead. A Terminal tab's menu is Rename… and Close,
    labelled "Terminal <tab text>" (`TerminalTabs.svelte`); its rename field has the
    edit menu instead.
  - Menu button: pass `{ anchor: button, label }`. It opens under the button, a click on
    the button isn't "outside", and focus returns to it. Set `aria-haspopup="menu"` and
    `aria-expanded={menu.isOpenFrom(button)}` on the button, and close a second click
    with `menu.close(false)` (the Runner's Export button).
  - A thing's own "…" actions (a grid row, a matrix column header): `ActionsButton.svelte`
    (`label`, `items()`, `tip?`, `skipTab?`) is that menu button with the `more` icon. It
    is hidden until the pointer is over, or focus is in, the nearest element marked
    `data-actions-host` (every KeyValueGrid row is), and while its menu is open.
    `skipTab` takes it out of the Tab order where the field beside it opens the same
    items with Shift+F10 (a List row's name).
  - Choice items: give every item a `checked` boolean. They become `menuitemradio`s with a
    check on the current one, and the menu opens focused on it. The check sits at the
    item's end; with `options.ticks: "icon"` it sits in the icon column instead, in
    place of the item's icon, so labels and notes line up whichever item is checked
    (the Ask agent popover's agents).
  - `danger` for destructive commands. Danger items go together in the menu's last
    group, after a separator, never mixed among other commands (the Explorer's Discard
    changes and Delete, a tab's Discard changes).
- Use a menu when picking an item does something now. For a value in a form, use a
  Select.

#### The edit menu

`src/lib/editMenu.ts`. The window's `contextmenu` listener (`openContextMenu`, in
`App.svelte`) prevents the webview's menu on every right-click, and on text opens
the app's Menu instead:

- An editable field (a text `<input>`, a `<textarea>`, an editor: a VarField
  focused or not, the URL bar, the body editor): Cut, Copy, Paste, Select all (icons
  `cut`, `copy`, `paste`, `select-all`). Cut
  and Copy are disabled with nothing selected, and in a password input or a
  `masked` VarField. The `.http` source and the file view are editors too, with the
  whole menu. Read-only text (the response viewer, a read-only input, a text view
  while it's locked): Copy and Select all.
- A right-click outside an editor's selection puts the caret there first; on a
  VarField's static rendering it starts the editor with the caret there. While the
  menu is open the editor is held (`src/lib/codemirror/holds.ts`), so a VarField
  keeps it and Paste lands in it.
- Contextual items follow, each group after a separator: a handler nearer the
  target calls `addMenuItems(e, items)` and lets the event bubble (Extract to
  variable… on a selection, "Unset in …" on a set matrix cell, Copy path in a JSON
  response body). On something that isn't text, those items alone make the menu
  (a set matrix cell's padding). Every item has an icon, contextual ones too
  (`e2e/edit-menu.spec.ts` checks).
- Anything else gets no menu at all.
- A Terminal is not a text field, though the emulator's input is a `<textarea>`:
  `TerminalPanel.svelte` shows its own context menu (Copy, Paste, Select all, Clear,
  New Terminal, Start Agent, Close Terminal, Hide panel; `e2e/terminal-keys.spec.ts`).
- Shift+F10 and the Menu key open it at the caret (`openFromKeyboard`); a handler
  can tell with `fromKeyboard(e)`.
- Paste reads the clipboard through Tauri's clipboard plugin (`src/lib/clipboard.ts`;
  the app grants only `clipboard-manager:allow-read-text`), since the webviews'
  `navigator.clipboard.readText()` asks first or fails. Cut and Copy write with
  `navigator.clipboard.writeText()`. The mock reads `navigator.clipboard`, which
  e2e tests replace to control it.
- Content in an `<iframe>` (the HTML and PDF previews) isn't the app's document, so
  the webview's menu still shows there.

### Toggle

`Toggle.svelte`. An on/off `switch`.

- Props: `checked`, `onchange(next)`, `label?` (visible text after the switch),
  `ariaLabel?` (the name when there's no visible label), `title?` (tooltip text; by
  default it says what a click does), `disabled?` (greyed out, keeping its state, for a
  setting that means nothing until another is on; say why in the setting's hint).
- Use for a setting that applies at once (Settings, request settings) and for a whole
  request section (`SectionBar.svelte` wraps it in the Params / Headers / Auth / Body
  header bar).

### Checkbox

`Checkbox.svelte`. A tri-state `checkbox` button.

- Props: `checked`, `onchange(next)`, `indeterminate?` (mixed state; wins over
  `checked`), `label?` (accessible name for a bare box), `children?` (a visible label
  inside the button, part of the click target), `tooltip?`, `class?`, `tabindex?` (-1
  for a box in a [`use:rovingList`](#userovinglist) row, which is the Tab stop).
- Variants: a bare box with `label` (grid rows: `Enable <name>`, `Enable all`); a labelled
  row with children (OpenAPI operations, "Substitute {{variables}} inside the file"); a
  mixed "all" box with `indeterminate`. Clicking a mixed box checks it.
- Keyboard: Space toggles; Enter does nothing, as natively. ⌘/Ctrl+Enter reaches the
  app's Send shortcut.
- Use for membership in a set. For a setting that applies at once, use a Toggle.

## Text and numbers

### NumberField

`NumberField.svelte`. A number in a text field (`inputmode` numeric or decimal), with no
spinners.

- Props: `value`, `onchange(n)`, `label` (accessible name), `unit?` (suffix such as `s` or
  `MB`), `min?`, `integer?`, `disabled?`.
- One width (96px) whatever its unit. The unit sits in the box's
  [end slot](#input-with-an-end-slot), after the number, so number fields down a page
  end on the same edge as its switches and buttons, and nothing is measured. Pressing on
  the unit focuses the field.
- Takes only what its number can hold: digits, one decimal point (none when
  `integer`), and a leading minus only when `min` allows a negative. A keystroke or
  paste that would leave anything else is refused whole: the text and caret stay as
  they were. It is never stripped down to the characters that fit, which would turn
  `2.5` into `25` or `1e3` into `13`.
- Applies on blur or Enter, never per keystroke. A value it still can't apply (empty,
  or below `min`) puts back the last value. There is no error message: the field never
  holds a value worth explaining.
- Use for numeric settings. A value with its own syntax, such as a per-request `@timeout`
  (`500 ms`, `2m`), is a plain `.input`.

### Input with an end slot

Global classes in `src/app.css`: a text field with something inside its end, such as
NumberField's unit or the TLS paths' Clear ✕, or its start, such as the `{{` before the
Import wizard's base URL variable.

```svelte
<div class="input boxed">
  <input {...textFieldAttrs} aria-label="Total size" />
  <label class="input-end" for="…">MB</label>
</div>
```

- `.input.boxed` puts the `.input` look (border, `.mono`, `.small`) on a flex wrapper,
  with the focus ring on `:focus-within`. The `<input>` inside is borderless and fills
  what the end slot leaves, so nothing is measured or drawn over its text, and nothing
  moves once it has drawn.
- `.input-end` is the slot, the input's flex sibling: muted text (a unit), a
  `--space-1` gap after the field's text and `--input-pad-x` after it. Make it a
  `<label for>` the field when pressing on it should focus the field.
- `.input-start` is the same slot before the field: muted text, `--input-pad-x` before
  it and a `--space-1` gap before the field's text. A `<label for>` the field, too.
- `.input-end.button` holds an `.icon-btn`, inset as far from the box's end as from its
  top and bottom. It's always as wide as the button, so render the slot whether or not
  the button is shown and nothing moves when it appears.
- Without an end slot, the field keeps the right inset. Don't absolutely position an
  affordance over an `.input` and pad for it instead.

### VarField

`src/lib/codemirror/VarField.svelte`. A single-line, variable-aware text field: `{{name}}`
is marked by state, hovering one shows the variable's card (value, Secrets masked, and
where it is defined), and typing `{{` offers the names in scope. It is the URL bar's
editor generalised (both build on `singleLineExtensions` in
`src/lib/codemirror/setup.ts`). Every field that can hold a variable uses it: param and
header values, the Authorization fields, form and multipart values (and file part
paths), File variable values and environment values.

- Props: `value`, `onchange(value)` (every edit, with the whole text), `variables?` (a
  `VarProvider`; without one the field is plain text), `placeholder?`, `label?`
  (accessible name), `onenter?`, `masked?`, `invalid?` (sets `aria-invalid`; the owner
  shows the error and the red border), `class?`. Through `bind:this`, `focus()`.
- `masked` is password mode (an auth password or token, a Secret in the Environments
  modal): the text is drawn as discs (`-webkit-text-security` in the editor, `•`
  characters in the static rendering), nothing is marked and no hover card opens, so
  neither gives the text away, and copy, cut and drag are blocked. `{{` autocomplete
  still works. The owner's reveal button turns it off.
- On a field styled as an `.input` (the Authorization fields), app.css gives it the
  input's focus border; a press on its padding focuses it, as in an input.
- Cheap enough for hundreds of rows: without focus it is a static rendering of the text
  (a focusable `textbox` with the same marks and hover cards), and the CodeMirror editor
  exists only while it has focus. The two line up to the pixel, so focusing doesn't
  shift the text.
- Keyboard: like a text input. Tab and Shift+Tab move focus on (Tab into it selects the
  text), arrows move the caret, Enter runs `onenter` or does nothing, ⌘/Ctrl+Enter
  reaches the app's Send shortcut unless `onenter` takes it. When the `{{` list is open,
  Up/Down, Enter and Escape go to the list; otherwise Escape reaches the owner, so a
  [Modal](#modal-and-dialog) closes as it would from an input.
- A click puts the caret, or starts a drag selection, where it lands.
- It never holds a line break: typed or pasted line breaks are removed with the
  whitespace around them, so a pasted wrapped token joins up (the save-time
  single-line safeguard in ARCHITECTURE §2 never sees one).
- While it has focus the editor owns the text; a `value` change from elsewhere shows
  once focus leaves.
- Text that doesn't fit shows in full in a [Tooltip](#tooltip): on hover over the
  static rendering (not over a `{{variable}}`, whose card shows instead), and on
  keyboard focus of the editor. Never for a `masked` field.
- It sets no padding, font or border: the owner gives those through `class` (a grid
  passes `cell`). The text colour is inherited too, so a grid's disabled row dims it.
- Marks are the editors' `cm-var` classes: `cm-var-ok` (defined), `cm-var-bad`
  (Undefined variable, red with a wavy underline), `cm-var-dyn` (dynamic), `cm-var-circular` (a circular
  reference), `cm-var-prompt` (an unanswered Prompt variable), plus `cm-var-secret` on a defined value with a Secret in it
  and `cm-var-partial` (a quiet dotted underline) on a defined one that only some of the files it is
  written into define. That last one is for a Multi-request edit's dialog, whose fields complete and
  check against every target file's variables (`filesScope` in `vars.ts`): a name is an Undefined
  variable there only where no target file defines it, and a name some files lack says which on its
  hover card ("Undefined in api/pets.http"). The hover card is `varCard` in `setup.ts`, shared with the URL bar and the
  body editor, so change it there.
- The hover card sizes itself to its content (`width: max-content`, never to what
  contains it: in WebKit, the macOS webview, CodeMirror positions its tooltips
  absolutely in the zero-size popup layer). It is at least `--popup-card-min-width`
  wide and grows to `--popup-card-max-width` (480px, less in a narrower window), so a
  URL and "from environment …" stay on one line; a value wider than that breaks
  anywhere (`overflow-wrap: anywhere`). The URL bar's, the body editor's and a
  VarField's static rendering's cards are the same `.var-card`.
- The hover card shows the resolved value and where it comes from ("this file",
  "this request", `environment "staging"`, "shared variables", or a prompt). An
  unanswered Prompt variable shows "Asked when sent". A dynamic variable shows its
  description, whether it generates a new value on every send or reads one that's
  already there (`reads`), and, if it takes arguments, how they're written
  (`dynamicUsage`), all from the same `dynamic-variables.json` as autocomplete and the
  README's table. A Secret, a masked prompted
  value, or a value either went into, is masked until **Reveal**, in that card only. **Edit** opens the
  definition's row when the app has one: a File variable at the top of the file in
  the request's Settings section, one declared in a request block at its line in that
  request's `.http` source (the request's own, else the last request declaring it; its
  tab comes forward), an environment's variable in the Environments modal
  on that environment (or the shared variables), in the folder whose env files supply
  the value (`Definition.dir`; the modal switches folders for an inherited value). It comes from the provider's `edit`
  (the request editor wires it to `app.editDefinition`; the Environments modal sets
  `app.definitionWanted`, so Edit switches to the supplying environment or the shared
  variables in place), and the info's `definition`;
  a dynamic or an Undefined variable has none. **Find usages**
  (any name not starting with `$`, defined or not) comes from the provider's
  `findUsages` (the request editor wires it to `app.findUsages`; the Environments modal
  has none): it lists every reference in the workspace in the sidebar, see
  [ARCHITECTURE.md](ARCHITECTURE.md#find-usages). A press in the
  card keeps focus where it was, so an editor (and its card) stays open.
- Autocomplete lists the names in scope, each with its source (file, environment,
  shared, prompt; a Prompt variable takes the entry of a name it overrides) and a short preview of its resolved value ("secret" instead of a Secret's),
  then every dynamic variable with its argument hint and a description. The list is
  `crates/httpdesk-core/dynamic-variables.json`, which a core test keeps equal to what
  the core generates (and its `reads` flags to `vars::READING`); `src/lib/vars.test.ts`
  fails when the README's table of them is out of date. One that needs its argument (`$processEnv`, `$dotenv`, `$env.`)
  leaves the caret before `}}`; one whose argument is a quoted name in brackets
  (`$auth.token("name")`) is completed as `$auth.token("")` with the caret between the quotes,
  where the list opens again with the names of the Auth configurations in scope for the
  request (the selected environment's); picking one writes the name and leaves the caret
  after the reference. With none to offer, the list's one row says why.
- **Extract to variable**: with text selected, ⌘⌥V (macOS) / Ctrl+Alt+V (Windows,
  Linux, as in JetBrains), or "Extract to variable…" in the [edit menu](#the-edit-menu)
  of a right-click on the selection (or Shift+F10), opens the Extract to
  variable form (`ExtractVariable.svelte`, from `app.extractVariable`). It asks for a
  name (the File variable name rule, and no leading `$`) and where it goes: a File
  variable (`@name = value` at the top of the file, or a new value for the File
  variable of that name the request uses), the selected environment (offered only when
  the request's folders define it), or all environments (same value in each; a
  same-named variable gets the new value and a Secret stays a Secret). The destination
  picked last is offered first next time, for the rest of the session. It warns when
  the destination already has the name. Env
  files are written at once; the field then puts `{{name}}` in place of the selection,
  an ordinary edit that shows as unsaved. It comes from the provider's `extract` (the
  request editor wires it; the Environments modal has none, so it isn't offered there),
  the URL bar and the body editor get it too (one-line selections only), and a
  `masked` field never offers it. Without a selection, or on a right-click outside it,
  the edit menu has no Extract item. While the menu or form is open a VarField keeps
  its editor (`src/lib/codemirror/holds.ts`), so the answer lands in the same
  selection.
- In a [KeyValueGrid](#keyvaluegrid), pass `variables` and the built-in value cells
  become VarFields. In a custom value cell, render `<VarField class="cell" …>` and write
  through `set`.
- In e2e tests, `fill()` and `toHaveValue()` don't work on it: click the cell, type with
  `page.keyboard`, and assert `toHaveText()` on the cell (static or editing).

### use:suggestions

`src/lib/popup/suggestions.svelte.ts`. An action that makes a text `<input>` a
`combobox` with a list of suggested values (header names). It replaces `<datalist>`.

- `use:suggestions={{ options, label }}` on the input itself, so the input keeps its own
  classes, value and `oninput`. With `options: []` it does nothing.
- The list (`SuggestionList.svelte`) looks exactly like CodeMirror's `{{variable}}`
  autocomplete; `e2e/header-suggestions.spec.ts` compares the two, so restyle both or
  neither.
- Keyboard: typing opens it; Up/Down move; Enter or Tab accept (Tab still moves focus on);
  Escape dismisses; Ctrl+Space opens it on demand. Accepting fires an `input` event, so
  the owner sees it as typing.
- For text with structure, pass `source(value, caret)` instead of `options`. It returns
  `{ from, matches }` (or null), each match `{ value, from, to, insert }`; accepting one
  replaces the text from `from` up to the caret with its `insert`. The filter bar's key
  completion uses it (`keyCompletion` in `src/lib/jsonpath.ts`). With a source, the
  input is always a combobox; when a new source arrives while the input is focused, the
  list opens for what's already typed.
- Suggestions are free text: the user can type anything. If only listed values are
  allowed, use a Select.

### FilterField

`FilterField.svelte`. A text field with a filter icon inside it, for narrowing what a
panel shows: the Headers tab's name filter, the Body tab's JSONPath filter bar and the
Keyboard Shortcuts window's filter. With
`icon="search"` it is the Find field of the editors' find bar
(`src/lib/codemirror/FindBar.svelte`), which replaces CodeMirror's default search panel
because that one builds native checkboxes at runtime. An invalid regular expression there
gets `invalid` plus an inline message named by `describedby`, like the JSONPath bar.

- Props: `value`, `oninput(value)` (the owner keeps the value and decides what typing
  does), `label` (accessible name), `placeholder?`, `icon?` (`filter`, the default, or
  `search`), `mono?` (for expressions),
  `invalid?` with `describedby?` (a danger border, and the id of the inline error),
  `suggest?` (`use:suggestions` options, making it a combobox), `onfocus?`, `onkeydown?`.
- Height `--control-h-sm`. It fills the space its owner gives it (`flex: 1`), so the
  owner sets the width by layout, not a literal size.
- Escape doesn't clear it by itself; an owner that wants that (the JSONPath bar) does it
  in `onkeydown`.

### Buttons, inputs and links

Global classes in `src/app.css`, not components:

- `.btn`: a text button. Disabled, it dims, except a `.primary` or `.solid` one, which
  takes the plain button's fill and border with muted text at full opacity: it reads as
  "not yet", not as a faded accent. Variants: `.primary` (the main action of a dialog or form; one
  per footer, a [SplitButton](#splitbutton) counting as one), `.danger` (red text), `.danger.solid` (confirming something
  irreversible), `.ghost` (no border or background, for toolbars), `.small`
  (`--control-h-sm`, for rows and banners). A `.btn.small.ghost` with `.on` and
  `aria-pressed` is a view switch in a title row: it changes what the pane shows, not
  how the request is sent (the request's Resolved and `.http`). A setting that changes
  behaviour is a [Toggle](#toggle).
- `.icon-btn`: an icon-only button. It needs an `aria-label` and gets its tooltip from it
  (`use:tooltip`). `.active` marks a pressed state; pair it with `aria-pressed`.
  Only an on/off choice is pressed. A switch between two equal choices, neither of
  which is "on", is a plain action button with no pressed state: its icon and
  `aria-label` name where a click goes, and its tooltip says where things are now. So
  screen readers hear that before the tooltip shows, a hidden node holding the same text
  is its `aria-describedby`. The response pane's Move response below /
  to the right shows the icon of the Settings choice it picks
  (`e2e/response-position.spec.ts`).
  One that's unavailable for a reason (Fold all on a body too large, Wrap lines on one
  with lines too long) takes `aria-disabled="true"` rather than `disabled`, with the
  reason as its tooltip, and its click does nothing: it stays focusable, so the reason
  is reachable from the keyboard and read out as its description. It shows dimmed.
  Its size and its icon's are even (the `Icon` default, 16 px, or 12 / 14): centred, an
  even icon in an even button sits a whole pixel in from each edge. An odd one sits half
  a pixel in, and is drawn a pixel off, so the hover background is wider on one side.
  `e2e/icon-centring.spec.ts` checks every icon button on the main screens.
  `.glyph` shows a short monospace text glyph in place of the icon, for toggles that are
  conventionally text (the find bar's `Aa`, `.*`, `ab`); the `aria-label` still names it.
  `.small` (`--control-h-icon-sm`, 22px) is a notch smaller, for one that sits inside
  text or a tight row (an InfoTip).
  `.quiet` makes a toggle quietly pressed: with `.active`, the hover background and the
  text colour instead of accent. Use it where accent is kept for what needs attention:
  the topbar's toggles. The sidebar
  rail's marked view follows the same rule (the text colour, the other view muted;
  `e2e/topbar-toggles.spec.ts`). Pressed icon buttons elsewhere (Wrap lines, the find
  bar's) keep the accent, as the Explorer footer's Show all files does.
- `.list-row`: a full-width row of a list that opens or shows what it names when
  clicked: the file view's outline (each scrolling to its request), History, the
  Session panel's rows, the Problems panel's entries (each opening the file view at its
  line), the Runner's results and Find usages. A list's keys are
  [`use:rovingList`](#userovinglist)'s. Its height is at least
  `--control-h-icon`; it hovers like a row, and `.current` with `aria-current="true"`
  marks the row for where the user is (the outline's request under the cursor) with an
  accent bar. A list sets only its own inset (the panel indents rows under their file).
  It's also the tab of a vertical tablist (the Settings rail): a `role="tab"` button in
  a [`use:rovingTabs`](#userovingtabs) tablist, where `.current` goes with
  `aria-selected="true"` (a tab is selected, not current), and the keys are that
  action's.
- `.link`: a button that reads as a link.
- `.copyable`: a `<button>` showing a value as plain text that copies it on click, with a
  toast and a `use:tooltip={"Click to copy"}` (response header and cookie values). Its
  accessible name is the value. The click is the `use:copyable={{ value, copied }}`
  action (`src/lib/copyable.ts`; `copied` is the toast). The text stays selectable; the
  action skips the copy when the click ended a drag that selected part of it.
- `.data-table`: the scrolling wrapper of a table of rows in a response tab (headers,
  cookies, the sent request). Inside it, `td.k` is a bold name column sized to its
  content, `td.v` a monospace value column, and `th` heads columns where a table has
  them. A table can be a list (the Session panel's): `role="list"` on the table, its
  `<thead>` `aria-hidden`, and `.list-row` on each `<tr>`, which stays a table row.
- `.input`: a single-line text field or a `<textarea>`; `.mono` for code-like values,
  `.small` (`--control-h-sm`) beside `.btn.small` buttons and in bars (FilterField uses it).
  Focus shows `--focus-ring`. Its text is inset `--input-pad-x` from the border.
  With something inside its end, it's [boxed](#input-with-an-end-slot).
- Rename in place: a tab whose text the user can change where it is, a Terminal tab
  (`TerminalTabs.svelte`, `.rename`), not a dialog. A double-click on the tab, Rename…
  in its context menu or F2 on the focused tab swaps its text for a small input
  (a `--focus` border, `--panel-2` fill, the tab's own font), no wider
  than the tab's text can be, so the tab never grows past its limit. It spreads
  `textFieldAttrs`, has an `aria-label` ("Terminal name") and starts with the current
  value selected, else empty with what the tab says as its placeholder. Enter commits,
  Escape cancels, focus leaving commits; its own edit menu keeps it open. While it
  shows, the tab's click, double-click, middle-click, context menu and strip keys
  ignore the field's events, and the tab's tooltip is off. Afterwards focus goes where
  the rename was started for: the Terminal after a double-click or the menu, the tab
  after F2.
- `Icon.svelte`: stroke icons by name; the names are the keys of `paths` in that file.
  Icons are `aria-hidden`, so the button around them carries the name.

## Lists and layout

### use:rovingList

`src/lib/rovingList.ts`. Every list of rows works the same from the keyboard: the
file view's outline, History, the Session panel, Problems, the Runner and Find usages
(#188). The Explorer is a tree and keeps its own keys ([Explorer](#explorer)).

- Roles: the rows are `role="listitem"` elements written with `tabindex="-1"`, inside a
  `role="list"` with an `aria-label`. Put the action on that list, or on an element
  holding several lists (one per section, with headings and their buttons between,
  outside the lists) to move through them as one. Rows can hold buttons of their own;
  give those `tabindex="-1"`, so the list stays one Tab stop. A list one row of which is
  picked (the Environments modal's Auth configurations) is a `role="listbox"` of
  `role="option"` rows marked `aria-selected`, which the action treats as current.
- `{ activate?(row), space?(row), followFocus? }`: Enter activates the row, and Space too unless the list
  gives `space` (History ticks Compare). Activating clicks the row; give `activate` for
  something else (the outline's Enter goes into the text, its click doesn't).
  `followFocus` activates the row each arrow, Home or End lands on, for a listbox
  whose pick shows beside it (selection follows focus).
- One Tab stop: the row last focused, else the list's current row (the one marked
  `aria-current`), else the first. When the current row changes while focus is
  elsewhere, the stop goes to it (the outline's stop follows the text cursor). When the
  stop's row goes, the row now in its place takes it. The list itself takes focus from
  code (`tabindex="-1"`) for when it has no rows.
- `focusList(scope)` puts focus in a list from code (a command, or a panel as it shows):
  the list `scope` is or the first one inside it takes focus on its Tab stop, else (no
  rows yet, as while a panel's rows load) the list itself does, and its first row takes
  focus when it arrives. It returns false if `scope` holds no list. The panel area uses
  it for ⌘J, ⇧⌘M and Show Runner.
- Keys on a focused row: Up/Down and Home/End move, stopping at the ends, and the row
  focused is scrolled into view. Rows marked `aria-disabled="true"` are skipped. No
  type-to-jump. Keys with ⌘, Ctrl or Alt held are left to the app's shortcuts, and every
  key it handles is `preventDefault`ed (ADR-0005). Anything else is the list's own:
  handle Delete on the rows or the list (`deletesRow(e)`: Delete or Backspace, Shift
  allowed), and give a row menu through `oncontextmenu`
  ([Menu](#menu)), which Shift+F10 and the Menu key already open under the focused row.
- A click focuses the row (it can take focus), so focus stays in the list; a row whose
  click moves focus elsewhere should do that on a double-click or Enter instead (the
  outline's rows go into the text).
- Style rows with `.list-row`, whose focus ring follows the focus marks.

### Explorer

`Sidebar.svelte` (`onTreeKey`) and `TreeItem.svelte`. The Explorer is a `role="tree"`
with one Tab stop: the row last focused, else the open request's row, else the first.

Around the tree, three rows, each with one job:

- The sidebar's header holds only the view switch (Explorer, History) and Collapse
  sidebar. It is the tab bar's height (38 px) with its divider, and its controls sit 6 px
  from the top as the tab bar's New request button does, so the two rows share a centre
  line (`e2e/sidebar-history.spec.ts` measures it).
- Under it, the search box with a New button (`+`) at its end: a [Menu](#menu) of New
  .http file, New folder and Import OpenAPI…. Refresh has no button: the watcher reloads
  the tree when files change (`onExternalChange`).
- Under the tree, a footer for how the tree is shown: Collapse all, and the Show all
  files switch (labelled "All files", a `.btn.small.ghost` with `.on` and
  `aria-pressed`, accent while on). The History view has neither the search row nor the
  footer.

- Up/Down and Home/End move. Right expands a folder or Request file, then enters it;
  Left collapses it, then goes to the parent.
- Enter activates the focused row: a folder or Request file expands or collapses, a
  request opens in the Preview tab, an environment file opens the Environment editor
  on its folder, and an other file (Show all files) opens nothing. A double-click does
  the same on rows that don't expand (a request's opens a kept tab).
- Selection: a click on a request opens and selects it; Space, ⌘-click (Ctrl-click off
  macOS) and Shift with Up/Down or a click select several requests. A click on an
  environment or other file selects that row alone (`app.selectPath`), and selecting a
  request takes the selection back. Escape clears the selection.
- Type-ahead: typing a name moves to the next row whose name starts with what was
  typed (case-insensitive), wrapping around; a pause of 700 ms starts afresh.
- Alt+↑ / Alt+↓ on a request row move the request within its file (`preventDefault`,
  ADR-0005), with the file's other selected requests when it's selected with other rows:
  past the request before the first of them, or after the last. Focus stays on the row, and
  nothing moves past either end. On other rows they move focus, as without Alt.
- Request rows drag to reorder within their file, showing the drop line (`.drop-before` /
  `.drop-after` in `src/app.css`, placed by `src/lib/dropLine.ts`; the Environments sidebar
  uses it too) and none where nothing would move. No other row accepts them. Folder and
  file rows drag onto a folder or the tree's empty space.
- Shift+F10 and the Menu key open the focused row's menu. Other keys with ⌘, Ctrl or Alt
  held are left to the app's shortcuts.

### Environments sidebar

`EnvironmentEditor.svelte`'s list (List view): Shared variables, a divider, then the
folder's environments in the Environment order, as edited (see
[ARCHITECTURE](ARCHITECTURE.md#environment-order-impl)). Each environment row is a
`role="button"` (`data-env` names it) that selects on a click and renames on a
double-click.

- Alt+↑ / Alt+↓ on a row move it one place (`preventDefault`, ADR-0005); focus stays on
  the moved row, nothing moves past either end, and Shared stays pinned above. Other
  modifiers are left to the app.
- Rows drag to reorder (custom MIME `text/x-httpdesk-env`, so Explorer drags don't
  interfere): a 2px accent line shows where the row will drop (above or below the
  row's midpoint); Shared isn't draggable and nothing drops above it.
- A move is pending until Save, like every edit in the modal. In a sub-folder it
  rearranges only that folder's names in the workspace's one order.
- A Protected environment's row shows a red shield (`ProtectedMark.svelte`, the
  `shield-alert` icon; tooltip and name "Protected") after its name; the active one
  shows the Active badge.

The selected environment's title row holds only its name (with the same shield when
Protected), **Set active** (Active, disabled, for the one requests are sent with; Save &
set active for one not saved yet) and a menu button, **Environment actions**, with
Rename…, Duplicate and Delete environment… (the matrix column header's items). Its
tabs are Variables, Auth configurations and Settings; Settings holds Sending
([ChoiceCards](#choicecards)) and Color ([ColorSwatches](#colorswatches)), which are
kept in the app settings, not the env files, as its last line says.

### use:rovingTabs

`src/lib/rovingTabs.ts`. A vertical tablist whose selected tab shows its page beside
it: the Settings rail (#240), one tab per Settings category. The file tabs
(`TabBar.svelte`) are a horizontal strip and keep their own keys (they wrap, and Enter
switches), as do SegmentedControl's. The Terminal panel's tabs (`TerminalTabs.svelte`)
follow the file tabs: the same keys (one handler for both, `tabStripKey` in
`src/lib/tabStrip.ts`), a close button in each tab, and a middle-click closes.

- Roles: a `role="tablist"` with an `aria-label` and `aria-orientation="vertical"`, the
  action on it; inside, `role="tab"` buttons styled `.list-row`, each with
  `aria-selected`, `.current` on the selected one, and `aria-controls` naming the
  `role="tabpanel"`, which is `aria-labelledby` the selected tab. The tablist itself
  takes no focus (no `tabindex`): a click on its empty space focuses nothing in it.
- One Tab stop, kept by the markup: the selected tab has `tabindex="0"`, the others
  `-1`. Tab from it goes on into the page.
- Keys on a focused tab: Up/Down move to the previous or next tab, stopping at the
  ends, and Home/End to the first and last. Selection follows focus: the tab moved to is
  clicked (its click selects it) and focused, so the page changes as the user arrows
  through. Keys with ⌘, Ctrl or Alt held are left to the app's shortcuts, and every key
  it handles is `preventDefault`ed (ADR-0005). No type-to-jump.
- A status mark on a tab (the TLS tab's warning while certificate verification is
  off): a dot (`.warning-mark` in `SettingsModal.svelte`), `aria-hidden`, with its words in a hidden element
  outside the tab that the tab is `aria-describedby`, so they describe it without
  joining its name.

### KeyValueGrid

`KeyValueGrid.svelte`, with types `Column`, `CustomColumn` and `GridCell` from its
module script. The one editor for name/value rows: query params, headers, File
variables, form-urlencoded fields, multipart parts and environment variables.

- A trailing ghost row becomes a real row when you type in it. The `"delete"` column
  gives each row a delete button with a tooltip. Bulk edit shows the rows as text
  (`name: value` by default, `name=value` with `separator="="`; a `//` prefix disables
  a row when rows have `enabled`).
- `columns` picks columns left to right: `"enable"`, `"name"`, `"value"`,
  `"description"`, `"delete"`, a built-in with a width (`{ id: "name", width: "34%" }`),
  or a custom column `{ id, header, width, cell }`, whose `cell` snippet gets
  `{ row, index, ghost, set, column }` (`column` is the column's id, so one snippet
  can serve several columns). Write through `set(patch)`, unless the rows are a view
  of other state that the cell edits directly (the Environments matrix). Inputs given
  `class="cell"` look like the built-in cells. A custom column with `id: "value"`
  replaces the value input, and one with `id: "name"` replaces the name input. A
  custom column's `headerCell` snippet (given the column's id) renders its header instead of the `header`
  text (a button: the matrix's Variable sort, its "+ Environment"; those use the
  matrix's `.head-btn`, a ghost button that fills the header cell), and `sort`
  (`"ascending"` or `"descending"`) makes the header a `columnheader` with
  that `aria-sort`; the caller sorts `items` itself. A custom column's `resize`
  (`{ label, onresize(width, done) }`) puts a [ColumnResizer](#columnresizer) at its
  header cell's right edge; the caller stores the width and passes it back as the
  column's `width` (`"240px"`). Fitting measures each cell's text (a VarField's, or
  an element marked `data-fit`) at its natural width, header included.
- Other props: `items` (bindable), `blank` (a new empty row), `carry` (fields bulk text
  can't show, kept by name), `label` (the grid's `group` name), `sectionEnabled`,
  `namePlaceholder`, `valuePlaceholder`, `suggestions`, `nameError`, `visible` (a row
  filter), `bulkEdit` (default on), `addRows` (the ghost row, default on),
  `showDescriptions` (default on), `onchange(items)`,
  `variables` (makes the built-in value cells [VarFields](#varfield)), `rowActions(row)`
  (a named row's own menu items: an actions button, "Actions for <name>", at the name
  cell's right edge, shown on row hover and focus but out of the Tab order, and the
  same items after Cut, Copy, Paste and Select all in the name field's edit menu). Through
  `bind:this`, `focusValue(row)` puts focus in a row's value cell (a hover card's Edit
  lands there).
- How it's configured today:
  - Params and headers: enable, name, value, description, delete. Headers add
    name suggestions. Values are VarFields.
  - File variables: name, value, delete. Values are VarFields with the request's
    variables, so `{{host}}/api` resolves in the hover card.
  - Form fields and multipart parts: enable, name, value, delete. A disabled field is
    kept as `#~` lines in the body text (ARCHITECTURE §5). Multipart adds a part type
    Select and a content type column. Values (and file part paths) are VarFields.
  - Environment variables: a custom value column (a VarField, masked for a Secret,
    with a reveal button), a Secret lock column, and a search filter (`visible`). The
    VarFields see the environment being edited, as edited, plus the shared variables
    (not the environment selected in the top bar). Bulk edit is off, because it would
    show Secret values as plain text. `rowActions` gives each named row Find usages and
    Rename everywhere….
  - The Environments matrix (`EnvironmentMatrix.svelte`): one row per variable name,
    a read-only Variable column (the name, and the row's actions button at the cell's
    right edge, shown on row hover and focus), one VarField column per environment
    plus Shared (Shared first, then the environments in the Environment order the
    modal passes as `environments`; positional ids `m0`, `m1`…), and a narrow
    last column that only heads "+ Environment" (its body cells are empty).
    No ghost row (`addRows={false}`) and no bulk edit. Each cell has its own Secret
    lock (and a reveal button when it's a Secret), and a gap is tinted. A set cell with an empty value shows a dim, italic
    "Empty" placeholder, unlike a cell that isn't set ("Not set"). A set cell
    also has an Unset button (an `x` icon-btn named "Unset", shown on hover or
    focus, like the row actions) and adds "Unset in <environment>" or "Unset in
    Shared" to its field's [edit menu](#the-edit-menu); unsetting
    moves focus to the cell's lock. Rows are stable objects per name, so an edit
    doesn't remount the row and drop focus. Rows are sorted by name, A→Z by
    default, so filling a cell never moves its row; the Variable header is a sort
    button (`headerCell`, with `sort` for `aria-sort`) that flips A→Z ⇄ Z→A (an
    arrow icon shows which), kept in `app.envMatrixSort` for the session. The header's "+ Environment" (accessible
    name "New environment") adds an environment; the List view keeps its own +
    button. An environment's header cell (a `headerCell`, which gets the column's
    id) has an actions button ("Actions for environment <name>", shown on hover or
    focus) and the same menu on a right-click: Rename…, Duplicate, Delete
    environment… (`environmentActions`, the List view's own functions). Shared's
    header has none. Every column but the last is resizable (`resize`); the widths
    are remembered per workspace (`app.saveMatrixWidth`, the `envMatrixWidths` app
    setting; a rename carries a column's width over, and Save drops a deleted
    environment's), and a value column without one shares the free space.
- The description sub-row only shows with `showDescriptions`; the request editor passes
  Settings' "Show parameter descriptions". Focusing it (Tab, Shift+Tab or a click) edits
  it, caret at the end. It runs to the grid's clipping right edge, so its ring is inset.

### Summary

`Summary.svelte`, with `type SummaryRow` from its module script. What an edit will do,
shown in its form before anything is written: a bordered card (`--panel-2`) with a row
per group of things that isn't empty, a heading only where there is a total worth adding
up, and, for a rename's preview, the files below them ([FileCounts](#filecounts),
`flush`). The Multi-request edits' forms (through `MultiEditPlan.svelte`), both
renames' Update references and the Import wizard's review step (Update import, with the
files it writes below) use it.

- Props: `heading?` (the total, "3 requests in 2 files will change."; a `status`), `tone?`
  (`muted` while nothing will change), `rows?`, `files?` (`{ files, label }`, FileCounts'
  props), `label?` (the card's accessible name) and `rowsLabel?` (the rows' list's).
- A row is `{ key, count, text, tone?, detail?, items?, option? }`: `count` bold at its
  start ("2 requests"), then `text`, a sentence saying what happens to them, its verb
  agreeing with the count, and saying what the option does as it is now ("…, and are
  replaced with this one." / "…, and are left as they are."). `tone` `muted` is for what
  is left as it is, `warning` adds the alert icon (a group warned about), `info` the info
  icon (a note on the edit: the files with unsaved edits, which get the change and stay
  unsaved). `option` is a [Checkbox](#checkbox) at the row's end that decides whether the
  group is written (Replace, Set anyway); give a row one only when there is something to
  decide. A removal (Set header…'s Remove, Set authorization…'s No Auth) has nothing to
  decide: its row says plainly that those things lose it, with no option. `detail` is
  the row's tooltip.
- `items` (the things themselves, by file: `{ path, names }[]`) makes the count a
  [DisclosureButton](#disclosurebutton) that lists them below the row, under their file's
  path where there are several files. The whole row is its click target, with a list
  row's hover fill across the card (`.disclosure-row`); the row's option stays its own
  target. The list scrolls past about eight lines.
- Leave empty groups out: never a "0 requests …" row.
- Say each thing once. With one group that changes, its row is the whole story: no
  heading (the primary button repeats the count), and where its requests are in several
  files its count says how many ("5 requests in 3 files"). A Multi-request edit gives the
  total ("7 requests in 3 files will change.") only when several rows change
  (`PlanRow.changes` in `MultiEditPlan.svelte`).
- Every row is one line high (`--control-h`), cut off with an ellipsis. The card fits
  its content (no reserved room): it sits below every control of a top-anchored form,
  so a row that appears grows the dialog downward ([stable layout](#stable-layout)).
  The rows scroll past 320px.
- No placeholder: while nothing can be worked out yet (no header name, no Auth
  configuration picked, no new name), the form shows no Summary at all, and its primary
  button says what to do first ("Enter a header name").
- `files` is for a preview that is per file (the renames'). A Multi-request edit has no
  list of files: its rows open to their requests' names, by file, and the total or the
  changing row's count says how many files. Never list the same files twice.

### FileCounts

`FileCounts.svelte`. A scrolling list of files, each with a short muted detail after it
("3 requests"): what an edit across files changes, shown before anything is written.
Paths are shown relative to the workspace.

- Props: `files` (`{ path, detail, items? }[]`, absolute paths), `label` (the list's
  accessible name, "Files to update"), `flush?`.
- A file with `items` (what its detail counts, by name: request names, `@name` for a
  File variable) is a [DisclosureButton](#disclosurebutton) that lists them below it: the
  renames' previews give them.
- It fits its rows, and scrolls past 240px.
- It is bordered on its own; `flush` drops the border, for its place at the bottom of a
  [Summary](#summary), which is where the renames show it.
- A Multi-request edit's form puts its plan in `MultiEditPlan.svelte` (a Summary with
  the plan's rows, the total and the unsaved-edits row; no FileCounts); a new
  Multi-request edit uses that rather than arranging them again.

### FileTexts

`FileTexts.svelte`. A list of files, each named with a muted note of what will happen to
it after a dot ("AGENTS.md · New file", "· Added at the end") and, under it, the exact text it gets in a
bordered, selectable monospace block (scrolling past 30% of the window's height). For an
action that writes a few files whose words matter, shown before anything is written: Add
Agent Instructions. Paths are shown relative to the workspace.
The text is drawn without ligatures, so it reads character for character as written.

- Props: `files` (`{ path, detail, text }[]`, absolute paths), `label` (the list's
  accessible name, "Files").
- It fits its rows, so where it arrives after a lookup it belongs below everything else
  that is always shown, in a top-anchored [Modal](#modal-and-dialog) that grows
  downward ([stable layout](#stable-layout)).
- For counts of what an edit changes in many files, use [FileCounts](#filecounts).

### DisclosureButton

`DisclosureButton.svelte`. A button that shows or hides the part it controls
(`aria-expanded`, `aria-controls`), with a chevron before its label (right while hidden,
down while shown). Inline, so it can start a line of text: a [Summary](#summary) row's
count, a [FileCounts](#filecounts) file. Props: `expanded`, `controls` (the shown part's
id), `ontoggle(expanded)`, `label?` and its label as children. The part it shows is
rendered by its owner, after it (`NameList.svelte` lists names, by file where there are
several).

- The whole line it starts is its click target: give that line the `.disclosure-row`
  class (app.css), which positions it; the button's cover (`::after`) spans it. The line
  runs the full width of its list (its own padding, `--space-3`, not the list's), so the
  hover fill reaches both edges.
- Hover: the line takes the list rows' `--row-hover` fill and the chevron brightens to
  `--text`, as a [`.list-row`](#buttons-inputs-and-links) does. No box of its own around the chevron and label.
  The fill is as deep above the text as below: `.disclosure-row` pads both sides
  (`--space-1`), and a line either keeps that or has a height with its content centred
  (Summary, FileCounts), never padding on one side alone (the Auth configuration form's
  *Custom request parameters* heading pads its top to match the rule under it).
- Focus (while focus marks are on): the list rows' ring (`--focus-ring-row`) around the
  whole line, drawn by the cover; never the webview's own outline.
- Controls in the line (a Summary row's option [Checkbox](#checkbox)) sit above the
  cover and stay their own targets.

### ColumnResizer

`ColumnResizer.svelte`. The resize handle at the right edge of a resizable
[KeyValueGrid](#keyvaluegrid) column's header cell (KeyValueGrid renders it; use a
column's `resize`). A focusable `separator` (`aria-orientation="vertical"`,
`aria-valuenow` the column's width in px), like SplitPane's.

- Drag it, or focus it and use Left/Right (16px a step; Home/End go to the limits,
  100px and 1200px). Double-click it, or press Enter, to fit the column to its
  widest value.
- `onresize(width, done)`: `done` is false while a drag is under way and true once
  it's settled (a key, a fit, the end of a drag), so save it then. A press without a
  move changes nothing.
- The line shows on hover, while dragging and on keyboard focus (with the focus ring).

### SplitPane

`SplitPane.svelte`. Two panes and a `separator` between them: the sidebar, the
request/response split, and the panel area below them.

- Props: `size`, `limits` (`PaneLimits` from `src/lib/panes.ts`: `min`, `max`, `initial`,
  `step`), `ratio?` (size is a 0–1 share instead of px), `stacked?` (one pane above the
  other), `end?` (the second pane has the size, as the panel area's does), `collapsed?`
  (hides the sized pane and the separator), `filled?` (below), `label` (the
  separator's accessible name), `onresize(size)`, `oncollapse?()`, and `first` /
  `second` snippets.
- `collapsed` is how the sidebar collapses to its rail (the header's Collapse sidebar
  button, View → Show Sidebar, `⌘/Ctrl B`, or a drag). The second pane takes the rest of
  the width, and neither the first pane nor the separator can take focus. The first pane
  stays mounted, so the sidebar keeps its search text and tree, and `size` is untouched,
  so it comes back at the same width. Whoever hides it moves focus out first if it's
  inside (App.svelte hands focus in the sidebar or on its separator to the rail's marked
  button).
- `filled` (with `stacked` and `end`) is how the panel area becomes a Filled panel: the
  sized pane covers the other pane and the separator, sliding up from its place in 200 ms
  (at once under reduced motion). What it covers is hidden and can't take focus, but stays
  mounted at the size it had, so its scroll positions are kept. `size` is untouched, so
  the pane goes back to the same box. App.svelte keeps the request tabs outside the
  SplitPane, so they stay in view.
- With `oncollapse`, a pointer drag that takes the sized pane below half its minimum
  calls it mid-drag (the sidebar snaps to the rail). It reports no size, so the pane
  comes back at the last saved one. The keyboard keeps the limits: Home stops at the
  minimum.
- Drag it, or focus it and use the arrow keys (Home/End go to the limits).
  Double-clicking resets it to `initial`.
- Controlled: store the size (both splits keep theirs in AppSettings) and pass it back.

### Modal and Dialog

`Modal.svelte` is the window for Settings, Environments, OpenAPI import, Add Agent
Instructions, Ask agent, About and Keyboard Shortcuts: props `title` (also its accessible name), `target?`, `heading?` (a
snippet the header shows in place of `title`, which still names the dialog: Keyboard
Shortcuts' title with its key caps), `onclose`, `width?`, `size?`, `height?`, `children`,
`footer?`, `note?`, `anchor?`, `onsubmit?`, `focusOnClose?`. `target` is what the form acts on, shown
muted after the title ("Set header · api/ and below", "Rename variable · baseUrl") and
read out as the dialog's description; don't repeat it in the body. `size="form"` is the
one width (`--modal-w-form`) of the forms that edit across files: Set authorization…,
Set header…, Rename variable and Rename Auth configuration. `note` is a short muted line
at the footer's start, beside the buttons it qualifies: "Saves immediately · no undo"
for an edit across files, said once there rather than in the body (unsaved edits are a
[Summary](#summary) row, only when a file has some). `onsubmit` is the form's primary
action: ⌘Enter / Ctrl+Enter anywhere in the topmost modal calls it (caught before a field
or the app's shortcuts take the key), and so does Enter in a text field that didn't take
the key itself (a suggestion list's pick); it checks for itself whether it can apply. A
[VarField](#varfield) in such a form passes the same action as its `onenter`. Focus
starts at the first field that needs an answer (the form focuses it on mount: Set
header…'s name, a rename's new name, Set authorization…'s Type, then its Auth
configuration once OAuth 2.0 is chosen with several to pick from). `anchor="top"` holds the window's top edge in place
rather than centring it, for a form whose content below its controls changes as the
user chooses (a [Summary](#summary)): what appears grows the window downward and
moves nothing above it. A form's body is inset `--space-4` on every side, as the header
and footer are. Escape closes it (unless a field inside it took the key, e.g. to close its
`{{` list), Tab stays inside it, and focus returns to where it was. If that element
has left the page meanwhile, whatever took its place can take focus instead: before it
goes, its owner calls `handFocusOver(el, focus)` (`src/lib/modal.svelte.ts`), as the
Explorer does for a row that Show all files turned off removes. The one exception is a
form whose action opens something to work on next: its `focusOnClose` (called as the
modal closes) moves focus there and returns true, and focus doesn't go back. The OpenAPI
import's Generate and Update import do, to the request they opened (its URL, or its
`.http` source while that is shown, through `app.editorFocusWanted`), rather than to the
Explorer's Import OpenAPI button, whose tooltip would show; Cancel and Escape still return
focus to that button (`e2e/openapi-import-keyboard.spec.ts`).
Closing it (Escape, the backdrop, the close button) blurs the focused field first, so a
field that applies on blur keeps what was typed.
Popups opened inside a modal close first on Escape, and a modal opened from another (New
Auth configuration over the Environments modal) closes alone: Escape goes to the topmost.

For a question or a confirmation, don't build a modal: call `app.choose(title, message,
buttons)` or `app.prompt(title, value, placeholder?)`, which render `Dialog.svelte`.
Give each button a `role`: `primary` (the default answer, Enter; a destructive
confirmation's action too, with `danger`), `destructive` (an alternative that throws work
away, "Don't save") or `cancel` (what Escape answers). The dialog shows them in the OS's
order, not the order they're listed in (`arrangeDialogButtons` in `src/lib/platform.ts`):
`[Don't save] … [Cancel] [Save all]` on macOS and Linux, `[Save all] [Don't save]
[Cancel]` on Windows. Focus goes to the primary, or to the button marked `focus` (Cancel
on irreversible confirmations), wherever it sits.
A dialog can also hold a short form (`DialogState.fields`: label, help text, masked):
each field has a reveal button, Enter in any field picks the primary button, and the
values come back in order as `values`. The Prompt variables form uses it.
A dialog the user didn't cause says who asked: `choose` (and the dialogs built on it)
takes an optional `DialogAsker` (`src/lib/dialog.ts`): `line`, shown in the dialog under
its message ("A program in Terminal 2 asked to send this request.", worded by
`askerLine`, or "… asked to run these requests." by `runAskerLine`, in
`src/lib/sendOrigin.ts`), `signal`, whose abort closes the dialog, on screen or still
queued, answered as its `cancel` button, and which send's or Run's dialog this is:
`send`, the tab whose send asks and which of its dialogs (`trust`,
`production-confirmation`, `prompt-form`, `new-server-confirmation`), which a Pending
send reads to say what it waits on (`app.sendWaitsOn`); or `run`, which of a Run's
up-front dialogs (the same names), which a Pending run and `httpdesk runner` read
(`app.runWaitsOn`). A Terminal send makes one `SendAsker` and each of its dialogs (the
Prompt variables form, the new-server confirmation, the production confirmation and the
trust question) asks it for the asker naming that dialog. The Runner store does the
same for every Run (`RunnerStore.runNow`): a Terminal run's askers have the `line` and
`signal`; a user's Run's have only `run`, so their dialogs show no line. The user's own
sends never pass one. A Terminal run that would send a held token to a new server asks
one confirmation, "Send token to a new server?" ("Send tokens to new servers?" for
several), listing each Auth configuration and its host, Cancel focused and Run the
danger primary. Don't use `DialogAsker` for anything else.
A form that needs a choice or checks its input as you type (Extract to variable:
a name, a [SegmentedControl](#segmentedcontrol) for where it goes, an inline error and a
warning Banner) is its own small `Modal` with Cancel and a primary button that stays
disabled until the input is valid; Enter in its text field picks the primary button.
The primary button names the action; for an edit of many things, the action and how
many ("Set on 3 requests", "Remove from 4 requests"). When nothing would change it says
so ("Nothing to change"), disabled, and the form says why; before there is anything to
apply it says what to do first ("Enter a header name", "Choose a type", "Choose an Auth
configuration", "Enter a new name"), disabled; never an unexplained disabled button. A form
never opens on a choice that already applies something destructive: Set authorization…
opens with no type chosen (its Type list reads "Choose…"), so No Auth's removal is only
ever planned once picked. Its label is a [SizedLabel](#sizedlabel), so the buttons don't move
as it changes.

**The Ask agent popover** (`AskAgent.svelte`, ADR-0018) is a small Modal named "Ask
agent", anchored at the top, and the only way anything in the window starts an agent:
every place that offers Ask agent calls `app.askAgentAbout(context)` and builds nothing
of its own. Its header names what it's about, after the robot icon: the request's name as the
title, wrapping to two lines at most before an ellipsis, and under it, muted and on one
line, the file's name and the environment ("pets.http · local"; the file's path in its
tooltip). A problem's title is "<file>, line <N>", with its code under it. From top to bottom: when the request's or problem's file
has unsaved edits, an inline warning [Banner](#banner) that suggests saving first; with
Terminal access off or unavailable, an inline warning Banner that the agent can read
files but not responses, with a link button *Let programs in Terminals use HttpDesk*
(closes the popover, opens Settings → General); the ask, one text field named "What do
you want done?" by its placeholder "What do you want done? (optional)", a plain `.input`, focused with its
text selected, prefilled for the place ("Find out why and suggest a fix." for a failed
response, "Fix this." for a problem, empty otherwise); with Custom… picked, a monospace
field "Custom Agent command" starting from the command in effect; and, while shown, what
the agent is told: one bordered monospace block holding the group "What the agent is
told", and in a workspace without the Agent instructions, a dashed-ruled line at its top
"Preceded by the Agent instructions (this workspace has none) · show" whose `.link`
button unfolds them (muted, a group named "Agent instructions") under itself, so it
stays put. The
footer: at its left the `.link` button "See what it's told" / "Hide what it's told"
(neither link takes focus, so Enter still starts); Cancel; and a [SplitButton](#splitbutton),
"Ask <agent>" ("Ask Claude Code"; "Ask agent" for a Custom command, as wide as the widest
of them) and a ▾ named
"Choose the agent" that opens a menu named "Agent" (`ticks: "icon"`): the four known agents as
`menuitemradio`s with their program as the item's note (`withoutPrompt`: `gemini`), the one in use ticked, then
Custom… and *Agent settings…* (closes the popover, opens Settings → General with focus
on the Agent command). With none saved it starts Claude Code; a pick puts focus back in
the ask; the agent is saved only when it starts, so Cancel saves nothing. Enter in the
ask, or the primary button, starts it; Escape or Cancel starts nothing. A menu item that opens it ends in "…" (*Ask
agent…*). The response view's *Ask agent* is an icon button (robot icon) in the
[response status bar](#bottom-bar), after Copy and Save, shown once a request tab has a
response, muted like its neighbours (`e2e/ask-agent.spec.ts`,
`e2e/ask-agent-button.spec.ts`). A request's menu in the Explorer and on its tab has
*Ask agent about this request…*, and *Request → Ask Agent…* asks about the active tab's
response, or its request while it has none (`e2e/ask-agent-request.spec.ts`,
`e2e/ask-agent-problem.spec.ts`). Picking an agent, Custom… and "show" move nothing above
or beside them (`e2e/ask-agent-layout.spec.ts`). *Start Agent* (*View → Start Agent*, ⇧⌘A / Ctrl+Shift+A,
and the Terminal's right-click menu) opens no popover: there is nothing to confirm, as for
New Terminal (`e2e/start-agent.spec.ts`).

`AgentCommandChoice.svelte` chooses the Agent command in *Settings → General*: a [Select](#select) named "Agent command" whose options are the
known agents, each with its program as the option's note (`claude`, `gemini`: what Start
Agent types, `withoutPrompt`), and Custom (the Select shows "Choose…" while
nothing is chosen); for Custom, under it a text field ("Custom Agent command") that starts from the command line in effect and applies on blur or
Enter. Props: `value` (the saved command, or none), `onchange(command)`.

### SplitButton

`SplitButton.svelte`. A dialog's primary action with a ▾ joined to it that opens a
[Menu](#menu) of how it's done: the Ask agent popover's "Ask Claude Code ▾", whose menu
picks the agent. One control, and the footer's one primary: both halves are `.primary`,
divided by a hairline of `--on-accent` on the accent. Props: `text` and `widest` (its
label is a [SizedLabel](#sizedlabel), so a pick that renames the action moves nothing),
`onclick`, `menuLabel` (the ▾'s `aria-label` and tooltip) and `onmenu(event, anchor)`,
which shows the menu anchored on the ▾; the ▾ is a menu button (`aria-haspopup`,
`aria-expanded`, a second click closes it). Use it only where the action has a few
alternatives that each do the whole job; otherwise a plain primary button.

### SizedLabel

`SizedLabel.svelte`. A label that changes with what its button will do, kept as wide as
the widest it can read: props `text` and `widest` (every other text it can show, laid
out unseen in the same cell). Only `text` is read out, so tests read the button's
accessible name, not its text. A hint shown before there is anything to apply ("Choose
an Auth configuration") stays out of `widest`: the button is wider only until the first
answer, rather than wide for good.

## Status

### Badge

`Badge.svelte`. A small pill; every badge shares one font, radius and padding per size,
and only the colour changes.

- Props: `method?` (colour from the method; the text unless children are given),
  `status?` (colour from the status class; pass the text as children), `tone?` (`neutral`
  by default, `success`, `danger`), `size?` (`sm` by default, `md`),
  `class?`.
- `sm` sits in lists and tabs (method badges, OFF on a section tab); `md` sits in headers
  (response status, Cancelled, spec version). Method badges are six letters wide, and
  Badge cuts longer methods to six, so lists line up. To show a method in full, pass it
  as children too (`<Badge method={m}>{m}</Badge>`): the colour still comes from
  `method`, the text is not cut, and the badge grows past six letters. The OpenAPI
  importer does this, since a spec can hold any method name.
- Badge takes no tooltip. To explain one, wrap it in a `<span use:tooltip={text}>`.

### OriginMark

`OriginMark.svelte`. The mark of a Terminal send (ADR-0016): a small terminal icon and the
Terminal it came from, muted, by its Terminal name at the time of the send, else
"Terminal 2" (the number its tab showed). Prop: `origin` (`SendOrigin`). Its tooltip and
accessible name say it whole ("Sent by a program in Terminal 2"); `src/lib/sendOrigin.ts`
words it, and the dialog line of a Terminal send the same way. A long name is cut with
an ellipsis. It sits in the History lists' rows, an opened entry's header and the
response view's status bar, after what they show already; the user's own sends have
none. Use it wherever a send's origin is shown, rather than wording the Terminal again.

### Banner

`Banner.svelte`. A message about the screen's current state: a file changed on disk, a
private env file isn't git-ignored, TLS checks are off, a send failed, the Terminal
panel's hint that agents in the workspace don't know about `httpdesk` yet (an inline
info banner with *Add Agent Instructions…*, which opens that dialog, and *Dismiss*;
shown when the workspace's first Terminal starts without the Agent instructions, until
they are added or it is dismissed in that workspace; it floats, opaque, over the
Terminal's bottom right corner (where a new Terminal has no output yet), as it appears only once a lookup has answered, so it moves
nothing ([stable layout](#stable-layout)); `e2e/agent-instructions-hint.spec.ts`).

- Props: `severity` (`warning`, `error`, `info`), `inline?`, `heading?` (a bold first
  line), `actions?` (a snippet of `.btn.small` buttons at the end), `class?`, `children`.
- Beside `actions`, the message's first line is as tall as a small button, so a one-line
  message and its icon sit centred on the buttons (`e2e/banner.spec.ts`).
- Default is a full-width strip under a toolbar; `inline` is a boxed banner inside
  content (modals, panels). Margins belong to the caller (`class` plus `:global`).
- Errors are `role="alert"`; warnings and info are `role="status"`.
- For the outcome of an action ("Saved", "Could not save settings"), use a toast
  instead.

### Toast

`Toasts.svelte`, raised with `app.toast(kind, message, action?)`: the outcome of something
the user just did, in the window's bottom-right corner above the Bottom bar.

- `kind`: `success`, `info`, `warning` (something to act on, not a failure) or `error`
  (`role="alert"`; the others are `role="status"`).
- One line where it can be: what happened, not how. Detail the user can look up elsewhere
  stays there.
- `action?` is one button that follows up on what the toast reports, named for what it
  does ("Show files", "Save pet.http"), never a bare "Undo" whose object is
  unclear. Clicking it dismisses the toast.
- **Toasts never cover an open modal's footer.** While a modal or dialog is open, the stack
  sits above the topmost one's footer when it would overlap it, so the footer's buttons
  take the next click (`e2e/toast-modal.spec.ts`). Opening a modal clears the success and
  info toasts shown before it, which report what came before it; errors and warnings stay.

### Bottom bar

`BottomBar.svelte`. The strip along the bottom of the content area, under the panels it
opens, with the sidebar (or its rail) running down beside it (a `<footer>`, role
contentinfo, named "Bottom bar"), always shown. It moves only with the sidebar's width, and is as high as the Explorer's
footer beside it (`--bottom-strip-h`), so their top lines meet. Not the **response status bar**, the
strip at the top of the response pane (ResponseViewer's status, time, size, Copy and
Save); "status bar" alone names neither.

- **The rule: an item only opens or shows something** (a panel, a Settings category via
  `app.openSettings(category)`, a prompt, a [panel preview](#panel-preview)). No item
  toggles a setting or changes anything by itself, so clicking around the bar never
  surprises. Actions belong in a slot's Panel preview, on controls that say what they do.
- **Nothing at the right end moves.** Portability, History and Scripts each have a permanent
  slot of fixed width; a condition changes only what's inside its slot (its text, its tone),
  never whether the slot is there or how wide it is. Its width comes from its widest text
  (`data-widest`, plus `data-also` where which of two is wider depends on the font; laid
  out invisibly under the shown text, so it follows the font), and text that could still
  be longer is cut off with an ellipsis, the whole in the tooltip.
- **The panels' slots are as wide as their text**, so they sit evenly, with no gap kept for
  text that isn't there. The Runner's is last, as its text changes throughout a Run: no
  other slot moves for one. A count that comes, goes or gains a digit moves only the slots
  after it. Changing numbers use tabular numerals.
- Left to right: the panels' slots, then at the right end the active tab's file (display
  only), Portability, History, Scripts. The file's facts come and go without moving
  anything: the caret, first of them, has a minimum width ("Ln 9999, Col 999"). In a
  narrow content area the facts are cut off first, then the right end from its left; the
  slots never give way.
- **The panels' slots** (`PanelSlots.svelte`, a group named "Panels"): Session, Terminal,
  Problems, Runner, always there, each an icon, the panel's name and its state after it:

  | Slot | State | Tone |
  | --- | --- | --- |
  | Session | none | |
  | Terminal | how many Terminals, nothing with none | the text colour while a program runs in one |
  | Problems | the settled count, "99+" above 99, nothing at zero | warning-toned with problems |
  | Runner | the Run's compact text ("▶ 3/10", "✓ 8 ✕ 2", "■ 2/5"), nothing without a Run; its progress as a 2 px line along the slot's bottom edge | the text colour until an ended Run has been seen in the panel, then its result muted and the line dimmed; "✕ 2" warning-toned |

  Each is a pressed toggle that runs its panel's command (`toggle-session` and so on), or
  hides the panel if it's the one open, wherever focus is. The open panel's slot has a
  2 px accent edge along its top and the hover background: the bar is the panels' main
  switcher. Its accessible name gives the panel, its state in words and its shortcut
  ("Problems: 2 in the workspace (⇧⌘M)"). It has no tooltip: pointing at it shows its
  [Panel preview](#panel-preview).
- The other clickable items, at the right end, are owned `.icon-btn.quiet` buttons, 20 px high in the bar
  and `--space-3` apart, with `use:tooltip` naming the state and what clicking opens.
  Each reads its state: muted in the normal ones ("History on", "Scripts trusted",
  "Scripts ask"), toned in the others.
- A display-only item (the file's facts) is text, not a button, with a tooltip
  explaining it; give it `tabindex="0"` so keyboard users can reach its tooltip
  ([Tooltip](#tooltip)).
- Tones: `--text-2` for a slot at rest and muted for a quiet fact, the text colour for
  something still at work (a Run to look at, a Terminal running a program), warning-toned
  for something that changes what a send does (and for problems and a Run's failures).
  Accent is only for the open panel's edge. The Runner's progress line alone uses the
  success colour, for the passed share.

### Panel preview

`PanelPreview.svelte` (GLOSSARY "Panel preview"). The card above a panel's slot in the
[bottom bar](#bottom-bar), showing what is in the panel now without opening it. 370 px
wide, from the slot's left edge (kept inside the window), 6 px above it, in the
[popup layer](#popup-layer) with a larger radius and shadow than a menu's; it rises into
place in 140 ms, and not at all under reduced motion.

- **When it shows** is `panelPreview` (`src/lib/panelPreview.svelte.ts`), one at a time and
  never the open panel's. With a pointer: after 300 ms on a slot, 40 ms once one is
  showing, and it closes 260 ms after the pointer leaves both slot and card. From the
  keyboard: 120 ms after the slot takes focus. By touch: the first tap on the slot shows it, the
  second opens the panel. Escape and a click elsewhere close it, and focus in the card goes
  back to the slot.
- **Tab** goes as if the card followed its slot: slot, the card's buttons, next slot. Only
  `button`s in the card count, so give an action a `button`.
- A control that goes away because the contents changed doesn't close it. If another takes
  its place (Run again, then Stop), focus moves to that one.
- **A modal** takes it off the page, so it is never over one. It comes back, focus
  included, once a Run's up-front dialog is answered; any other modal closes it.
- **The frame** has the panel's name, a short state at the right (`status`), the contents,
  and at the end of the bottom row Open panel, then Open panel at full size (an icon
  button), which opens it as a Filled panel. While a panel is filled already there is none:
  Open panel then opens the other as big. Each panel's own component fills the frame, and
  keeps it current while it shows: `SessionPreview`, `RunnerPreview`, `TerminalPreview`,
  `ProblemsPreview`. `actions` is a snippet of small buttons at the row's left end; one
  that goes somewhere calls `panelPreview.close()` first, and one that opens the panel is
  `panelPreview.openPanel(id)`.
- Rows are `PreviewRow` in a named `role="list"` (the Runner's, with a method badge, are its
  own): a button across the card, whose name says what it shows and what a click does
  ("createPet 201: Open Session panel"). They are buttons in a card, not a list of
  rows ([`use:rovingList`](#userovinglist)), in look and from the keyboard: hover is
  `--hover`, focus `--focus-ring`, and each is a Tab stop, with no arrow keys. An empty
  panel's preview has one sentence instead, a `<p class="about">`.

| Preview | Lists |
| --- | --- |
| Session | Global variables by name, never their values, then named exchanges with their status |
| Runner | up to 6 requests with method, name and state; when there are more, failed and sending first, the one being sent always among them. Its buttons run in place, with the Runner panel closed: Run again (with no Run yet, Run and the active tab's file, cut off when long, or none without a tab), Re-run failed when the panel has it, and only Stop while a Run goes |
| Terminal | each Terminal's number, tab text and Running or Ready, then the active one's last 6 lines, read only while this shows; it never starts one |
| Problems | the first 5, Portability notes left out, with file and line |

What a click does in the Panel previews other than the Runner's; all but copying close it:

- **Session**: a Global variable's row copies its value, and says Copied (no toast) until
  another is copied or the preview closes. A named exchange's opens the Session panel.
- **Terminal**: a row shows that Terminal, with focus in it. New Terminal and Start Agent
  run their commands. They are 4 px narrower than other small buttons, so that the bottom
  row fits inside the card.
- **Problems**: a row opens the file view at the line, in the Preview tab.

### CheckStrip

`CheckStrip.svelte`. The pre-send checks above a request's sections: one entry per
problem the request would be sent with, each with its quick fixes as `.btn.small.ghost`
buttons under the message, then its notes. The kinds (`Check` in `src/lib/checks.ts`):
a problem the core found reading its source (`problem`: the line and the parser's
message, a missing `< file` among them), an Undefined variable ("`{{token}}` is
undefined, used in Headers and Authorization", with its fixes; ARCHITECTURE §10), an
Auth configuration a `{{$auth.…}}` reference names that the selected environment
doesn't have (`authConfiguration`: "No Auth configuration `api` in environment
**dev**, used in Authorization: the request can't be sent", with "Open Environments",
which opens the Environments modal on that environment's Auth configurations; with no
environment selected, "Choose environment"), an
environment the request's folder doesn't define (`envMissing`), a `# @name` other
requests in the file share (`duplicateName`), and the portability notes (`portability`:
how many lines behave differently in VS Code or Rider, and a Request variable Rider
refuses to send), only for the editors turned on in Settings → Portability. Notes show
info-toned (`li.note`), or as warnings at the warning level (Settings → Portability).

- Props: `checks` (`Check[]` from `src/lib/checks.ts`; empty renders nothing) and
  `onfix(check, fix)`. It is a `region` named "Pre-send checks", with a list item per
  entry. It never blocks sending itself: a missing Auth configuration is what the core
  refuses to send, and the strip says so beforehand.
- Warning-toned and boxed like an inline [Banner](#banner), but a list: a Banner is one
  message with one set of actions. More than three entries scroll inside it.
- A new kind of check is a new `Check` variant, rendered in its own `{#if check.kind}`
  branch, with its own fixes.

### Acquired token

`AuthConfigurationStatus.svelte`, under the Auth configuration a request refers to (the
Auth editor's OAuth 2.0 pane): the status (held, until when, expired, none), one token
action, *Get token* (always asks the identity provider for a new token, replacing the one
held; sends still reuse or refresh it), a `.btn.small` *Cancel* in its place, at its
width, while it runs, and the *Last token request* link (`TokenRequestView.svelte`). A failure takes the status's slot, red,
as an `alert`; an identity provider's refusal is read out by its OAuth error code
(`tokenFailureText`: "Unknown client (invalid_client)").

`AuthConfigurationTest.svelte`, the configuration's header in the Environments modal:
one line, cut short with the whole in its tooltip, then *Last token request* and *Test*.
*Test* gets a new token with the values in the form, saved or not, and saves nothing;
the line then says what it found ("Works · access token · expires in 1 h", "…
· save to use it" when tested with edits, a refusal in red) until the form changes, and
otherwise whether a token is held for the saved configuration, or for the edits ("Works
with these edits · save to use it"). With problems in the form, *Test* points at them as
Save does ("1 problem in api: Token URL", focus in the field) and asks nothing.

`SessionAcquiredTokens.svelte`, the Session panel's Acquired tokens section: a row per
token held (`role="list"` table like the panel's others: Auth configuration, Environment,
*Env file in* only when folders below the root have env files, Status), the one a send
uses first. The status is `heldTokenText` ("Expires in 42 min", "Held for this Session",
"Expired", each with " · refreshable" when a refresh token is held), followed by the
muted mark " · not used by sends" (tooltip: why) on a token whose values the saved
configuration no longer has. Each row has an icon-only *Discard* (trash; Delete on the
focused row, and the row's menu), and the section's heading button is *Clear Acquired
tokens*. No token value is shown, masked or not, and a row has nothing to copy or open:
Enter does nothing.

### Auth configuration form

`AuthConfigurationForm.svelte`, in the Environments modal beside the list of an
environment's Auth configurations (a `role="listbox"`, each option the name, the grant
and a mark for problems or read-only, its reason in the tooltip). Its fields come in
sections (`SECTIONS` in `src/lib/authConfiguration.ts`: Endpoints, Client, Token, Custom
request parameters, the last a [DisclosureButton](#disclosurebutton)). Under each field
is one line, its slot: a short muted `hint` (what the field is for), or the problem over
it, red for an error and amber for a warning (`problemTone`), so a problem moves
nothing. An [InfoTip](#infotip) on the label (`help`) only where the hint can't say it
all (*$auth.token returns the ID token*). The rhythm: a label `--space-1` from its
field and the field from its hint, fields `--space-4` apart, sections `--space-6`, so a
hint never runs into the next field's label; switches follow it too (label and switch
on one row, the hint under them). A configuration created in this window
shows its problems only once a field is left or Save is tried; Save refuses while a new
or edited configuration has errors, saying "N problems in …" in the footer and focusing
the first. *New Auth configuration* (`NewAuthConfiguration.svelte`) is a Modal shaped
like Rename: the name, checked as typed in its slot, and the grant.

## Floating UI

### Popup layer

`src/lib/popup/`. Everything that floats renders into one layer at the end of `<body>`
(z-index 400, above modals and toasts) with one surface style (`.popup-surface` and the
`--popup-*` tokens in `app.css`). Select lists, menus, header suggestions, tooltips and
CodeMirror's tooltips and autocomplete all use it.

To build a new popup, use the `use:popup` action (`popup.ts`) on an element with
`class="popup-surface"`, inside an `{#if open}` block where it is the only top-level node.
Options: `anchor` (an element, or a fixed rect such as a pointer position), `align`,
`gap`, `matchWidth`, `onclose(reason)` with `"escape"`, `"outside"` or `"blur"`.
It places the element below the anchor (above when only that fits), keeps it on
screen, follows the anchor, and closes on Escape (only the most recently opened popup,
and the modal underneath doesn't see the key), on a click outside, and when the window
loses focus. The caller owns roles, ARIA,
keyboard handling, the open flag and focus. See the comments in `popup.ts` and
`layer.ts`.

### Tooltip

`use:tooltip` (`src/lib/popup/tooltip.svelte.ts`), shown by the one
`TooltipHost.svelte` mounted in `App.svelte`. It replaces `title=`.

- `<button class="icon-btn" aria-label="Refresh" use:tooltip>`: the text is the
  aria-label.
- `<span use:tooltip={text}>`: explicit text, linked as the element's description.
  A `\n` in the text starts a new line (e.g. the status pill: explanation, then version
  and final URL).
- `use:tooltip={() => text | null}`: asked each time it would show, so it can depend
  on the moment (a VarField's text, only while it's cut off).
- `use:tooltip={null}` or `""`: none. A component forwarding an optional tooltip prop
  passes `prop ?? null`, because `undefined` means "use the aria-label".
- Components can't take `use:`, so owned controls that wrap a button expose a prop
  (`Select tooltip=`, `Checkbox tooltip=`, `Toggle title=`).
- It shows after 400 ms on hover or keyboard focus. Any key, a scroll or leaving the
  window hides it; Escape hides it without being consumed.
- It lies over every popup, so a control inside one (a panel preview) can have one.
- A tooltip on an element that can't take focus (a span) is only reachable with a
  pointer, so don't put anything essential only there. Where a word in a line of text holds more
  (the OpenAPI import footer's "3 environments", whose tooltip names them), make that
  word a `<button type="button">` set as the line's text (`all: unset`, a dotted
  underline, the focus ring inside it, from the focus marks): in the Tab order, the tooltip shows on focus and
  at once on a click (`revealTooltip`), and the text is its description through
  `aria-describedby` on a hidden node outside any `role="status"` line, as
  [InfoTip](#infotip) does.

### InfoTip

`InfoTip.svelte`. An ⓘ button (`.icon-btn.small`) at the end of a short help line,
holding the rest of the help: its [Tooltip](#tooltip) shows on hover or keyboard focus,
and at once on a click (`revealTooltip`). The text is also its description (a hidden
node), so a screen reader hears it with the name. Props: `text` (`\n` starts a new line)
and `label` (its accessible name, "About OAuth 2.0"). Reserve it for long help: what
can be said in a short line goes in that line, under the field, muted, with no ⓘ. Use
it where the help can't be cut to a line and would otherwise run to several (the
compact Authorization editor's OAuth 2.0 and Bearer Token help, the Auth configuration
form's *$auth.token returns the ID token*, Production and Colour in the Environments
modal); never for something the user must read to get the task done, and keep a link
(Open Environments) on the line itself, not in the tip.

## Tokens

New controls use the tokens in `src/app.css` `:root` rather than literal sizes:
`--control-h` (30px), `--control-h-sm` (24px), `--control-h-icon` (26px) and
`--control-h-icon-sm` (22px) for heights; `--input-pad-x` (9px) for a text field's inset;
`--modal-w-form` (640px) for the width of a Modal `size="form"`;
`--space-1` to `--space-6` and `--space-8` (4px to 32px on a 4px grid) for spacing, and
also for the size of small fixed elements that are not controls (a badge's height, a
Toggle's track); `--bar-pad-y`, `--bar-pad-start` and `--bar-pad-end` for the inset shared
by the bars above the response body (its toolbar, the JSONPath filter row, the editor's
find bar), so their edges line up; `--radius` and `--radius-sm`;
`outline: var(--focus-ring); outline-offset: var(--focus-ring-offset)` for focus, on
`:root[data-focus-marks] .x:focus` (`:global(:root[data-focus-marks]) .x:focus` in a
component), never `:focus-visible`: the app decides when keyboard focus is drawn
(`src/lib/focusMarks.ts`, ADR-0002). Text fields use plain `:focus`, as their ring is
always on. A control flush against an edge that clips, such as a tab in the scrolling
tab strip, uses `outline-offset: var(--focus-ring-inset)` so none of the ring is cut
off. A row of a list shows focus with the thinner `--focus-ring-row` and
`--focus-ring-row-offset`, a selection with a `--accent-soft` background-color and
hover with `--row-hover` as a background-image, so a row can show all three; and the `--popup-*` tokens for floating surfaces
(`--popup-card-min-width` and `--popup-card-max-width` size a variable's hover card). Colours
come from the theme tokens (`--panel`, `--border`, `--text`, `--accent`, `--danger` and
so on; `--on-accent` for text and marks on a solid accent or danger fill), so a control
works in the light and dark themes without its own rules.

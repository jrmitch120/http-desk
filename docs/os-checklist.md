# Manual OS rendering check

Playwright runs the UI tests in Chromium only, but HttpDesk ships in three webviews:
WebView2 (Windows, Chromium-based), WKWebView (macOS, WebKit) and WebKitGTK (Linux,
WebKit, usually the furthest behind). This checklist covers what the automated tests
can't: that each screen looks and behaves the same in all three. See
[controls.md](controls.md) for the controls it refers to.

Run it before a release, and after a change to `src/app.css`, the fonts, an owned
control or the popup layer.

## How to run it

1. On each OS, run the app (`pnpm tauri dev`, or the release bundle). The browser dev
   server (`pnpm dev`) is Chromium or whatever browser you open it in, so it doesn't
   count.
2. Open a workspace with a few `.http` files: a request with query params, headers,
   Bearer auth and a JSON body; one with a form body; one with a multipart body that
   includes a file part. An environment file with a Secret, and an OpenAPI spec to
   import.
3. Go through the screens below in the dark theme, then the light theme, side by side
   with the same screen on another OS (or screenshots of it). Note anything that
   differs, beyond the window chrome and the platform wording that's meant to differ
   (ADR-0002).

## Everywhere

- [ ] Text is Inter and code (URL bar, editors, methods) is JetBrains Mono, at the same
      size and weight on all three. Arrows, ⌘ and other symbols outside the bundled
      Latin subsets come from system fonts; that's expected. Editors draw `=>`, `!=` and
      `<=` as separate characters, not ligatures (#118).
- [ ] Tabbing shows the same 2px blue focus ring on buttons, inputs, switches, checkboxes,
      segmented options and the split separators.
- [ ] After clicking an Explorer row, the Down arrow moves a thin blue ring to the next
      row; clicking a row shows no ring (#189).
- [ ] Scrollbars (sidebar tree, long response, Settings) are the thin themed ones, not
      the OS default.
- [ ] Hovering an icon-only button shows the styled tooltip after a short delay, never
      an OS tooltip.

## Main window

- [ ] Welcome screen (no workspace open): recent workspaces list and buttons.
- [ ] Top bar: environment Select (open it: themed list, check on the current one; ⌘⌥E /
      Ctrl+Alt+E opens it, also from inside an editor, and on a layout where AltGr+E types
      € it still types €; the window title ends with the chosen environment), and
      the Settings button. No sidebar button (the sidebar collapses from its own
      header). No theme button: View → Theme (System / Light /
      Dark, with a check on the current one) and Settings → Theme switch it. No
      panel buttons.
- [ ] Bottom bar: a thin strip along the bottom of the content area, below the panel
      area, in both themes and at 50% and 150% zoom; the sidebar runs down beside it. At its
      left end Session, Terminal, Problems and Runner, evenly spaced and always there, also
      before any Run and with no Terminal; the active file's facts, Portability, History and
      Scripts at the right. A click on a slot shows its panel, and its slot gets an accent edge and
      background; another hides it, wherever focus is. Start a Run, a Terminal with a
      program in it, and open a workspace with a broken `.http` file: "▶ 1/3" then "✓ 3"
      over a progress line, the Terminals' count (in the text colour while the program
      runs) and the Problems count in the warning colour show after the names, and no slot
      moves during the Run. Pointing at one shows its Panel preview above it, which the pointer can move
      into; crossing the bar shows none. In the Runner's, Run again and Stop work with the
      panel closed, and the rows follow the Run. In the others, a click on a Global variable
      copies its value, one on a Terminal puts focus in it, and one on a problem goes to its
      line. Open panel at full size, at the end of each, opens the panel over the request and
      response; over it, the other Panel previews have no such button and their Open panel shows
      that panel as big. The panel header's button, a double-click on the header's empty part,
      a request tab, a request in the Explorer, Send, View → Response Position and a problem each bring the request back,
      with the panel the size it had. With reduced motion set in the OS, neither the preview nor
      the panel slides. On a Windows touchscreen, the first tap on a slot shows its preview,
      each button and row in it can be tapped, and a tap elsewhere closes it. At the smallest
      window all four slots fit, and each preview is inside the window. Typing in a request doesn't make the Problems count flicker; it follows a
      moment after you stop.
- [ ] Sidebar: tree with method badges lined up, search box with its results list, and
      the context menu on a request (right-click, and Shift+F10).
- [ ] Edit menu: right-click a text input, the URL bar, a value field and the response
      body: the app's menu (Cut, Copy, Paste, Select all), never the OS one. Paste
      something copied in another app into each (no permission prompt or "Paste"
      callout), and Copy from the app into another app.
- [ ] Tab bar: method badges, the unsaved dot, overflow when many tabs are open.
- [ ] Sidebar separator and request/response separator: drag, arrow keys,
      double-click to reset. Same hover highlight on both. Check the vertical layout too.
- [ ] Collapse and open the sidebar with ⌘B / Ctrl+B, View → Show Sidebar and the
      Collapse sidebar button at the end of its header (after a divider; its tooltip
      shows ⌘B / Ctrl+B): collapsed, a thin rail with Explorer and History icons in the
      sidebar's colours, in both themes, the view it was last on in the text colour and
      the other muted (no bar beside it).
      The sidebar comes back at its width, and the menu item's tick follows ("open").
      View → Show Sidebar shows ⌘B on macOS (pressing ⌘B toggles once, not twice), Ctrl+B
      in the label on Windows, and no shortcut on Linux. Collapsed, it stays collapsed
      after a restart; ⌘P / Ctrl+P opens it with the search box focused.
- [ ] Sidebar rail: clicking Explorer or History opens the sidebar on that view; ⌘B /
      Ctrl+B opens it on the marked one. Tab reaches both rail buttons, and VoiceOver /
      Narrator / Orca reads the rail as "Sidebar" navigation with the marked one current.
      Collapsing with focus in the sidebar leaves focus ringed on the marked rail button.
- [ ] Drag the sidebar's separator past its minimum width: it stops at the minimum, then
      snaps to the rail about halfway further, and stays on release. Drag the rail's
      edge outward: the sidebar opens at its last width. At the minimum width the
      Explorer's buttons wrap onto a second row, Collapse sidebar at its end; on
      History, Collapse sidebar stays at the end of the first row. Hover each of the
      header's buttons: the hover background is even on all four sides of its icon.
- [ ] Move the response with ⌥⌘R / Ctrl+Alt+R, View → Toggle Response Position and the
      move button at the right end of the response status bar: the response moves between
      the right and below, the View → Response Position tick follows, and the choice
      stays after a restart. The button's icon shows where a click moves the response,
      and it has a background only on hover, in either position. View → Toggle Response
      Position shows ⌥⌘R on macOS (pressing ⌥⌘R moves it once, not twice), Ctrl+Alt+R
      in the label on Windows, and no shortcut on Linux.
- [ ] Focus Explorer (⇧⌘E / Ctrl+Shift+E) and Focus History (⇧⌘H / Ctrl+Shift+H), from
      the URL bar with the sidebar collapsed: each opens it on its view with a row ringed,
      and the arrow keys move from there. Each runs once on macOS, not twice.

## Terminal

The browser tests run a fake Terminal, and the IPC tests a real PTY with `/bin/sh` or
`cmd.exe`. Only the app itself, on each OS, shows a real shell in the real webview.

- [ ] Ctrl+` (Control on macOS too) and View → Toggle Terminal Panel show the Terminal
      panel with a prompt in the workspace folder (`pwd`), in your login shell (`echo
      $SHELL`, your aliases and PATH; on Windows PowerShell 7 if installed, else Windows
      PowerShell). Ctrl+` again from inside hides it and focus returns where it was.
- [ ] A full-screen program (`vim`, `htop`, `less`, `claude`) draws correctly, in colour,
      and redraws when the panel or the window is resized, and when the panel is made to
      fill the content area (from its header, and from its Panel preview) and restored; `stty size` matches what you see.
- [ ] `printf 'é ✓ 😀 ┌─┐\n'` shows each character, and `yes | head -n 200000` scrolls by
      with the window still responsive. `yes` alone, left running for a minute, keeps
      the window responsive and the app's memory level, and Ctrl+C stops it at once.
- [ ] The mouse works in a full-screen program (`vim` with `:set mouse=a`, `htop`), also
      right of column 95, where a click is reported in bytes that aren't text.
- [ ] A tab is named after what was typed: `npm run dev` (or any CLI that is a script
      run by `node` or `python`) is `npm`, not `node`; `cat file | less` is `less` and
      is asked about before quitting; `vim script.sh` is `vim`. (macOS reads another
      process's arguments with `KERN_PROCARGS2` and its group with `proc_listpgrppids`:
      nothing but the app itself on macOS exercises those.)
- [ ] Terminal titles, with a real titling program: `claude` (which titles itself as it
      works) puts its title on the tab at once, and the tab follows it as it changes;
      the tooltip gives the full title and ` — claude`. A Terminal name still wins, and
      clearing it shows `claude`'s current title.
- [ ] macOS and Linux: a prompt that sets a title (`printf '\e]0;me@host: ~\a'`, or an
      oh-my-zsh or bash `PROMPT_COMMAND` title) leaves the tab saying `zsh`/`bash`.
      Quitting `claude` gives the tab back to the shell's name, and running `vim` next
      shows `vim`, not the old title; so does `vim x; less y` once `vim` quits, though
      nothing ran between them. `printf '\e]0;one\ntwo\a'; sleep 5` shows "one two"
      (or "onetwo") on one line while `sleep` runs.
- [ ] Windows (keep-until-cleared, since the foreground can't be seen): in PowerShell,
      `$Host.UI.RawUI.WindowTitle = 'build'` (or `claude`) shows `build` on the tab, and it
      stays after the program or command ends and while others run, until a program sets
      an empty title (`$Host.UI.RawUI.WindowTitle = ''`), which gives the tab back to the
      shell's name. Note whether ConPTY passes the shell's own title changes (`cmd.exe`'s
      `title` command, a PowerShell prompt that sets one) through, since those stay too.
- [ ] Hiding the panel, or switching to Session, Runner or Problems, then showing it
      again shows the same shell with its scrollback.
- [ ] With `sleep 600` running in the Terminal: opening another workspace, reloading the
      page (dev builds) and quitting each leave no `sleep` and no shell behind (`ps`, Task
      Manager). After a restart, no shell starts until the panel is shown.
- [ ] macOS and Linux, with `sleep 600` running in a Terminal: File → Open Recent, the
      window's close button and (macOS) ⌘Q and Dock → Quit each ask first, naming
      `sleep`; Cancel keeps the workspace, the app and the `sleep`. With an unsaved file
      too there is one question, not two. At the shell's prompt, and on Windows, nothing
      is asked.
- [ ] With a Terminal focused, the keys are the shell's: Ctrl+C interrupts `sleep 600`,
      Ctrl+R searches history, Ctrl+W erases a word, Esc and Shift+Tab reach `claude` or
      `vim`, and none of them closes a tab or runs anything in HttpDesk. On Windows and
      Linux, Ctrl+T, Ctrl+S and Ctrl+P do nothing in HttpDesk either.
- [ ] With a Terminal focused, the app's keys still work, once each: on macOS ⌘S, ⌘T, ⌘W
      and ⌘,; on Windows and Linux Ctrl+Shift+S and Ctrl+Shift+E.
- [ ] macOS: ⌘A selects everything in the Terminal, ⌘C copies the selection, ⌘V pastes
      (once, not twice), ⌘K clears it; with focus outside a Terminal ⌘K searches. Edit →
      Copy and Paste work on the Terminal too. Windows and Linux: Ctrl+Shift+C and
      Ctrl+Shift+V copy and paste, and on Linux so do Edit → Copy, Paste and Select All.
- [ ] A right-click on a Terminal opens HttpDesk's menu (Copy, Paste, Select all, Clear,
      New Terminal, Start Agent, Close Terminal, Hide panel), never the webview's, and each item works. Typing accented characters
      (dead keys, AltGr on Windows and Linux, an IME) still works in a Terminal.
- [ ] Explorer: Open in Terminal on a folder starts a Terminal whose `pwd` is that
      folder, and on a file one in the file's folder; the Terminal panel shows with
      focus in the new Terminal.
- [ ] `echo https://example.com/a?b=1 file:///etc/hosts`: ⌘-click (Ctrl-click on Windows
      and Linux) on the https URL opens it in the default browser; a plain click opens
      nothing, and the `file:` URL isn't a link. A URL long enough to wrap (Claude Code's
      login URL) opens whole.

## Request editor

- [ ] Method Select: coloured methods in the list and on the trigger; type `purge` to
      see "Use PURGE"; Escape closes it.
- [ ] URL bar: `{{variable}}` highlighting, the hover tooltip on a variable, and the
      `{{` autocomplete list.
- [ ] Params and Headers: section switch in the header bar, the grid's enable
      checkboxes (including the mixed "Enable all" box), ghost row, delete button,
      descriptions, bulk edit. The header-name suggestions list looks like the URL bar's
      autocomplete.
- [ ] Section tabs: counts, and the OFF badge on a disabled section.
- [ ] Auth: "Authorization type" and "Add to" Selects, the password field.
- [ ] Body: the body type segmented control (and its wrap onto two rows when the pane is
      narrow), the JSON editor with the syntax warning banner, the form grid, the
      multipart grid with its small part type Select, and a file body with its
      "Substitute {{variables}}" checkbox.
- [ ] Request settings: switches, the per-request timeout fields, File variables grid.
- [ ] Banners: change the open file on disk (external change banner with buttons), and
      delete it (orphaned tab banner).

## Response viewer

- [ ] Status badge colours (2xx, 4xx, 5xx), time and size metrics.
- [ ] Body / Headers / Cookies / Timing / Request segmented control: the header count on
      Headers, a cookie count on Cookies only when the response set cookies (and its
      "This response set no cookies" empty state when it didn't), the Timing waterfall,
      and the Request tab's reconstruction note.
- [ ] Pretty / Raw / Preview segmented control (Pretty only for JSON and XML; no switch for plain text); folding, and the find bar (⌘/Ctrl F) in Pretty.
- [ ] An HTML preview, an image preview, and the hex view of a binary response.
- [ ] A failed send (stop the server): the inline error banner.
- [ ] Toasts: copy the response body, save it to a file.
- [ ] A large body, on macOS and Linux especially (WebKit, where `parseSlices.ts`
      supplies `requestIdleCallback`): send a request answering with a 50 MB JSON body.
      "Preparing…", then Pretty shows; scroll it top to bottom with the wheel and by
      dragging the scroll bar, and Raw, wrapped and not. Find a term near the end
      ("Searching…" while it runs), then Find previous; the window keeps responding and
      the text near the end gets coloured within a few seconds. Fold all is off with
      its tooltip pointing to the filter; on a body of a few MB it shows "Folding…"
      and then folds.
- [ ] Long lines (#118): send `GET https://www.google.com/` and page through Raw with
      Page Down and Page Up, wrapped and not. The text doesn't go blank while it's
      redrawn. A faint blink with wrap off is known.
- [ ] Previews from `blob:` URLs, on macOS and Linux especially (the content security
      policy allows `blob:` for them): an HTML page (in its sandboxed frame), an
      image, a PDF and an audio or video file each show. Switch to another tab and
      back: the preview shows again at once.

## Modals

- [ ] Settings: Theme and Response position segmented controls apply live; switches; the number
      fields with a unit (clear one to see the inline error); the TLS-off warning banner;
      Browse… for a certificate path. The theme switch also changes the title bar.
- [ ] Theme: with System chosen, switch the OS between light and dark; the app, the title
      bar and the scrollbars follow.
- [ ] Windows menus (ADR-0011), in Light, Dark and System, with Windows itself set to the
      other mode: open File, Edit, View, Request and Help, the Open Recent submenu, and
      the Alt+Space system menu. Each dropdown, with its disabled items, checkmarks and
      shortcut hints, is in the Theme, as the menu bar strip is. Switch the Theme in
      Settings: the next menu opened follows, without a restart. On System, switch
      Windows between light and dark: the menus follow. Quit on Dark (and on Light) and
      start again: the first menu opened is already in the Theme.
- [ ] Zoom: ⌘= / ⌘- / ⌘0 (Ctrl elsewhere), and ⌘+ (Shift+=) and the keypad's +, step
      the whole window (sidebar, editors, response preview, modals) one level at a time
      between 50% and 150%. View → Zoom In / Zoom Out / Actual Size show ⌘=, ⌘- and ⌘0 on
      macOS (one press steps once, not twice), the shortcut in the label on Windows, and
      none on Linux; they grey out at 150%, 50% and 100%. Quit at 150% and start again:
      the window opens at 150% with no frame at 100% first (on Windows too, where the
      webview is created before the page loads). At 150% and the minimum window size
      (960×600) the TopBar, the Send button and the modals' buttons stay reachable.
- [ ] Environments: the variables grid with the Secret lock and show/hide value, the
      search filter, the private-file warning banner, the "Active" badge.
- [ ] OpenAPI import: File / URL switch, the operation list with group checkboxes in the
      mixed state, deprecated operations, the grouping switch, the warnings banner.
- [ ] A confirm dialog (delete a request) and a prompt (rename one).
- [ ] About HttpDesk (app menu on macOS, Help elsewhere), in the light and dark themes:
      the icon, name, version and copyright; Documentation and Release Notes open in
      the browser; Copy copies "HttpDesk <version> (<os> <arch>)" and shows a toast.
      Help → Report an Issue opens a new GitHub issue with the version filled in.
- [ ] Keyboard Shortcuts, in the light and dark themes: ⌥⌘/ (Ctrl+Alt+/ elsewhere) and
      Help → Keyboard Shortcuts open it, from the editor, the sidebar and the response; on
      macOS the Help item shows ⌥⌘/, and ⇧⌘/ (⌘?) still opens macOS's own Help search.
      ⌘/ · Ctrl+/ in an editor toggles a comment and doesn't open it. The key caps read as
      the OS writes them (⌥⌘/ on macOS, Ctrl Alt / elsewhere), in the title too. The
      filter has focus on open: typing a name or a key ("ctrl+s", "⌘s", "Shift+F8") narrows the list, and "No shortcuts match" shows for nothing. The list
      scrolls with the wheel and trackpad at the minimum window size and at 150% zoom.
      Esc, the close button and ⌥⌘/ · Ctrl+Alt+/ again close it, and focus goes back.

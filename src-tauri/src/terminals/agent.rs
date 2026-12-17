//! Ask agent (ADR-0018): the one line typed into a new Terminal's shell, the user's
//! Agent command with the prompt quoted for that shell, and what counts as the user
//! having typed there first.

/// How a shell takes a word that is exactly the prompt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Quoting {
    /// bash, zsh, sh and any shell not known: single quotes, a single quote as `'\''`.
    Posix,
    /// fish: single quotes, in which a backslash escapes a single quote or another backslash.
    Fish,
    /// `pwsh` and `powershell`: single quotes, a single quote doubled.
    PowerShell,
}

impl Quoting {
    /// The quoting of the shell named `shell` (its program's name without folder or `.exe`).
    pub(super) fn of(shell: &str) -> Self {
        match shell.to_ascii_lowercase().as_str() {
            "pwsh" | "powershell" => Quoting::PowerShell,
            "fish" => Quoting::Fish,
            _ => Quoting::Posix,
        }
    }

    /// `text` as one word the shell reads back unchanged.
    fn quote(self, text: &str) -> String {
        let mut quoted = String::with_capacity(text.len() + 2);
        quoted.push('\'');
        for c in text.chars() {
            match (self, c) {
                (Quoting::Posix, '\'') => quoted.push_str(r"'\''"),
                (Quoting::Fish, '\'' | '\\') => {
                    quoted.push('\\');
                    quoted.push(c);
                }
                // PowerShell ends a single-quoted string at any of these, and reads two as one.
                (Quoting::PowerShell, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') => {
                    quoted.push(c);
                    quoted.push(c);
                }
                _ => quoted.push(c),
            }
        }
        quoted.push('\'');
        quoted
    }
}

/// The line to type: `template` as the user wrote it, with the quoted `prompt` in place of
/// each `{prompt}`, or after a space at its end when it has none. One line whatever the
/// prompt holds: a line break in it becomes a space, and so does any other control
/// character, which a shell would take as a key pressed (Tab completes) rather than as text.
/// With no prompt (Start Agent), [`without_prompt`]: the agent starts as if the user had
/// typed its command.
pub(super) fn line(template: &str, prompt: Option<&str>, quoting: Quoting) -> String {
    const PLACE: &str = "{prompt}";
    let template = template.trim();
    let Some(prompt) = prompt else { return without_prompt(template) };
    let flat: String = prompt.replace("\r\n", " ").chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let quoted = quoting.quote(&flat);
    if template.contains(PLACE) {
        template.replace(PLACE, &quoted)
    } else {
        format!("{template} {quoted}")
    }
}

/// `template` with no prompt to give: each word holding `{prompt}` left out (`{prompt}`,
/// `"{prompt}"`, `--prompt={prompt}`), and so is an option just before such a word, which
/// would take it as its value (`gemini -i {prompt}` is `gemini`; `aider --message {prompt}
/// --yes` is `aider --yes`). Words are split at spaces outside quotes; they are joined by one
/// space. The same as `withoutPrompt` in src/lib/askAgent.ts.
pub(super) fn without_prompt(template: &str) -> String {
    let mut kept: Vec<&str> = Vec::new();
    for word in words(template) {
        if !word.contains("{prompt}") {
            kept.push(word);
            continue;
        }
        let takes_it = kept.last().is_some_and(|before| before.starts_with('-') && !before.contains('='));
        if takes_it && !word.starts_with('-') {
            kept.pop();
        }
    }
    kept.join(" ")
}

/// `text`'s words: split at whitespace, except inside single or double quotes.
fn words(text: &str) -> Vec<&str> {
    let mut words = Vec::new();
    let mut start: Option<usize> = None;
    let mut quote: Option<char> = None;
    for (at, c) in text.char_indices() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c.is_whitespace() => {
                if let Some(from) = start.take() {
                    words.push(&text[from..at]);
                }
                continue;
            }
            None if c == '\'' || c == '"' => quote = Some(c),
            None => {}
        }
        start.get_or_insert(at);
    }
    if let Some(from) = start {
        words.push(&text[from..]);
    }
    words
}

/// Whether `data`, written to a Terminal, is only the emulator answering what a program
/// asked it (where the cursor is, what it is, its colours, whether it has focus), not
/// something the user typed. The page sends both the same way, and a shell that asks as
/// it starts (ConPTY, fish) would otherwise always count as typed into.
pub(super) fn is_report(data: &[u8]) -> bool {
    let mut rest = data;
    if rest.is_empty() {
        return false;
    }
    while !rest.is_empty() {
        match report_len(rest) {
            Some(len) => rest = &rest[len..],
            None => return false,
        }
    }
    true
}

/// The length of the report `data` starts with, if it starts with one.
fn report_len(data: &[u8]) -> Option<usize> {
    const ESC: u8 = 0x1b;
    match data {
        // CSI: parameters, intermediates, then what kind it is. A cursor position (R), device
        // attributes (c), a status (n), a mode (y), a window size (t), focus in and out (I, O).
        // Shift or Ctrl with F3 (`ESC [ 1 ; N R`) has a cursor position's shape, so that key
        // alone in the first moments isn't counted as typing: rare enough to leave.
        [ESC, b'[', body @ ..] => {
            let params = body.iter().take_while(|b| (0x30..=0x3f).contains(*b)).count();
            let inter = body[params..].iter().take_while(|b| (0x20..=0x2f).contains(*b)).count();
            let kind = *body.get(params + inter)?;
            matches!(kind, b'R' | b'c' | b'n' | b'y' | b't' | b'I' | b'O').then_some(2 + params + inter + 1)
        }
        // OSC (a colour) and DCS (a setting, the emulator's version): up to BEL or ESC \.
        [ESC, b']' | b'P', body @ ..] => {
            let mut at = 0;
            while at < body.len() {
                match body[at] {
                    0x07 => return Some(2 + at + 1),
                    ESC if body.get(at + 1) == Some(&b'\\') => return Some(2 + at + 2),
                    ESC => return None,
                    _ => at += 1,
                }
            }
            None
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // fish reads `\'` and `\\` inside single quotes as a quote and a backslash, so POSIX
    // quoting would give back a prompt's `\\` as one backslash. Real shells: ipc_tests/ask_agent.rs.
    #[test]
    fn fish_gets_a_quote_and_a_backslash_escaped_with_a_backslash() {
        let typed = line("claude {prompt}", Some(r"it's C:\temp\x $HOME `id`"), Quoting::of("fish"));
        assert_eq!(typed, r"claude 'it\'s C:\\temp\\x $HOME `id`'");
    }

    #[test]
    fn fish_gets_the_prompt_flattened_to_one_line_and_appended_without_a_place() {
        let typed = line("agent --go", Some("first\nsecond\tthird"), Quoting::of("fish"));
        assert_eq!(typed, "agent --go 'first second third'");
    }

    // Start Agent: no prompt at all, so the agent starts as if typed by hand, not with `''`,
    // and an option that would take the prompt as its value goes with it.
    #[test]
    fn with_no_prompt_the_command_is_typed_without_its_place_or_the_option_taking_it() {
        let cases = [
            ("claude {prompt}", "claude"),
            ("codex {prompt}", "codex"),
            ("gemini -i {prompt}", "gemini"),
            ("copilot -i {prompt}", "copilot"),
            ("aider --message {prompt} --yes", "aider --yes"),
            ("agent -p \"{prompt}\" --model x", "agent --model x"),
            ("agent --prompt={prompt} --go", "agent --go"),
            ("agent --verbose --prompt={prompt}", "agent --verbose"),
            ("agent \"Look at {prompt} now\" --go", "agent --go"),
            ("  agent   --go  ", "agent --go"),
            ("agent --go", "agent --go"),
        ];
        for shell in ["zsh", "fish", "pwsh"] {
            for (template, typed) in cases {
                assert_eq!(line(template, None, Quoting::of(shell)), typed, "{template} in {shell}");
            }
        }
    }
}

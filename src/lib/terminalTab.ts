/** What a Terminal's tab says before its shell has started, or when it couldn't. */
const UNNAMED = "Terminal";

/** The longest Terminal title kept, in characters. */
const TITLE_MAX = 256;
/** Control characters (C0, DEL, C1) other than the whitespace ones (tab to carriage return), which become spaces. */
const CONTROL = /[\x00-\x08\x0e-\x1f\x7f-\x9f]/g;
/**
 * Invisible formatting characters (Unicode Cf: bidi controls, zero-width
 * characters, byte order marks, tags), but for what emoji are made of: the
 * zero-width joiner, and the tags of a flag like England's (🏴 then tags then the
 * cancel tag), which is matched whole to be kept.
 */
const FORMAT = /(\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F})|(?!‍)\p{Cf}/gu;

/**
 * A title a program set, as the tab may show it. It is text from the Terminal's
 * output, so untrusted: control characters and invisible formatting characters
 * are removed, line breaks and runs of whitespace become single spaces, and it is
 * trimmed and capped at 256 characters. Null when nothing is left: no title.
 */
export function cleanTitle(raw: string): string | null {
  const clean = raw
    .replace(CONTROL, "")
    .replace(FORMAT, (_, flag: string | undefined) => flag ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(clean).slice(0, TITLE_MAX).join("").trimEnd() || null;
}

/** What decides a Terminal's tab. */
export interface TerminalTabFacts {
  /** The Terminal name the user gave it (GLOSSARY "Terminal name"); null: none. */
  name: string | null;
  /** The last Terminal title a program in it set (GLOSSARY "Terminal title"), cleaned (`cleanTitle`); null: none. */
  title: string | null;
  /** The program running in its foreground (`claude`); null while only the shell runs, and always on Windows. */
  program: string | null;
  /** Its shell's name (`zsh`), once the shell has started. */
  shell: string | null;
  /** Whether the foreground program can be seen: on macOS and Linux, not on Windows. */
  foregroundSeen: boolean;
}

/** What a Terminal's tab says. */
export interface TerminalTab {
  /** The tab's text, which is also its accessible name: "api server", "claude", "zsh". */
  text: string;
  /** Its tooltip: the text in full, and the running program when the text isn't it ("api server — npm"). */
  tooltip: string;
}

/**
 * A Terminal's tab, from what is known of the Terminal: the first of its Terminal
 * name, its Terminal title, the program running in it and its shell, else
 * "Terminal". Where the foreground can be seen, a title counts only while a
 * program other than the shell runs: a shell's own title is ignored.
 */
export function terminalTab({ name, title, program, shell, foregroundSeen }: TerminalTabFacts): TerminalTab {
  const shownTitle = foregroundSeen && program === null ? null : title;
  const text = name ?? shownTitle ?? program ?? shell ?? UNNAMED;
  return { text, tooltip: program !== null && program !== text ? `${text} — ${program}` : text };
}

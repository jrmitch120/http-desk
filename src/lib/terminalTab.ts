/** What a Terminal's tab says before its shell has started, or when it couldn't. */
const UNNAMED = "Terminal";

/** What decides a Terminal's tab. */
export interface TerminalTabFacts {
  /** The Terminal name the user gave it (GLOSSARY "Terminal name"); null: none. */
  name: string | null;
  /** The program running in its foreground (`claude`); null while only the shell runs, and always on Windows. */
  program: string | null;
  /** Its shell's name (`zsh`), once the shell has started. */
  shell: string | null;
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
 * name, the program running in it and its shell, else "Terminal".
 */
export function terminalTab({ name, program, shell }: TerminalTabFacts): TerminalTab {
  const text = name ?? program ?? shell ?? UNNAMED;
  return { text, tooltip: program !== null && program !== text ? `${text} — ${program}` : text };
}

// The Terminal panel's hint about Agent instructions (#364, ADR-0017): the first time
// a Terminal starts in a workspace without them, the panel says agents there don't
// know about `httpdesk` yet, until the user adds them or dismisses the hint. The
// dismissal is kept per workspace in the settings (`agentHintDismissed`), never in
// the workspace's files.
import type { AgentInstructionsPlan } from "./types";

/** What the hint needs from the app (the store). */
export interface AgentHintHost {
  /** The open workspace's folder. */
  root(): string | null;
  /** The workspaces where the hint was dismissed. */
  dismissed(): string[];
  /** Keeps `roots` as the workspaces where the hint was dismissed. */
  saveDismissed(roots: string[]): Promise<boolean>;
  /** What Add Agent Instructions… would write in the workspace folder. */
  plan(): Promise<AgentInstructionsPlan>;
}

/**
 * Whether a workspace has the Agent instructions (GLOSSARY): its folder's AGENTS.md
 * holds the marked block. The plan adds the block to an AGENTS.md without one (or
 * creates the file), and replaces one already there.
 */
export function hasAgentInstructions(plan: AgentInstructionsPlan): boolean {
  return !plan.files.some((f) => /(^|[\\/])AGENTS\.md$/.test(f.path) && f.change !== "replace");
}

/**
 * The Agent instructions text, while the workspace doesn't have them: the block the plan
 * would put in AGENTS.md holds it (the shell keeps the one copy). Null while it has them.
 */
export function missingAgentInstructions(plan: AgentInstructionsPlan): string | null {
  if (hasAgentInstructions(plan)) return null;
  const agents = plan.files.find((f) => /(^|[\\/])AGENTS\.md$/.test(f.path));
  const inner = agents?.text.match(/<!-- httpdesk -->\r?\n([\s\S]*?)\r?\n<!-- \/httpdesk -->/);
  return inner?.[1].trim() || null;
}

export class AgentHint {
  /** The Terminal panel shows the hint. */
  shown = $state(false);
  /** The workspace's first Terminal started: whether to show it was decided. */
  private asked = false;

  constructor(private readonly host: AgentHintHost) {}

  /** A Terminal started: the first in the workspace shows the hint, if it applies. */
  async terminalStarted(): Promise<void> {
    if (this.asked) return;
    this.asked = true;
    const root = this.host.root();
    if (!root || this.host.dismissed().includes(root)) return;
    let plan: AgentInstructionsPlan;
    try {
      plan = await this.host.plan();
    } catch {
      return;
    }
    // Another workspace opened meanwhile.
    if (this.host.root() !== root || !this.asked) return;
    this.shown = !hasAgentInstructions(plan);
  }

  /** The user dismissed it: it doesn't show again in this workspace. */
  async dismiss(): Promise<void> {
    const root = this.host.root();
    this.shown = false;
    if (!root) return;
    const dismissed = this.host.dismissed();
    if (!dismissed.includes(root)) await this.host.saveDismissed([...dismissed, root]);
  }

  /** The Agent instructions were added: the workspace has them now. */
  added(): void {
    this.shown = false;
  }

  /** Another workspace opened: its first Terminal decides afresh. */
  reset(): void {
    this.shown = false;
    this.asked = false;
  }
}

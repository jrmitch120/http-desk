// After Generate or Replace in the Import wizard (OpenApiImport.svelte): the toast that says
// what was written. The workspace's environment is left as it is, and the toast offers no
// other: switching would leave other files' variables undefined.
import { counted } from "./http";

export interface Generated {
  requests: number;
  /** The Output folder's name. */
  folder: string;
  /** The environments the import created (not those the workspace had). */
  newEnvironments: readonly string[];
  /** A Fixed URL import: its environments only hold credentials. */
  fixed: boolean;
  /** Replace, over the import the folder held. */
  replaced?: boolean;
}

/**
 * The success toast after Generate, one line: "Generated 5 requests in swagger-petstore · 3
 * environments added."; after Replace, "Replaced the import in swagger-petstore: 3 requests
 * · staging added.". One new environment is named, as the wizard's footer names it.
 */
export function generatedMessage({ requests, folder, newEnvironments, fixed, replaced }: Generated): string {
  const n = newEnvironments.length;
  const envs = !n
    ? ""
    : fixed
      ? ` · added ${n === 1 ? `a ${newEnvironments[0]} environment` : counted(n, "environment")} for your credentials`
      : ` · ${n === 1 ? newEnvironments[0] : counted(n, "environment")} added`;
  const lead = replaced ? `Replaced the import in ${folder}: ${counted(requests, "request")}` : `Generated ${counted(requests, "request")} in ${folder}`;
  return `${lead}${envs}.`;
}

/**
 * The warning toast after an import wrote its files (`warnings` non-empty): the first warning
 * as a sentence, then how many more. The core lists the one to act on first (the redirect
 * URL to register), so it is the one shown.
 */
export function warningsMessage(warnings: readonly string[]): string {
  const first = /[.!?]$/.test(warnings[0]) ? warnings[0] : `${warnings[0]}.`;
  const more = warnings.length - 1;
  return more ? `${first} And ${more} more ${more === 1 ? "warning" : "warnings"}.` : first;
}

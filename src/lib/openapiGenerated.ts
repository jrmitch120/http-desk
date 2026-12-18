// After Generate in the Import wizard (OpenApiImport.svelte): the environment the
// workspace should use, so the first Send goes to the import's server, and the toast
// that says what was written.
import { counted } from "./http";

/**
 * The environment to switch to after an import wrote `written` (in the import's order),
 * or null to stay on `active`: the import's first, unless `active` is one the import
 * wrote and it has the import's base URL variable (`hasBaseUrl`).
 */
export function environmentAfterImport(active: string | null, written: readonly string[], hasBaseUrl: (env: string) => boolean = () => true): string | null {
  if (!written.length) return null;
  if (active && written.includes(active) && hasBaseUrl(active)) return null;
  return written[0];
}

export interface Generated {
  requests: number;
  /** The Output folder's name. */
  folder: string;
  /** The environments the import created. */
  newEnvironments: readonly string[];
  /** A Fixed URL import: its environments only hold credentials. */
  fixed: boolean;
  /** The environment switched to (`environmentAfterImport`), if any. */
  switchedTo: string | null;
}

/** The success toast after Generate: one line, "Generated 5 requests in swagger-petstore · 3 environments added." */
export function generatedMessage({ requests, folder, newEnvironments, fixed, switchedTo }: Generated): string {
  const n = newEnvironments.length;
  const envs = !n ? "" : fixed ? ` · added ${n === 1 ? `a ${newEnvironments[0]} environment` : counted(n, "environment")} for your credentials` : ` · ${counted(n, "environment")} added`;
  const using = switchedTo ? ` Now using ${switchedTo}.` : "";
  return `Generated ${counted(requests, "request")} in ${folder}${envs}.${using}`;
}

import { createBunnyAgentTools, type BunnyToolFactoryDeps } from "./bunny-tools.js";
import type { AgentTool } from "../vendor-upstream/minimax-code/index.js";

/**
 * Formal Tool Registry Builder (H6): builds deduplicated, role-filtered tool registry
 * merging builtin Bunny/Harness tools + enabled Plugin V1 MCP tools.
 */
export function buildLocalToolRegistry(deps: BunnyToolFactoryDeps, options: {
  mcpTools?: AgentTool[];
  disallowedTools?: string[];
} = {}): AgentTool[] {
  const builtin = createBunnyAgentTools(deps);
  const deny = new Set(options.disallowedTools ?? []);
  const seen = new Set<string>();
  const out: AgentTool[] = [];

  for (const t of [...builtin, ...(options.mcpTools ?? [])]) {
    if (deny.has(t.name) || seen.has(t.name)) continue;
    seen.add(t.name);
    out.push(t);
  }
  return out;
}

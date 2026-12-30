import path from "node:path";
import type {
  DiscoveredAgent,
  MigrationWarning,
  PlannedFileAction,
} from "../types.js";
import { serializeFrontmatter } from "../utils/frontmatter.js";
import { slugify } from "../utils/paths.js";

const BUILTIN_AGY_AGENTS = new Set([
  "self",
  "research",
  "browser",
  "image-generator",
]);

const CLAUDE_TO_AGY_TOOLS: Record<string, string[]> = {
  read: ["read_file"],
  glob: ["read_file"],
  grep: ["read_file"],
  ls: ["read_file"],
  edit: ["edit_file"],
  multiedit: ["edit_file"],
  notebookedit: ["edit_file"],
  write: ["write_file"],
  bash: ["run_command", "manage_task"],
  websearch: ["search_web"],
  webfetch: ["search_web"],
  task: ["invoke_subagent"],
  agent: ["invoke_subagent"],
};

function mapClaudeModel(model: unknown): string | undefined {
  if (typeof model !== "string") return undefined;
  const lower = model.toLowerCase();
  if (lower.includes("haiku")) return "flash";
  if (lower.includes("opus")) return "pro";
  if (lower.includes("sonnet") || lower === "inherit") return "inherit";
  return undefined;
}

function parseToolsField(raw: unknown): string[] {
  if (typeof raw === "string") {
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === "string")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export interface TranslateAgentsInput {
  agents: DiscoveredAgent[];
  agyGlobalAgentsDir: string;
  workspaceDir?: string;
}

export function translateAgents(input: TranslateAgentsInput): {
  actions: PlannedFileAction[];
  warnings: MigrationWarning[];
} {
  const actions: PlannedFileAction[] = [];
  const warnings: MigrationWarning[] = [];

  for (const agent of input.agents) {
    let name = slugify(agent.name);
    if (BUILTIN_AGY_AGENTS.has(name)) {
      const prefixed = `claude-${name}`;
      warnings.push({
        severity: "warn",
        category: "agents",
        sourcePath: agent.sourcePath,
        message: `Agent name '${name}' collides with a built-in Antigravity agent; renamed to '${prefixed}'.`,
      });
      name = prefixed;
    }

    const description =
      typeof agent.frontmatter.description === "string" &&
      agent.frontmatter.description.trim()
        ? agent.frontmatter.description.trim()
        : `Migrated Claude Code subagent: ${name}`;

    const rawTools = parseToolsField(agent.frontmatter.tools);
    const mappedTools = new Set<string>();
    const unknownTools: string[] = [];

    for (const tool of rawTools) {
      const cleanKey = tool.split("(")[0].trim().toLowerCase();
      const mapped = CLAUDE_TO_AGY_TOOLS[cleanKey];
      if (mapped) {
        for (const t of mapped) mappedTools.add(t);
      } else {
        unknownTools.push(tool);
      }
    }

    if (unknownTools.length > 0) {
      warnings.push({
        severity: "warn",
        category: "agents",
        sourcePath: agent.sourcePath,
        message: `Omitted unmapped tool(s) from agent '${name}': ${unknownTools.join(", ")}.`,
        suggestion:
          "Antigravity subagents can hang on unknown tool names; review and add native AGY tool names if needed.",
      });
    }

    const model = mapClaudeModel(agent.frontmatter.model);
    const outFrontmatter: Record<string, unknown> = {
      name,
      description,
      subagent: true,
      mainAgent: false,
      ...(mappedTools.size > 0 ? { tools: Array.from(mappedTools) } : {}),
      ...(model ? { model } : {}),
    };

    const targetDir =
      agent.scope === "global"
        ? input.agyGlobalAgentsDir
        : path.join(path.resolve(input.workspaceDir!), ".agents", "agents");

    actions.push({
      kind: "create",
      targetPath: path.join(targetDir, `${name}.md`),
      targetProduct: "agy",
      category: "agents",
      description: `Convert subagent '${agent.name}' to AGY custom agent '${name}'`,
      content: serializeFrontmatter(outFrontmatter, agent.body),
    });
  }

  return { actions, warnings };
}

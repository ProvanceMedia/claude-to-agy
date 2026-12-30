import type {
  ExecutionResult,
  MigrationPlan,
  MigrationWarning,
  ScanResult,
} from "./types.js";
import type { RunManifest } from "./types.js";
import {
  containsEmbeddedSecret,
  redactMcpServer,
  redactObject,
  redactPermissionString,
} from "./utils/redact.js";

const useColor =
  !process.env.NO_COLOR && Boolean(process.stdout.isTTY);

const c = {
  bold: (s: string) => (useColor ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s: string) => (useColor ? `\x1b[2m${s}\x1b[0m` : s),
  green: (s: string) => (useColor ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s: string) => (useColor ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s: string) => (useColor ? `\x1b[31m${s}\x1b[0m` : s),
  cyan: (s: string) => (useColor ? `\x1b[36m${s}\x1b[0m` : s),
};

export function sanitizeScanForJson(scan: ScanResult): ScanResult {
  return {
    ...scan,
    mcpServers: scan.mcpServers.map(redactMcpServer),
    permissions: scan.permissions.map((p) => ({
      ...p,
      raw: redactPermissionString(p.raw),
    })),
  };
}

export function sanitizePlanForJson(plan: MigrationPlan): MigrationPlan {
  return {
    ...plan,
    actions: plan.actions.map((action) => ({
      ...action,
      jsonPayload: action.jsonPayload ? redactObject(action.jsonPayload) : undefined,
      content: action.sensitive ? "***REDACTED (sensitive file)***" : action.content,
    })),
  };
}

function formatWarnings(warnings: MigrationWarning[]): string[] {
  if (warnings.length === 0) return [];
  const lines: string[] = ["", c.bold("Warnings & Notes:")];
  for (const w of warnings) {
    const tag =
      w.severity === "action-required"
        ? c.red("[ACTION]")
        : w.severity === "warn"
          ? c.yellow("[WARN]")
          : c.dim("[INFO]");
    lines.push(`  ${tag} ${w.message}`);
    if (w.suggestion) {
      lines.push(`         ${c.dim("-> " + w.suggestion)}`);
    }
  }
  return lines;
}

export function formatScanReport(scan: ScanResult): string {
  const memoryEntriesCount = scan.autoMemories.reduce(
    (sum, m) => sum + m.entries.length,
    0,
  );
  const sseCount = scan.mcpServers.filter((s) => s.transport === "sse").length;

  const lines: string[] = [
    c.bold("Claude -> Antigravity / Gemini CLI Scan Summary"),
    "",
    `  Instructions (CLAUDE.md):  ${c.cyan(String(scan.instructions.length))}`,
    `  Scoped rules:              ${c.cyan(String(scan.rules.length))}`,
    `  Skills:                    ${c.cyan(String(scan.skills.length))}`,
    `  Slash commands:            ${c.cyan(String(scan.commands.length))}`,
    `  Custom subagents:          ${c.cyan(String(scan.agents.length))}`,
    `  MCP servers:               ${c.cyan(String(scan.mcpServers.length))}${sseCount ? c.yellow(` (${sseCount} legacy SSE)`) : ""}`,
    `  Permission rules:          ${c.cyan(String(scan.permissions.length))}`,
    `  Lifecycle hooks:           ${c.cyan(String(scan.hooks.length))}`,
    `  Auto-memory projects:      ${c.cyan(String(scan.autoMemories.length))} (${memoryEntriesCount} entries, ${scan.skippedTempMemoryCount} temp skipped)`,
    `  Installed Claude plugins:  ${c.cyan(String(scan.claudePlugins.length))}`,
  ];

  if (scan.claudeAiExport) {
    const exp = scan.claudeAiExport;
    lines.push(
      `  Claude.ai export:          ${c.cyan(String(exp.projects.length))} project(s), ${c.cyan(String(exp.conversations.length))} conversation(s), memory=${exp.conversationsMemory ? "yes" : "no"}`,
    );
  }

  if (scan.mcpServers.length > 0) {
    lines.push("", c.bold("MCP Servers:"));
    for (const srv of scan.mcpServers) {
      lines.push(
        `  - ${srv.name} (${srv.transport}, ${srv.source})`,
      );
    }
  }

  lines.push(...formatWarnings(scan.warnings));
  lines.push(
    "",
    c.dim("Run `claude-to-agy migrate --dry-run` to preview the exact file plan."),
  );

  return lines.join("\n");
}

export interface FormatPlanOptions {
  isDryRun?: boolean;
  verbose?: boolean;
  showApplyHint?: boolean;
}

function summarizeDestination(paths: string[]): string {
  if (paths.length === 0) return "";
  if (paths.length === 1) return paths[0];
  const splitPaths = paths.map((p) => p.split("/"));
  const minLen = Math.min(...splitPaths.map((p) => p.length));
  const common: string[] = [];
  for (let i = 0; i < minLen; i++) {
    const seg = splitPaths[0][i];
    if (splitPaths.every((p) => p[i] === seg)) {
      common.push(seg);
    } else {
      break;
    }
  }
  const base = common.join("/");
  return base ? `${base}/` : paths[0];
}

export function formatPlanReport(
  plan: MigrationPlan,
  isDryRunOrOpts: boolean | FormatPlanOptions = true,
): string {
  const isDryRun =
    typeof isDryRunOrOpts === "boolean"
      ? isDryRunOrOpts
      : (isDryRunOrOpts.isDryRun ?? true);
  const verbose =
    typeof isDryRunOrOpts === "boolean" ? false : Boolean(isDryRunOrOpts.verbose);
  const showApplyHint =
    typeof isDryRunOrOpts === "boolean" ? true : (isDryRunOrOpts.showApplyHint ?? true);

  const header = isDryRun
    ? "Migration Plan (Dry Run — no files written)"
    : "Migration Plan";
  const lines: string[] = [c.bold(header), ""];

  if (plan.actions.length === 0) {
    lines.push("  Nothing to migrate with the current options.");
    lines.push(...formatWarnings(plan.warnings));
    return lines.join("\n");
  }

  const byProduct = new Map<string, typeof plan.actions>();
  for (const action of plan.actions) {
    const list = byProduct.get(action.targetProduct) ?? [];
    list.push(action);
    byProduct.set(action.targetProduct, list);
  }

  if (verbose) {
    for (const [product, actions] of byProduct.entries()) {
      lines.push(c.bold(`Target: ${product} (${actions.length} action(s))`));
      for (const a of actions) {
        const badge = a.sensitive ? c.yellow(" [0600]") : "";
        lines.push(`  ${c.green(a.kind.padEnd(10))} ${a.targetPath}${badge}`);
        lines.push(`             ${c.dim(a.description)}`);
      }
      lines.push("");
    }
  } else {
    for (const [product, actions] of byProduct.entries()) {
      lines.push(c.bold(`Target: ${product} (${actions.length} action(s))`));
      const byCategory = new Map<string, typeof plan.actions>();
      for (const action of actions) {
        const list = byCategory.get(action.category) ?? [];
        list.push(action);
        byCategory.set(action.category, list);
      }

      const notable: typeof plan.actions = [];
      for (const [category, catActions] of byCategory.entries()) {
        if (category === "general" || catActions.length <= 2) {
          for (const a of catActions) notable.push(a);
        } else {
          const dest = summarizeDestination(catActions.map((a) => a.targetPath));
          const hasSensitive = catActions.some((a) => a.sensitive);
          const badge = hasSensitive ? c.yellow(" [0600]") : "";
          lines.push(
            `  ${c.green(category.padEnd(14))} ${String(catActions.length).padStart(3)} action(s) -> ${dest}${badge}`,
          );
        }
      }

      const shownNotable = notable.slice(0, 8);
      for (const a of shownNotable) {
        const badge = a.sensitive ? c.yellow(" [0600]") : "";
        lines.push(`  ${c.green(a.kind.padEnd(14))} ${a.targetPath}${badge}`);
      }
      if (notable.length > 8) {
        lines.push(c.dim(`  ... and ${notable.length - 8} more file action(s)`));
      }
      lines.push("");
    }
  }

  const allowItems = plan.agyAppPermissionChecklist.allow.filter(
    (item) => !containsEmbeddedSecret(item),
  );
  const askItems = plan.agyAppPermissionChecklist.ask.filter(
    (item) => !containsEmbeddedSecret(item),
  );
  const denyItems = plan.agyAppPermissionChecklist.deny.filter(
    (item) => !containsEmbeddedSecret(item),
  );
  const allChecklist: { label: string; item: string }[] = [
    ...allowItems.map((item) => ({ label: "Allow", item })),
    ...askItems.map((item) => ({ label: "Ask", item })),
    ...denyItems.map((item) => ({ label: "Deny", item })),
  ];

  if (allChecklist.length > 0) {
    lines.push(c.bold("Antigravity App UI Permission Checklist (paste without action() wrapper):"));
    const limit = verbose ? allChecklist.length : 10;
    for (const entry of allChecklist.slice(0, limit)) {
      lines.push(`  ${entry.label}:`.padEnd(9) + ` ${entry.item}`);
    }
    if (allChecklist.length > limit) {
      lines.push(
        c.dim(
          `  ... and ${allChecklist.length - limit} more (re-run with --verbose to list all)`,
        ),
      );
    }
  }

  lines.push(...formatWarnings(plan.warnings));

  if (!verbose && (plan.actions.length > 10 || allChecklist.length > 10)) {
    lines.push("", c.dim("Pass --verbose to list every individual file action."));
  }

  if (isDryRun && showApplyHint) {
    lines.push(
      "",
      c.bold("To apply this migration:"),
      "  claude-to-agy migrate --apply",
    );
  }

  return lines.join("\n");
}

export function formatExecutionReport(
  result: ExecutionResult,
  plan: MigrationPlan,
  hasClaudePlugins: boolean,
): string {
  const lines: string[] = [
    c.green(c.bold(`Migration complete! (${result.appliedCount} file(s) updated)`)),
    `  Run ID:   ${c.cyan(result.runId)}`,
    `  Manifest: ${result.manifestPath}`,
    "",
    c.bold("Next steps:"),
    "  1. In Antigravity CLI, run `agy plugin list` and `/skills reload`.",
  ];

  if (hasClaudePlugins) {
    lines.push(
      "  2. Import your Claude Code plugins with `agy plugin import claude`.",
    );
  }

  lines.push(
    `  ${hasClaudePlugins ? "3" : "2"}. To revert everything from this run: ${c.cyan(`npx github:ProvanceMedia/claude-to-agy rollback ${result.runId}`)}`,
  );

  if (
    plan.agyAppPermissionChecklist.allow.length > 0 ||
    plan.agyAppPermissionChecklist.ask.length > 0 ||
    plan.agyAppPermissionChecklist.deny.length > 0
  ) {
    lines.push(
      "",
      c.dim(
        "Tip: AGY App stores UI permissions separately from AGY CLI settings.json. Review the plan output for copy-paste entries.",
      ),
    );
  }

  lines.push(...formatWarnings(result.warnings));
  return lines.join("\n");
}

export function formatRunsList(runs: RunManifest[]): string {
  if (runs.length === 0) {
    return "No migration runs recorded yet.";
  }
  const lines: string[] = [c.bold("Recorded Migration Runs:"), ""];
  for (const run of runs) {
    lines.push(
      `  ${c.cyan(run.runId)}  ${c.dim(run.createdAt)}  (created: ${run.createdFiles.length}, backed up: ${run.backedUpFiles.length})`,
    );
  }
  return lines.join("\n");
}

export function formatCheatsheet(): string {
  return [
    c.bold("Claude Code -> Antigravity (AGY) & Gemini CLI Cheatsheet"),
    "",
    "  Concept / Habit                Antigravity (AGY)                  Gemini CLI",
    "  -------------------------------------------------------------------------------------",
    "  CLAUDE.md (workspace)          AGENTS.md / GEMINI.md              GEMINI.md (@imports)",
    "  ~/.claude/CLAUDE.md            ~/.gemini/config/rules/*.md        ~/.gemini/GEMINI.md",
    "  .claude/rules/*.md (paths:)    .agents/rules/*.md (trigger: glob) .gemini/rules/*.md",
    "  ~/.claude/skills/*/SKILL.md    ~/.gemini/config/skills/*/SKILL.md ~/.gemini/skills/*",
    "  commands/*.md ($ARGUMENTS)     skills/*/SKILL.md                  commands/*.toml ({{args}})",
    "  agents/*.md                    agents/*.md (subagent: true)       extensions / prompts",
    "  .mcp.json / ~/.claude.json     mcp_config.json (Streamable HTTP)  settings.json mcpServers",
    "  settings.json permissions      antigravity-cli/settings.json      settings.json tools.*",
    "  settings.json hooks            hooks.json (camelCase protojson)   settings.json hooks",
    "  /loop [interval] [prompt]      /schedule or /automation           -",
    "  /batch / --worktree            /swarm or /run-workflow            -",
    "  /plan                          /plan or /grill-me                 /plan",
    "  /compact / /context            /compact / /context                /compress / /memory show",
    "  /btw                           /btw (or /fork)                    -",
    "  Continuous autonomous loop     /goal                              -",
    "  Auto-memory (MEMORY.md)        Rules / project-memories skill     @claude-migrated-memory.md",
    "",
    c.dim("Tip: Install the bundled skill with `claude-to-agy install-skill` for AI-assisted rule splitting and hook rewrites."),
  ].join("\n");
}

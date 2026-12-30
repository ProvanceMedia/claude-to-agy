#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { executeMigrationPlan } from "./executor.js";
import { buildMigrationPlan } from "./planner.js";
import {
  formatCheatsheet,
  formatExecutionReport,
  formatPlanReport,
  formatRunsList,
  formatScanReport,
  sanitizePlanForJson,
  sanitizeScanForJson,
} from "./reporter.js";
import { scanAllSources } from "./scanners/index.js";
import { syncGeminiApp } from "./gemini-app.js";
import { runInteractiveWizard } from "./wizard.js";
import type {
  AgyLayout,
  ArtifactCategory,
  MigrateOptions,
  TargetKind,
} from "./types.js";
import { listRuns, rollbackRun } from "./utils/backup.js";
import { copyDirRecursive, exists } from "./utils/fs.js";
import { getPlatformPaths } from "./utils/paths.js";

function parseCategories(raw?: string): ArtifactCategory[] | undefined {
  if (!raw) return undefined;
  const valid = new Set<ArtifactCategory>([
    "instructions",
    "rules",
    "skills",
    "commands",
    "agents",
    "mcp",
    "permissions",
    "hooks",
    "memory",
    "export",
  ]);
  const parts = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const out: ArtifactCategory[] = [];
  for (const p of parts) {
    if (!valid.has(p as ArtifactCategory)) {
      throw new Error(
        `Unknown category '${p}'. Valid categories: ${Array.from(valid).join(", ")}`,
      );
    }
    out.push(p as ArtifactCategory);
  }
  return out;
}

function validateTarget(raw: string): TargetKind {
  if (raw === "agy" || raw === "gemini-cli" || raw === "both") return raw;
  throw new Error(`Invalid --target '${raw}'. Use agy, gemini-cli, or both.`);
}

function validateLayout(raw: string): AgyLayout {
  if (raw === "plugin" || raw === "native") return raw;
  throw new Error(`Invalid --layout '${raw}'. Use plugin or native.`);
}

function findBundledPluginDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.resolve(here, "..", "agy-plugin");
  if (exists(candidate)) return candidate;
  throw new Error(`Bundled agy-plugin directory not found at ${candidate}`);
}

const program = new Command();

program
  .name("claude-to-agy")
  .description(
    "Migrate Claude Code, Claude Desktop, and Claude.ai exports to Google Antigravity (AGY) and Gemini CLI.",
  )
  .version("0.1.0");

program
  .command("scan")
  .description("Read-only scan of Claude Code, Claude Desktop, and optional Claude.ai export")
  .option("-w, --workspace <dir>", "Project workspace directory to scan for .claude/ and CLAUDE.md")
  .option("-e, --export <path>", "Path to Claude.ai export .zip or extracted folder")
  .option("--desktop-config <path>", "Custom path to claude_desktop_config.json")
  .option("--include-temp-memories", "Include auto-memory folders from temporary paths (/tmp, /var/folders)")
  .option("--json", "Output redacted JSON report")
  .action((opts) => {
    const scan = scanAllSources({
      workspaceDir: opts.workspace,
      exportPath: opts.export,
      desktopConfigPath: opts.desktopConfig,
      includeTempMemories: Boolean(opts.includeTempMemories),
    });
    if (opts.json) {
      process.stdout.write(JSON.stringify(sanitizeScanForJson(scan), null, 2) + "\n");
    } else {
      process.stdout.write(formatScanReport(scan) + "\n");
    }
  });

function addPlanFlags(cmd: Command): Command {
  return cmd
    .option("-t, --target <target>", "Target tool: agy, gemini-cli, or both", "agy")
    .option("-l, --layout <layout>", "AGY global layout: plugin or native", "plugin")
    .option("--plugin-name <name>", "AGY plugin directory name (plugin layout)", "migrated-claude")
    .option("-w, --workspace <dir>", "Project workspace directory to migrate")
    .option("-e, --export <path>", "Path to Claude.ai export .zip or extracted folder")
    .option("--desktop-config <path>", "Custom path to claude_desktop_config.json")
    .option("--archive-dir <dir>", "Directory for archived Claude.ai conversations")
    .option("--include-temp-memories", "Include temporary-path auto-memory folders")
    .option("--all-project-memories", "Write project memories into every existing decoded project folder")
    .option("--wrap-sse", "Wrap legacy SSE MCP servers with `npx -y mcp-remote <url>`")
    .option("--use-env-vars", "Replace literal MCP secrets with ${VAR_NAME} placeholders")
    .option("--split-large-rules", "Split rule/instruction files >24 KB on ## headings")
    .option("--no-hook-shim", "Write Claude hook commands directly without the compatibility shim")
    .option("--force", "Overwrite existing conflicting entries during merge")
    .option("--only <categories>", "Comma-separated categories to include (instructions,rules,skills,commands,agents,mcp,permissions,hooks,memory,export)")
    .option("-v, --verbose", "List every individual file action and permission checklist entry")
    .option("--json", "Output redacted JSON report");
}

function buildOptionsFromCli(opts: Record<string, unknown>): MigrateOptions {
  return {
    target: validateTarget(String(opts.target ?? "agy")),
    layout: validateLayout(String(opts.layout ?? "plugin")),
    pluginName: String(opts.pluginName ?? "migrated-claude"),
    workspaceDir: typeof opts.workspace === "string" ? opts.workspace : undefined,
    archiveDir: typeof opts.archiveDir === "string" ? opts.archiveDir : undefined,
    wrapSse: Boolean(opts.wrapSse),
    useEnvVars: Boolean(opts.useEnvVars),
    splitLargeRules: Boolean(opts.splitLargeRules),
    hookShim: opts.hookShim !== false,
    force: Boolean(opts.force),
    categories: parseCategories(typeof opts.only === "string" ? opts.only : undefined),
    migrateAllProjectMemories: Boolean(opts.allProjectMemories),
  };
}

addPlanFlags(
  program
    .command("plan")
    .description("Preview the migration plan without writing any files"),
).action((opts) => {
  const scan = scanAllSources({
    workspaceDir: opts.workspace,
    exportPath: opts.export,
    desktopConfigPath: opts.desktopConfig,
    includeTempMemories: Boolean(opts.includeTempMemories),
  });
  const plan = buildMigrationPlan(scan, buildOptionsFromCli(opts));
  if (opts.json) {
    process.stdout.write(JSON.stringify(sanitizePlanForJson(plan), null, 2) + "\n");
  } else {
    process.stdout.write(
      formatPlanReport(plan, { isDryRun: true, verbose: Boolean(opts.verbose) }) + "\n",
    );
  }
});

addPlanFlags(
  program
    .command("migrate")
    .description("Migrate Claude configs (defaults to --dry-run unless --apply is passed)")
    .option("--dry-run", "Preview changes without writing files")
    .option("--apply", "Actually write migrated files with full backup manifest"),
).action((opts) => {
  const shouldApply = Boolean(opts.apply) && !Boolean(opts.dryRun);
  const scan = scanAllSources({
    workspaceDir: opts.workspace,
    exportPath: opts.export,
    desktopConfigPath: opts.desktopConfig,
    includeTempMemories: Boolean(opts.includeTempMemories),
  });
  const migrateOpts = buildOptionsFromCli(opts);
  const plan = buildMigrationPlan(scan, migrateOpts);

  if (!shouldApply) {
    if (opts.json) {
      process.stdout.write(JSON.stringify(sanitizePlanForJson(plan), null, 2) + "\n");
    } else {
      process.stdout.write(
        formatPlanReport(plan, { isDryRun: true, verbose: Boolean(opts.verbose) }) + "\n",
      );
    }
    return;
  }

  const result = executeMigrationPlan(plan, migrateOpts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else {
    process.stdout.write(
      formatExecutionReport(result, plan, scan.claudePlugins.length > 0) + "\n",
    );
  }
});

program
  .command("rollback [runId]")
  .description("Revert a migration run using its backup manifest")
  .option("--list", "List recorded migration runs")
  .action((runId: string | undefined, opts) => {
    const paths = getPlatformPaths();
    if (opts.list) {
      process.stdout.write(formatRunsList(listRuns(paths.backupRootDir)) + "\n");
      return;
    }
    const res = rollbackRun(paths.backupRootDir, runId);
    process.stdout.write(
      `Rolled back ${res.runId}: restored ${res.restoredFiles.length} file(s), removed ${res.removedFiles.length} file(s).\n`,
    );
  });

program
  .command("install-skill")
  .description("Install the bundled migrate-from-claude AGY plugin and/or Gemini CLI skill")
  .option("-t, --target <target>", "Target tool: agy, gemini-cli, or both", "agy")
  .action((opts) => {
    const target = validateTarget(String(opts.target ?? "agy"));
    const paths = getPlatformPaths();
    const bundledPlugin = findBundledPluginDir();

    if (target === "agy" || target === "both") {
      const dest = path.join(paths.agyPluginsDir, "claude-to-agy");
      copyDirRecursive(bundledPlugin, dest);
      process.stdout.write(`Installed Antigravity plugin to ${dest}\n`);
    }

    if (target === "gemini-cli" || target === "both") {
      const skillSrc = path.join(bundledPlugin, "skills", "migrate-from-claude");
      const dest = path.join(paths.geminiSkillsDir, "migrate-from-claude");
      copyDirRecursive(skillSrc, dest);
      process.stdout.write(`Installed Gemini CLI skill to ${dest}\n`);
    }
  });

program
  .command("sync-gemini")
  .description(
    "Copy your migrated Claude memory to the clipboard and open Gemini app (or gemini.google.com/saved-info)",
  )
  .option("--plugin-name <name>", "AGY plugin directory name", "migrated-claude")
  .option("--web", "Open gemini.google.com/saved-info in the browser even if Gemini.app is installed")
  .option("--dry-run", "Print the formatted memory prompt without copying or opening Gemini")
  .action((opts) => {
    const res = syncGeminiApp({
      pluginName: String(opts.pluginName ?? "migrated-claude"),
      preferWeb: Boolean(opts.web),
      dryRun: Boolean(opts.dryRun),
    });

    if (!res.found) {
      process.stderr.write(
        "No migrated Claude memory found. Run `claude-to-agy migrate --apply` first.\n",
      );
      process.exit(1);
    }

    if (opts.dryRun) {
      process.stdout.write(`Source(s): ${res.sources.join(", ")}\n\n${res.prompt}\n`);
      return;
    }

    process.stdout.write(`Saved prompt to: ${res.savedFilePath}\n`);
    process.stdout.write(
      res.copiedToClipboard
        ? "Copied memory prompt to your clipboard.\n"
        : "Could not copy automatically — open the saved file above and copy it.\n",
    );
    if (res.opened) {
      process.stdout.write(
        `Opened Gemini (${res.opened.mode}): ${res.opened.target}\n`,
      );
    }
    process.stdout.write(
      "Paste (Cmd+V / Ctrl+V) into Saved info / Personal Intelligence or a Gemini chat to save it.\n",
    );
  });

program
  .command("wizard")
  .description("Run the interactive step-by-step migration wizard")
  .action(async () => {
    await runInteractiveWizard();
  });

program
  .command("cheatsheet")
  .description("Print Claude Code -> Antigravity & Gemini CLI workflow equivalents")
  .action(() => {
    process.stdout.write(formatCheatsheet() + "\n");
  });

program.action(async () => {
  await runInteractiveWizard();
});

program.parseAsync(process.argv).catch((err) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});

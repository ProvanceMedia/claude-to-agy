import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { executeMigrationPlan } from "./executor.js";
import { buildMigrationPlan } from "./planner.js";
import {
  formatExecutionReport,
  formatPlanReport,
  formatScanReport,
} from "./reporter.js";
import { scanAllSources } from "./scanners/index.js";
import {
  buildGeminiMemoryPrompt,
  formatGeminiSyncGuide,
  syncGeminiApp,
  type GeminiSyncMode,
  type SyncGeminiOptions,
  type SyncGeminiResult,
} from "./gemini-app.js";
import { AGY_RULE_MAX_BYTES } from "./translators/rules.js";
import type { MigrateOptions, TargetKind } from "./types.js";
import { copyDirRecursive, exists, isDirectory, readJsonSafe } from "./utils/fs.js";
import { getPlatformPaths } from "./utils/paths.js";

export interface WizardDeps {
  homeDir?: string;
  platform?: NodeJS.Platform;
  cwd?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  isTTY?: boolean;
  bundledPluginDir?: string;
  openUrl?: (url: string) => void;
  syncGemini?: (options: SyncGeminiOptions) => SyncGeminiResult;
}

interface MissingManifestDownload {
  category: string;
  filename: string;
  url: string;
}

function defaultOpenUrl(url: string): void {
  if (!url.startsWith("https://claude.ai/")) {
    return;
  }
  if (process.platform === "darwin") {
    spawnSync("open", [url], { stdio: "ignore" });
  } else if (process.platform === "win32") {
    spawnSync("cmd", ["/c", "start", "", url], { stdio: "ignore" });
  } else {
    spawnSync("xdg-open", [url], { stdio: "ignore" });
  }
}

function findMissingManifestDownloads(exportPath: string): {
  manifestDir?: string;
  missing: MissingManifestDownload[];
} {
  let manifestPath: string | undefined;
  if (isDirectory(exportPath)) {
    try {
      const entries = fs.readdirSync(exportPath).sort();
      const hasZip = entries.some((name) => name.toLowerCase().endsWith(".zip"));
      if (hasZip) {
        return { manifestDir: exportPath, missing: [] };
      }
      const manifestName = entries.find(
        (name) =>
          name.toLowerCase().startsWith("manifest-") &&
          name.toLowerCase().endsWith(".json"),
      );
      if (manifestName) {
        manifestPath = path.join(exportPath, manifestName);
      }
    } catch {
      return { missing: [] };
    }
  } else if (exportPath.toLowerCase().endsWith(".json")) {
    manifestPath = exportPath;
  }

  if (!manifestPath) {
    return { missing: [] };
  }

  const parsed = readJsonSafe<{
    data_files?: Array<{ category?: string; filename?: string; export_url?: string }>;
  }>(manifestPath);
  if (!parsed || !Array.isArray(parsed.data_files)) {
    return { missing: [] };
  }

  const manifestDir = path.dirname(manifestPath);
  const missing: MissingManifestDownload[] = [];
  for (const entry of parsed.data_files) {
    if (!entry || (entry.category !== "memories" && entry.category !== "projects")) {
      continue;
    }
    if (typeof entry.filename !== "string" || typeof entry.export_url !== "string") {
      continue;
    }
    if (!entry.export_url.startsWith("https://claude.ai/")) {
      continue;
    }
    const safeName = path.basename(entry.filename);
    if (!exists(path.join(manifestDir, safeName))) {
      missing.push({
        category: entry.category,
        filename: safeName,
        url: entry.export_url,
      });
    }
  }

  return { manifestDir, missing };
}

export interface WizardResult {
  mode: "non-interactive" | "dry-run" | "applied";
  runId?: string;
  installedSkill?: boolean;
}

function hasWorkspaceClaudeArtifacts(dir: string, homeDir: string): boolean {
  if (path.resolve(dir) === path.resolve(homeDir)) {
    return false;
  }
  return (
    exists(path.join(dir, "CLAUDE.md")) ||
    exists(path.join(dir, "CLAUDE.local.md")) ||
    exists(path.join(dir, ".claude")) ||
    exists(path.join(dir, ".mcp.json"))
  );
}

function parseYesNo(answer: string, defaultValue: boolean): boolean {
  const clean = answer.trim().toLowerCase();
  if (!clean) return defaultValue;
  if (clean === "y" || clean === "yes") return true;
  if (clean === "n" || clean === "no") return false;
  return defaultValue;
}

function parseTarget(answer: string): TargetKind {
  const clean = answer.trim().toLowerCase();
  if (clean === "2" || clean === "gemini" || clean === "gemini-cli") return "gemini-cli";
  if (clean === "3" || clean === "both") return "both";
  return "agy";
}

function expandHome(rawPath: string, homeDir?: string): string {
  const trimmed = rawPath.trim().replace(/^['"]|['"]$/g, "");
  if (trimmed.startsWith("~/") || trimmed === "~") {
    const base = homeDir ?? getPlatformPaths().homeDir;
    return path.join(base, trimmed.slice(2));
  }
  return trimmed;
}

function resolveBundledPluginDir(override?: string): string | null {
  if (override && exists(override)) return override;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.resolve(here, "..", "agy-plugin");
  return exists(candidate) ? candidate : null;
}

export async function runInteractiveWizard(
  deps: WizardDeps = {},
): Promise<WizardResult> {
  const input = deps.input ?? process.stdin;
  const output = deps.output ?? process.stdout;
  const isTTY = deps.isTTY ?? Boolean((input as { isTTY?: boolean }).isTTY);
  const cwd = deps.cwd ?? process.cwd();
  const paths = getPlatformPaths({
    homeDir: deps.homeDir,
    platform: deps.platform,
  });

  const write = (line = ""): void => {
    output.write(line + "\n");
  };

  const detectedWs = hasWorkspaceClaudeArtifacts(cwd, paths.homeDir) ? cwd : undefined;

  if (!isTTY) {
    write("claude-to-agy (non-interactive mode — showing read-only scan)");
    write("");
    const scan = scanAllSources({
      homeDir: deps.homeDir,
      platform: deps.platform,
      workspaceDir: detectedWs,
    });
    write(formatScanReport(scan));
    write("");
    write("Next commands:");
    write("  claude-to-agy migrate --dry-run --target both");
    write("  claude-to-agy migrate --apply --target both");
    write("  claude-to-agy --help");
    return { mode: "non-interactive" };
  }

  write("Welcome to claude-to-agy — interactive migration wizard");
  write("Source files are strictly read-only. Nothing is written until you confirm.");
  write("");

  const initialScan = scanAllSources({
    homeDir: deps.homeDir,
    platform: deps.platform,
    workspaceDir: detectedWs,
  });
  write(formatScanReport(initialScan));
  write("");

  const rl = readline.createInterface({ input, output });
  const lineQueue: string[] = [];
  const waiters: Array<(line: string) => void> = [];
  let closed = false;

  rl.on("line", (line) => {
    const waiter = waiters.shift();
    if (waiter) {
      waiter(line);
    } else {
      lineQueue.push(line);
    }
  });
  rl.on("close", () => {
    closed = true;
    while (waiters.length > 0) {
      waiters.shift()!("");
    }
  });

  const ask = (prompt: string): Promise<string> => {
    output.write(prompt);
    if (lineQueue.length > 0) {
      return Promise.resolve(lineQueue.shift()!);
    }
    if (closed) {
      return Promise.resolve("");
    }
    return new Promise((resolve) => {
      waiters.push(resolve);
    });
  };

  try {
    const targetAns = await ask(
      "Target? 1) Antigravity (AGY)  2) Gemini CLI  3) Both [default: 1]: ",
    );
    const target = parseTarget(targetAns);

    let workspaceDir: string | undefined;
    if (detectedWs) {
      const wsAns = await ask(`Migrate detected workspace (${detectedWs})? [Y/n]: `);
      if (parseYesNo(wsAns, true)) {
        workspaceDir = detectedWs;
      }
    } else {
      const wsAns = await ask(
        "Optional project workspace path (Enter to skip): ",
      );
      if (wsAns.trim()) {
        const resolved = path.resolve(expandHome(wsAns, deps.homeDir));
        if (resolved === path.resolve(paths.homeDir)) {
          write("  (Skipping home directory ~ as workspace — global ~/.claude/ is already scanned.)");
        } else if (fs.existsSync(resolved)) {
          workspaceDir = resolved;
        } else {
          write(`  (Skipping missing workspace path: ${resolved})`);
        }
      }
    }

    let exportPath: string | undefined;
    write("");
    write("Claude.ai web export (optional — migrates claude.ai memories, Projects & chats):");
    write("  How to get it: claude.ai -> Settings -> Privacy -> Export Data");
    write("  (Anthropic emails a .zip link or manifest-*.json with part zips — drag & drop the .zip, folder, or manifest here, or press Enter to skip)");
    const exportAns = await ask(
      "Path to Claude.ai export .zip, folder, or manifest-*.json (Enter to skip): ",
    );
    if (exportAns.trim()) {
      const resolved = path.resolve(expandHome(exportAns, deps.homeDir));
      if (fs.existsSync(resolved)) {
        exportPath = resolved;
        const { manifestDir, missing } = findMissingManifestDownloads(resolved);
        if (manifestDir && missing.length > 0) {
          const names = missing.map((m) => m.filename).join(", ");
          const openAns = await ask(
            `Manifest is missing ${names}. Open their download links in your browser now? [Y/n]: `,
          );
          if (parseYesNo(openAns, true)) {
            const openFn = deps.openUrl ?? defaultOpenUrl;
            for (const item of missing) {
              openFn(item.url);
            }
            write(
              "Opened download links in your browser. Once they finish downloading into Downloads, press Enter to continue.",
            );
            await ask("Press Enter to continue: ");

            const downloadsDir = path.join(paths.homeDir, "Downloads");
            if (path.resolve(manifestDir) !== path.resolve(downloadsDir)) {
              for (const item of missing) {
                const dest = path.join(manifestDir, item.filename);
                const src = path.join(downloadsDir, item.filename);
                if (!exists(dest) && exists(src)) {
                  try {
                    fs.copyFileSync(src, dest);
                  } catch {
                    // Leave for scanner warning if copy fails
                  }
                }
              }
            }
          }
        }
      } else {
        write(`  (Skipping missing export path: ${resolved})`);
      }
    }

    const scan =
      workspaceDir !== detectedWs || exportPath
        ? scanAllSources({
            homeDir: deps.homeDir,
            platform: deps.platform,
            workspaceDir,
            exportPath,
          })
        : initialScan;

    const hasSse = scan.mcpServers.some((s) => s.transport === "sse");
    let wrapSse = false;
    if (hasSse && (target === "agy" || target === "both")) {
      const ans = await ask(
        "Wrap legacy SSE MCP server(s) with `npx -y mcp-remote`? [Y/n]: ",
      );
      wrapSse = parseYesNo(ans, true);
    }

    const hasLargeRule = scan.instructions.some(
      (i) => i.byteSize > AGY_RULE_MAX_BYTES,
    );
    let splitLargeRules = false;
    if (hasLargeRule && (target === "agy" || target === "both")) {
      const ans = await ask(
        "Auto-split >24 KB instruction file(s) on ## headings? [Y/n]: ",
      );
      splitLargeRules = parseYesNo(ans, true);
    }

    const skillAns = await ask(
      "Also install the bundled migrate-from-claude skill for AI-assisted cleanup? [Y/n]: ",
    );
    const shouldInstallSkill = parseYesNo(skillAns, true);

    const migrateOpts: MigrateOptions = {
      target,
      layout: "plugin",
      pluginName: "migrated-claude",
      homeDir: deps.homeDir,
      platform: deps.platform,
      workspaceDir,
      wrapSse,
      splitLargeRules,
      hookShim: true,
    };

    const plan = buildMigrationPlan(scan, migrateOpts);
    write("");
    write(formatPlanReport(plan, { isDryRun: true, verbose: false, showApplyHint: false }));
    write("");

    const confirmAns = await ask(
      "Apply this migration now? (full backup & rollback created) [y/N]: ",
    );
    if (!parseYesNo(confirmAns, false)) {
      write("Dry run only — no files were written.");
      return { mode: "dry-run" };
    }

    const result = executeMigrationPlan(plan, migrateOpts);
    let installedSkill = false;
    if (shouldInstallSkill) {
      const pluginSrc = resolveBundledPluginDir(deps.bundledPluginDir);
      if (pluginSrc) {
        if (target === "agy" || target === "both") {
          copyDirRecursive(pluginSrc, path.join(paths.agyPluginsDir, "claude-to-agy"));
        }
        if (target === "gemini-cli" || target === "both") {
          copyDirRecursive(
            path.join(pluginSrc, "skills", "migrate-from-claude"),
            path.join(paths.geminiSkillsDir, "migrate-from-claude"),
          );
        }
        installedSkill = true;
      }
    }

    write("");
    write(
      formatExecutionReport(result, plan, scan.claudePlugins.length > 0),
    );
    if (installedSkill) {
      write("  Installed bundled migrate-from-claude skill.");
    }

    const geminiMem = buildGeminiMemoryPrompt({
      homeDir: deps.homeDir,
      platform: deps.platform,
      pluginName: migrateOpts.pluginName,
    });
    if (geminiMem.prompt) {
      const syncAns = await ask(
        "Sync your Claude memory to Gemini? 1) Skip  2) Gemini Business (Workspace)  3) Gemini app / gemini.google.com [default: 1]: ",
      );
      const cleanSync = syncAns.trim().toLowerCase();
      let syncMode: GeminiSyncMode | null = null;
      if (cleanSync === "2" || cleanSync === "business" || cleanSync === "workspace") {
        syncMode = "business";
      } else if (
        cleanSync === "3" ||
        cleanSync === "y" ||
        cleanSync === "yes" ||
        cleanSync === "app" ||
        cleanSync === "web"
      ) {
        syncMode = "auto";
      }
      if (syncMode) {
        const runSync = deps.syncGemini ?? syncGeminiApp;
        const syncRes = runSync({
          homeDir: deps.homeDir,
          platform: deps.platform,
          pluginName: migrateOpts.pluginName,
          mode: syncMode,
        });
        if (syncRes.found) {
          write("");
          write(formatGeminiSyncGuide(syncRes));
        }
      }
    }

    return {
      mode: "applied",
      runId: result.runId,
      installedSkill,
    };
  } finally {
    rl.close();
  }
}

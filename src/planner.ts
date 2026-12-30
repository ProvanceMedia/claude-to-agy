import path from "node:path";
import type {
  ArtifactCategory,
  MigrateOptions,
  MigrationPlan,
  MigrationWarning,
  PlannedFileAction,
  ScanResult,
} from "./types.js";
import { getPlatformPaths, slugify } from "./utils/paths.js";
import { translateAgents } from "./translators/agents.js";
import { translateHooks } from "./translators/hooks.js";
import { translateMcpServers } from "./translators/mcp.js";
import { translateMemoriesAndExport } from "./translators/memory.js";
import { translatePermissions } from "./translators/permissions.js";
import { translateRulesAndInstructions } from "./translators/rules.js";
import { translateSkillsAndCommands } from "./translators/skills.js";

export function buildMigrationPlan(
  scan: ScanResult,
  options: MigrateOptions,
): MigrationPlan {
  const paths = getPlatformPaths({
    homeDir: options.homeDir,
    platform: options.platform,
    archiveDir: options.archiveDir,
  });

  const targetAgy = options.target === "agy" || options.target === "both";
  const targetGemini = options.target === "gemini-cli" || options.target === "both";
  const pluginSlug = slugify(options.pluginName || "migrated-claude");
  const usePluginLayout = options.layout !== "native";
  const agyGlobalRoot = usePluginLayout
    ? path.join(paths.agyPluginsDir, pluginSlug)
    : paths.agyConfigDir;

  const allowedCategories = options.categories
    ? new Set<ArtifactCategory>(options.categories)
    : null;
  const include = (cat: ArtifactCategory): boolean =>
    allowedCategories === null || allowedCategories.has(cat);

  const actions: PlannedFileAction[] = [];
  const warnings: MigrationWarning[] = [...scan.warnings];

  const rulesInput = {
    instructions: include("instructions") ? scan.instructions : [],
    rules: include("rules") ? scan.rules : [],
    targetAgy,
    targetGemini,
    agyGlobalRulesDir: path.join(agyGlobalRoot, "rules"),
    geminiGlobalDir: paths.geminiDir,
    geminiGlobalMdPath: paths.geminiMdPath,
    workspaceDir: options.workspaceDir,
    splitLargeRules: options.splitLargeRules,
  };
  if (rulesInput.instructions.length > 0 || rulesInput.rules.length > 0) {
    const out = translateRulesAndInstructions(rulesInput);
    actions.push(...out.actions);
    warnings.push(...out.warnings);
  }

  const skillsInput = {
    skills: include("skills") ? scan.skills : [],
    commands: include("commands") ? scan.commands : [],
    targetAgy,
    targetGemini,
    agyGlobalSkillsDir: path.join(agyGlobalRoot, "skills"),
    geminiGlobalSkillsDir: paths.geminiSkillsDir,
    geminiGlobalCommandsDir: paths.geminiCommandsDir,
    workspaceDir: options.workspaceDir,
  };
  if (skillsInput.skills.length > 0 || skillsInput.commands.length > 0) {
    const out = translateSkillsAndCommands(skillsInput);
    actions.push(...out.actions);
    warnings.push(...out.warnings);
  }

  if (targetAgy && include("agents") && scan.agents.length > 0) {
    const out = translateAgents({
      agents: scan.agents,
      agyGlobalAgentsDir: path.join(agyGlobalRoot, "agents"),
      workspaceDir: options.workspaceDir,
    });
    actions.push(...out.actions);
    warnings.push(...out.warnings);
  }

  if (include("mcp") && scan.mcpServers.length > 0) {
    const out = translateMcpServers({
      mcpServers: scan.mcpServers,
      targetAgy,
      targetGemini,
      agyMcpConfigPath: path.join(agyGlobalRoot, "mcp_config.json"),
      geminiSettingsPath: paths.geminiSettingsPath,
      wrapSse: options.wrapSse,
      useEnvVars: options.useEnvVars,
    });
    actions.push(...out.actions);
    warnings.push(...out.warnings);
  }

  let agyAppPermissionChecklist = { allow: [] as string[], ask: [] as string[], deny: [] as string[] };
  if (include("permissions") && scan.permissions.length > 0) {
    const out = translatePermissions({
      permissions: scan.permissions,
      targetAgy,
      targetGemini,
      agyCliSettingsPath: paths.agyCliSettingsPath,
      geminiSettingsPath: paths.geminiSettingsPath,
    });
    actions.push(...out.actions);
    warnings.push(...out.warnings);
    agyAppPermissionChecklist = out.agyAppPermissionChecklist;
  }

  if (include("hooks") && scan.hooks.length > 0) {
    const out = translateHooks({
      hooks: scan.hooks,
      targetAgy,
      targetGemini,
      agyGlobalHooksPath: path.join(agyGlobalRoot, "hooks.json"),
      agyGlobalHooksShimPath: path.join(agyGlobalRoot, "hooks", "claude-hook-shim.mjs"),
      agyGlobalShimCommandRef: "./hooks/claude-hook-shim.mjs",
      geminiSettingsPath: paths.geminiSettingsPath,
      workspaceDir: options.workspaceDir,
      useHookShim: options.hookShim !== false,
    });
    actions.push(...out.actions);
    warnings.push(...out.warnings);
  }

  if (
    (include("memory") && scan.autoMemories.length > 0) ||
    (include("export") && scan.claudeAiExport)
  ) {
    const existingSkillSlugs = new Set<string>([
      ...scan.skills.map((s) => slugify(s.name)),
      ...scan.commands.map((c) => slugify(c.relativeName.replace(/\//g, "-"))),
    ]);
    const out = translateMemoriesAndExport({
      autoMemories: include("memory") ? scan.autoMemories : [],
      claudeAiExport: include("export") ? scan.claudeAiExport : undefined,
      targetAgy,
      targetGemini,
      agyGlobalRulesDir: path.join(agyGlobalRoot, "rules"),
      agyGlobalSkillsDir: path.join(agyGlobalRoot, "skills"),
      agyArchiveDir: paths.agyArchiveDir,
      geminiGlobalDir: paths.geminiDir,
      geminiGlobalMdPath: paths.geminiMdPath,
      geminiGlobalSkillsDir: paths.geminiSkillsDir,
      workspaceDir: options.workspaceDir,
      migrateAllProjectMemories: options.migrateAllProjectMemories,
      existingSkillSlugs,
    });
    actions.push(...out.actions);
    warnings.push(...out.warnings);
  }

  if (
    options.target === "both" &&
    usePluginLayout &&
    actions.some((a) => a.targetProduct === "gemini-cli" && a.category === "skills")
  ) {
    warnings.push({
      severity: "info",
      category: "skills",
      message:
        "Antigravity CLI also scans ~/.gemini/skills/, so --target both loads migrated skills from both the plugin and ~/.gemini/skills/ in agy.",
      suggestion: "Use --target agy if you only use Antigravity and want each skill listed once.",
    });
  }

  // If using AGY plugin layout and at least one global plugin file is planned, emit plugin.json
  const pluginPrefix = agyGlobalRoot + path.sep;
  const writesIntoPlugin =
    targetAgy &&
    usePluginLayout &&
    actions.some((a) => a.targetPath.startsWith(pluginPrefix));

  if (writesIntoPlugin) {
    const pluginManifest = {
      name: pluginSlug,
      version: "0.1.0",
      description: "Customizations migrated from Claude by claude-to-agy.",
    };
    actions.unshift({
      kind: "create",
      targetPath: path.join(agyGlobalRoot, "plugin.json"),
      targetProduct: "agy",
      category: "general",
      description: `Create AGY plugin manifest (${pluginSlug})`,
      content: JSON.stringify(pluginManifest, null, 2) + "\n",
      overwrite: true,
    });
  }

  // Deduplicate exact create actions targeting the same path (keep last)
  const dedupedActions: PlannedFileAction[] = [];
  const createIndex = new Map<string, number>();
  for (const action of actions) {
    if (action.kind === "create") {
      const prevIdx = createIndex.get(action.targetPath);
      if (prevIdx !== undefined) {
        dedupedActions[prevIdx] = action;
        continue;
      }
      createIndex.set(action.targetPath, dedupedActions.length);
    }
    dedupedActions.push(action);
  }

  const summary: Record<string, number> = {};
  for (const action of dedupedActions) {
    summary[action.category] = (summary[action.category] ?? 0) + 1;
  }

  return {
    actions: dedupedActions,
    warnings,
    agyAppPermissionChecklist,
    summary,
  };
}

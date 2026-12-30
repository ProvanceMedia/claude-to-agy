import path from "node:path";
import type {
  DiscoveredInstruction,
  DiscoveredRule,
  MigrationWarning,
  PlannedFileAction,
} from "../types.js";
import { serializeFrontmatter } from "../utils/frontmatter.js";
import { exists } from "../utils/fs.js";
import { slugify } from "../utils/paths.js";

export const AGY_RULE_MAX_BYTES = 24_000;

export function splitMarkdownByHeadings(
  content: string,
  maxBytes: number,
  frontmatterOverhead = 128,
): string[] {
  const limit = Math.max(2048, maxBytes - frontmatterOverhead);
  if (Buffer.byteLength(content, "utf8") <= limit) {
    return [content];
  }

  const sections = content.split(/(?=^##\s+)/m);
  const chunks: string[] = [];
  let current = "";

  const pushOversized = (section: string): void => {
    const lines = section.split(/\r?\n/);
    let buf = "";
    for (const line of lines) {
      const candidate = buf ? `${buf}\n${line}` : line;
      if (Buffer.byteLength(candidate, "utf8") > limit && buf) {
        chunks.push(buf.trimEnd());
        buf = line;
      } else {
        buf = candidate;
      }
    }
    if (buf.trim()) {
      chunks.push(buf.trimEnd());
    }
  };

  for (const section of sections) {
    if (!section.trim()) continue;
    const candidate = current ? `${current}\n\n${section.trimEnd()}` : section.trimEnd();
    if (Buffer.byteLength(candidate, "utf8") <= limit) {
      current = candidate;
    } else {
      if (current) {
        chunks.push(current);
        current = "";
      }
      if (Buffer.byteLength(section, "utf8") <= limit) {
        current = section.trimEnd();
      } else {
        pushOversized(section);
      }
    }
  }

  if (current) {
    chunks.push(current);
  }
  return chunks.length > 0 ? chunks : [content];
}

export interface TranslateRulesInput {
  instructions: DiscoveredInstruction[];
  rules: DiscoveredRule[];
  targetAgy: boolean;
  targetGemini: boolean;
  agyGlobalRulesDir: string;
  geminiGlobalDir: string;
  geminiGlobalMdPath: string;
  workspaceDir?: string;
  splitLargeRules?: boolean;
}

export function translateRulesAndInstructions(input: TranslateRulesInput): {
  actions: PlannedFileAction[];
  warnings: MigrationWarning[];
} {
  const actions: PlannedFileAction[] = [];
  const warnings: MigrationWarning[] = [];

  for (const inst of input.instructions) {
    const isGlobal = inst.scope === "global";
    const baseName = isGlobal
      ? "claude-global"
      : inst.isLocal
        ? "claude-local"
        : path.basename(path.dirname(inst.sourcePath)) === ".claude"
          ? "claude-dotclaude"
          : "claude-workspace";

    if (inst.byteSize > AGY_RULE_MAX_BYTES && input.targetAgy) {
      if (input.splitLargeRules) {
        warnings.push({
          severity: "info",
          category: "instructions",
          sourcePath: inst.sourcePath,
          message: `Instruction file is ${inst.byteSize} bytes (>24 KB Antigravity cap); splitting into multiple rule files.`,
        });
      } else {
        warnings.push({
          severity: "action-required",
          category: "instructions",
          sourcePath: inst.sourcePath,
          message: `Instruction file is ${inst.byteSize} bytes, which exceeds Antigravity's 24,000-byte per-rule limit (will be truncated by AGY).`,
          suggestion:
            "Re-run with --split-large-rules, or ask the migrate-from-claude skill to split it into focused rules/skills.",
        });
      }
    }

    if (input.targetAgy) {
      const targetRulesDir = isGlobal
        ? input.agyGlobalRulesDir
        : path.join(path.resolve(input.workspaceDir!), ".agents", "rules");

      if (!isGlobal && !inst.isLocal && baseName === "claude-workspace" && input.workspaceDir) {
        const agentsMdPath = path.join(path.resolve(input.workspaceDir), "AGENTS.md");
        if (!exists(agentsMdPath) && inst.byteSize <= AGY_RULE_MAX_BYTES) {
          actions.push({
            kind: "create",
            targetPath: agentsMdPath,
            targetProduct: "agy",
            category: "instructions",
            description: `Convert ${path.basename(inst.sourcePath)} to AGENTS.md`,
            content: inst.content.endsWith("\n") ? inst.content : `${inst.content}\n`,
          });
        } else {
          emitAgyRuleChunks(
            actions,
            targetRulesDir,
            baseName,
            inst.content,
            `Migrated from ${path.basename(inst.sourcePath)}`,
            Boolean(input.splitLargeRules),
          );
        }
      } else {
        emitAgyRuleChunks(
          actions,
          targetRulesDir,
          baseName,
          inst.content,
          `Migrated from ${path.basename(inst.sourcePath)}`,
          Boolean(input.splitLargeRules),
        );
      }
    }

    if (input.targetGemini) {
      const importFileName = `${baseName}-instructions.md`;
      const geminiBaseDir = isGlobal
        ? input.geminiGlobalDir
        : path.resolve(input.workspaceDir!);
      const geminiMdPath = isGlobal
        ? input.geminiGlobalMdPath
        : path.join(geminiBaseDir, "GEMINI.md");
      const importTargetPath = path.join(geminiBaseDir, importFileName);

      actions.push({
        kind: "create",
        targetPath: importTargetPath,
        targetProduct: "gemini-cli",
        category: "instructions",
        description: `Write Gemini CLI imported instructions (${importFileName})`,
        content: inst.content.endsWith("\n") ? inst.content : `${inst.content}\n`,
      });
      actions.push({
        kind: "update",
        targetPath: geminiMdPath,
        targetProduct: "gemini-cli",
        category: "instructions",
        description: `Import @${importFileName} in GEMINI.md`,
        managedBlock: {
          markerId: `import-${baseName}`,
          content: `@${importFileName}`,
        },
      });
    }
  }

  for (const rule of input.rules) {
    const isGlobal = rule.scope === "global";
    const flattenedSlug = slugify(rule.relativePath.replace(/\.md$/i, "").replace(/\//g, "-"));
    const frontmatter: Record<string, unknown> = rule.pathsGlobs?.length
      ? {
          trigger: "glob",
          globs: rule.pathsGlobs.join(", "),
          description: rule.description ?? `Migrated rule: ${rule.name}`,
        }
      : {
          trigger: "always_on",
          description: rule.description ?? `Migrated rule: ${rule.name}`,
        };

    const rendered = serializeFrontmatter(frontmatter, rule.body);
    const renderedBytes = Buffer.byteLength(rendered, "utf8");

    if (renderedBytes > AGY_RULE_MAX_BYTES && input.targetAgy) {
      warnings.push({
        severity: input.splitLargeRules ? "info" : "action-required",
        category: "rules",
        sourcePath: rule.sourcePath,
        message: `Rule '${rule.relativePath}' is ${renderedBytes} bytes (>24 KB Antigravity cap).`,
        suggestion: input.splitLargeRules
          ? "Splitting automatically on ## headings."
          : "Re-run with --split-large-rules to split cleanly.",
      });
    }

    if (input.targetAgy) {
      const targetDir = isGlobal
        ? input.agyGlobalRulesDir
        : path.join(path.resolve(input.workspaceDir!), ".agents", "rules");

      if (renderedBytes > AGY_RULE_MAX_BYTES && input.splitLargeRules) {
        const parts = splitMarkdownByHeadings(rule.body, AGY_RULE_MAX_BYTES, 256);
        parts.forEach((part, idx) => {
          actions.push({
            kind: "create",
            targetPath: path.join(targetDir, `${flattenedSlug}-part-${idx + 1}.md`),
            targetProduct: "agy",
            category: "rules",
            description: `Convert rule ${rule.relativePath} (part ${idx + 1}/${parts.length})`,
            content: serializeFrontmatter(
              {
                ...frontmatter,
                description: `${String(frontmatter.description)} (part ${idx + 1}/${parts.length})`,
              },
              part,
            ),
          });
        });
      } else {
        actions.push({
          kind: "create",
          targetPath: path.join(targetDir, `${flattenedSlug}.md`),
          targetProduct: "agy",
          category: "rules",
          description: `Convert rule ${rule.relativePath} (${String(frontmatter.trigger)})`,
          content: rendered,
        });
      }
    }

    if (input.targetGemini) {
      const geminiBaseDir = isGlobal
        ? input.geminiGlobalDir
        : path.resolve(input.workspaceDir!);
      const geminiMdPath = isGlobal
        ? input.geminiGlobalMdPath
        : path.join(geminiBaseDir, "GEMINI.md");
      const relRulePath = path.join(".gemini", "rules", `${flattenedSlug}.md`);
      actions.push({
        kind: "create",
        targetPath: path.join(geminiBaseDir, relRulePath),
        targetProduct: "gemini-cli",
        category: "rules",
        description: `Copy rule ${rule.relativePath} for Gemini CLI`,
        content: rule.body.endsWith("\n") ? rule.body : `${rule.body}\n`,
      });
      actions.push({
        kind: "update",
        targetPath: geminiMdPath,
        targetProduct: "gemini-cli",
        category: "rules",
        description: `Import @${relRulePath} in GEMINI.md`,
        managedBlock: {
          markerId: `rule-${flattenedSlug}`,
          content: `@${relRulePath.replace(/\\/g, "/")}`,
        },
      });
    }
  }

  return { actions, warnings };
}

function emitAgyRuleChunks(
  actions: PlannedFileAction[],
  targetRulesDir: string,
  baseName: string,
  rawContent: string,
  description: string,
  splitLargeRules: boolean,
): void {
  const fullWithFm = serializeFrontmatter(
    {
      trigger: "always_on",
      description,
    },
    rawContent,
  );
  if (splitLargeRules && Buffer.byteLength(fullWithFm, "utf8") > AGY_RULE_MAX_BYTES) {
    const parts = splitMarkdownByHeadings(rawContent, AGY_RULE_MAX_BYTES, 200);
    parts.forEach((part, idx) => {
      actions.push({
        kind: "create",
        targetPath: path.join(targetRulesDir, `${baseName}-part-${idx + 1}.md`),
        targetProduct: "agy",
        category: "instructions",
        description: `${description} (part ${idx + 1}/${parts.length})`,
        content: serializeFrontmatter(
          {
            trigger: "always_on",
            description: `${description} (part ${idx + 1}/${parts.length})`,
          },
          part,
        ),
      });
    });
  } else {
    actions.push({
      kind: "create",
      targetPath: path.join(targetRulesDir, `${baseName}.md`),
      targetProduct: "agy",
      category: "instructions",
      description,
      content: fullWithFm,
    });
  }
}

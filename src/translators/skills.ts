import path from "node:path";
import type {
  DiscoveredCommand,
  DiscoveredSkill,
  MigrationWarning,
  PlannedFileAction,
} from "../types.js";
import { serializeFrontmatter } from "../utils/frontmatter.js";
import { slugify } from "../utils/paths.js";

function inferDescription(body: string, fallback: string): string {
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("```"));
  if (lines.length > 0) {
    const first = lines[0].replace(/[*_`]/g, "").trim();
    return first.length > 180 ? `${first.slice(0, 177)}...` : first;
  }
  return fallback;
}

function rewriteClaudeArgumentsForSkill(body: string): string {
  let text = body;
  const hasArgs = /\$ARGUMENTS|\$[1-9]\b/.test(text);
  if (!hasArgs) return text;

  text = text.replace(/\$ARGUMENTS/g, "<user-provided arguments>");
  text = text.replace(/\$([1-9])\b/g, "<argument $1>");
  return `> **Input arguments**: Use the arguments provided by the user when invoking this skill.\n\n${text.trimStart()}`;
}

export function escapeTomlMultilineString(value: string): string {
  // Escape backslashes first, then break up any triple double-quotes
  const escapedBackslashes = value.replace(/\\/g, "\\\\");
  return escapedBackslashes.replace(/"""/g, '\\"\\"\\"');
}

export function toGeminiCommandToml(cmd: DiscoveredCommand): string {
  const description = (
    cmd.description ?? inferDescription(cmd.body, `Migrated command: /${cmd.relativeName}`)
  )
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, " ");

  let prompt = cmd.body.replace(/\$ARGUMENTS/g, "{{args}}");
  if (/\$[1-9]\b/.test(prompt)) {
    prompt = prompt.replace(/\$([1-9])\b/g, "{{args}} (arg $1)");
  }

  return `description = "${description}"\nprompt = """\n${escapeTomlMultilineString(prompt.trim())}\n"""\n`;
}

export const AGY_SKILL_MAX_BYTES = 24_000;

export interface TranslateSkillsInput {
  skills: DiscoveredSkill[];
  commands: DiscoveredCommand[];
  targetAgy: boolean;
  targetGemini: boolean;
  agyGlobalSkillsDir: string;
  geminiGlobalSkillsDir: string;
  geminiGlobalCommandsDir: string;
  workspaceDir?: string;
}

export function translateSkillsAndCommands(input: TranslateSkillsInput): {
  actions: PlannedFileAction[];
  warnings: MigrationWarning[];
} {
  const actions: PlannedFileAction[] = [];
  const warnings: MigrationWarning[] = [];

  for (const skill of input.skills) {
    const slug = slugify(skill.name);
    const hasDesc =
      typeof skill.frontmatter.description === "string" &&
      skill.frontmatter.description.trim().length > 0;
    const description = hasDesc
      ? (skill.frontmatter.description as string).trim()
      : inferDescription(skill.body, `Migrated Claude skill: ${slug}`);

    if (!hasDesc) {
      warnings.push({
        severity: "info",
        category: "skills",
        sourcePath: skill.sourcePath,
        message: `Skill '${skill.name}' was missing a YAML description; inferred one automatically.`,
      });
    }

    const updatedFrontmatter: Record<string, unknown> = {
      ...skill.frontmatter,
      name: slug,
      description,
    };
    const renderedSkillMd = serializeFrontmatter(updatedFrontmatter, skill.body);

    const isGlobal = skill.scope === "global";

    if (input.targetAgy) {
      const bodyBytes = Buffer.byteLength(skill.body, "utf8");
      if (bodyBytes > AGY_SKILL_MAX_BYTES) {
        warnings.push({
          severity: "warn",
          category: "skills",
          sourcePath: skill.sourcePath,
          message: `Skill '${slug}' SKILL.md body is ${bodyBytes} bytes; Antigravity only loads the first ${AGY_SKILL_MAX_BYTES} bytes.`,
          suggestion:
            "Move bulky sections into references/ and link to them from SKILL.md (or ask /migrate-from-claude to split it).",
        });
      }
      const targetDir = path.join(
        isGlobal
          ? input.agyGlobalSkillsDir
          : path.join(path.resolve(input.workspaceDir!), ".agents", "skills"),
        slug,
      );
      if (skill.extraFiles.length > 0) {
        actions.push({
          kind: "copy-dir",
          targetPath: targetDir,
          sourceDir: skill.skillDir,
          targetProduct: "agy",
          category: "skills",
          description: `Copy skill '${slug}' assets (${skill.extraFiles.length} extra file(s))`,
        });
      }
      actions.push({
        kind: "create",
        targetPath: path.join(targetDir, "SKILL.md"),
        targetProduct: "agy",
        category: "skills",
        description: `Write skill '${slug}' SKILL.md`,
        content: renderedSkillMd,
        overwrite: true,
      });
    }

    if (input.targetGemini) {
      const targetDir = path.join(
        isGlobal
          ? input.geminiGlobalSkillsDir
          : path.join(path.resolve(input.workspaceDir!), ".gemini", "skills"),
        slug,
      );
      if (skill.extraFiles.length > 0) {
        actions.push({
          kind: "copy-dir",
          targetPath: targetDir,
          sourceDir: skill.skillDir,
          targetProduct: "gemini-cli",
          category: "skills",
          description: `Copy skill '${slug}' assets for Gemini CLI`,
        });
      }
      actions.push({
        kind: "create",
        targetPath: path.join(targetDir, "SKILL.md"),
        targetProduct: "gemini-cli",
        category: "skills",
        description: `Write skill '${slug}' SKILL.md for Gemini CLI`,
        content: renderedSkillMd,
        overwrite: true,
      });
    }
  }

  for (const cmd of input.commands) {
    const isGlobal = cmd.scope === "global";
    const flattenedSlug = slugify(cmd.relativeName.replace(/\//g, "-"));
    const description =
      cmd.description ??
      inferDescription(cmd.body, `Migrated slash command: /${cmd.relativeName}`);

    if (input.targetAgy) {
      const targetSkillMd = path.join(
        isGlobal
          ? input.agyGlobalSkillsDir
          : path.join(path.resolve(input.workspaceDir!), ".agents", "skills"),
        flattenedSlug,
        "SKILL.md",
      );
      const rendered = serializeFrontmatter(
        {
          name: flattenedSlug,
          description,
        },
        rewriteClaudeArgumentsForSkill(cmd.body),
      );
      actions.push({
        kind: "create",
        targetPath: targetSkillMd,
        targetProduct: "agy",
        category: "commands",
        description: `Convert command /${cmd.relativeName} to AGY skill '${flattenedSlug}'`,
        content: rendered,
      });
    }

    if (input.targetGemini) {
      const relParts = cmd.relativeName
        .split("/")
        .map((part) => slugify(part));
      const targetToml = path.join(
        isGlobal
          ? input.geminiGlobalCommandsDir
          : path.join(path.resolve(input.workspaceDir!), ".gemini", "commands"),
        ...relParts,
      ) + ".toml";
      actions.push({
        kind: "create",
        targetPath: targetToml,
        targetProduct: "gemini-cli",
        category: "commands",
        description: `Convert command /${cmd.relativeName} to Gemini CLI TOML command`,
        content: toGeminiCommandToml(cmd),
      });
    }
  }

  return { actions, warnings };
}

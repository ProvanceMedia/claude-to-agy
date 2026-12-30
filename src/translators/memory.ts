import path from "node:path";
import type {
  DiscoveredAutoMemory,
  DiscoveredClaudeAiExport,
  MigrationWarning,
  PlannedFileAction,
} from "../types.js";
import { serializeFrontmatter } from "../utils/frontmatter.js";
import { isDirectory } from "../utils/fs.js";
import { slugify } from "../utils/paths.js";

export interface TranslateMemoryInput {
  autoMemories: DiscoveredAutoMemory[];
  claudeAiExport?: DiscoveredClaudeAiExport;
  targetAgy: boolean;
  targetGemini: boolean;
  agyGlobalRulesDir: string;
  agyGlobalSkillsDir: string;
  agyArchiveDir: string;
  geminiGlobalDir: string;
  geminiGlobalMdPath: string;
  geminiGlobalSkillsDir: string;
  workspaceDir?: string;
  migrateAllProjectMemories?: boolean;
  existingSkillSlugs?: Set<string>;
}

export function translateMemoriesAndExport(input: TranslateMemoryInput): {
  actions: PlannedFileAction[];
  warnings: MigrationWarning[];
} {
  const actions: PlannedFileAction[] = [];
  const warnings: MigrationWarning[] = [];

  const resolvedWs = input.workspaceDir ? path.resolve(input.workspaceDir) : undefined;
  const bundledProjectRefs: { projectSlug: string; fileName: string; title: string; path: string }[] = [];
  const geminiGlobalMemorySections: string[] = [];

  for (const mem of input.autoMemories) {
    const projectSlug = slugify(
      mem.resolvedProjectPath ? path.basename(mem.resolvedProjectPath) : mem.encodedDir,
    );
    const projectExistsOnDisk =
      mem.resolvedProjectPath !== undefined && isDirectory(mem.resolvedProjectPath);
    const shouldWriteIntoProject =
      projectExistsOnDisk &&
      (Boolean(input.migrateAllProjectMemories) ||
        (resolvedWs !== undefined &&
          path.resolve(mem.resolvedProjectPath!) === resolvedWs));

    const projectGeminiSections: string[] = [];

    for (const entry of mem.entries) {
      const entrySlug = slugify(entry.filename.replace(/\.md$/i, ""));
      const isGlobalMemory = entry.type === "user" || entry.type === "feedback";

      if (isGlobalMemory) {
        if (input.targetAgy) {
          const trigger = entry.type === "user" ? "always_on" : "model_decision";
          actions.push({
            kind: "create",
            targetPath: path.join(
              input.agyGlobalRulesDir,
              `memory-${entry.type}-${projectSlug}-${entrySlug}.md`,
            ),
            targetProduct: "agy",
            category: "memory",
            description: `Migrate ${entry.type} memory '${entry.name}' (${projectSlug})`,
            content: serializeFrontmatter(
              {
                trigger,
                description:
                  entry.description ?? `Migrated ${entry.type} memory: ${entry.name}`,
              },
              entry.body,
            ),
          });
        }
        if (input.targetGemini) {
          geminiGlobalMemorySections.push(
            `## ${entry.name} (${entry.type})\n\n${entry.body}`,
          );
        }
      } else if (shouldWriteIntoProject && mem.resolvedProjectPath) {
        if (input.targetAgy) {
          actions.push({
            kind: "create",
            targetPath: path.join(
              mem.resolvedProjectPath,
              ".agents",
              "rules",
              `claude-memory-${entrySlug}.md`,
            ),
            targetProduct: "agy",
            category: "memory",
            description: `Migrate project memory '${entry.name}' into ${projectSlug}/.agents/rules/`,
            content: serializeFrontmatter(
              {
                trigger: "model_decision",
                description:
                  entry.description ?? `Project memory (${entry.type}): ${entry.name}`,
              },
              entry.body,
            ),
          });
        }
        if (input.targetGemini) {
          projectGeminiSections.push(`## ${entry.name} (${entry.type})\n\n${entry.body}`);
        }
      } else if (input.targetAgy) {
        const refFileName = `${entrySlug}.md`;
        const relPath = `references/${projectSlug}/${refFileName}`;
        actions.push({
          kind: "create",
          targetPath: path.join(
            input.agyGlobalSkillsDir,
            "project-memories",
            relPath,
          ),
          targetProduct: "agy",
          category: "memory",
          description: `Archive project memory '${entry.name}' in project-memories skill`,
          content: `# ${entry.name}\n\n- **Project**: \`${mem.resolvedProjectPath ?? mem.encodedDir}\`\n- **Type**: \`${entry.type}\`\n\n${entry.body}\n`,
        });
        bundledProjectRefs.push({
          projectSlug,
          fileName: refFileName,
          title: entry.name,
          path: relPath,
        });
      }
    }

    if (projectGeminiSections.length > 0 && mem.resolvedProjectPath && input.targetGemini) {
      const targetMemPath = path.join(
        mem.resolvedProjectPath,
        ".gemini",
        "claude-migrated-memory.md",
      );
      actions.push({
        kind: "create",
        targetPath: targetMemPath,
        targetProduct: "gemini-cli",
        category: "memory",
        description: `Write Gemini CLI project memory for ${projectSlug}`,
        content: `# Migrated Claude Code Project Memory\n\n${projectGeminiSections.join("\n\n---\n\n")}\n`,
      });
      actions.push({
        kind: "update",
        targetPath: path.join(mem.resolvedProjectPath, "GEMINI.md"),
        targetProduct: "gemini-cli",
        category: "memory",
        description: `Import migrated project memory in ${projectSlug}/GEMINI.md`,
        managedBlock: {
          markerId: "claude-project-memory",
          content: "@.gemini/claude-migrated-memory.md",
        },
      });
    }
  }

  if (bundledProjectRefs.length > 0 && input.targetAgy) {
    const byProject = new Map<string, typeof bundledProjectRefs>();
    for (const ref of bundledProjectRefs) {
      const list = byProject.get(ref.projectSlug) ?? [];
      list.push(ref);
      byProject.set(ref.projectSlug, list);
    }

    const projectSections: string[] = [];
    const summaryLines: string[] = [];
    for (const [slug, refs] of Array.from(byProject.entries()).sort((a, b) =>
      a[0].localeCompare(b[0]),
    )) {
      summaryLines.push(
        `- **${slug}** (${refs.length} ${refs.length === 1 ? "entry" : "entries"}) — \`./references/${slug}/\``,
      );
      projectSections.push(
        `## ${slug}\n\n${refs.map((r) => `- [${r.title}](./${slug}/${r.fileName})`).join("\n")}`,
      );
    }

    actions.push({
      kind: "create",
      targetPath: path.join(
        input.agyGlobalSkillsDir,
        "project-memories",
        "references",
        "INDEX.md",
      ),
      targetProduct: "agy",
      category: "memory",
      description: `Create project-memories full index (${bundledProjectRefs.length} entries)`,
      content: `# Migrated Claude Code Project Memories Index\n\n${projectSections.join("\n\n")}\n`,
    });

    const skillBody = [
      "# Migrated Claude Code Project Memories",
      "",
      `Reference archive containing ${bundledProjectRefs.length} note(s) across ${byProject.size} project(s), imported from Claude Code auto-memory directories.`,
      "",
      "Browse the full entry list in [references/INDEX.md](./references/INDEX.md).",
      "",
      "## Projects",
      "",
      ...summaryLines,
      "",
    ].join("\n");

    actions.push({
      kind: "create",
      targetPath: path.join(
        input.agyGlobalSkillsDir,
        "project-memories",
        "SKILL.md",
      ),
      targetProduct: "agy",
      category: "memory",
      description: `Create project-memories skill (${byProject.size} projects, ${bundledProjectRefs.length} entries)`,
      content: serializeFrontmatter(
        {
          name: "project-memories",
          description:
            "Reference archive of migrated Claude Code project and technical auto-memories. Activate when recalling historical project context or conventions.",
        },
        skillBody,
      ),
    });
  }

  if (geminiGlobalMemorySections.length > 0 && input.targetGemini) {
    actions.push({
      kind: "create",
      targetPath: path.join(input.geminiGlobalDir, "claude-migrated-memory.md"),
      targetProduct: "gemini-cli",
      category: "memory",
      description: "Write Gemini CLI global migrated auto-memory file",
      content: `# Migrated Claude Code Memories\n\n${geminiGlobalMemorySections.join("\n\n---\n\n")}\n`,
    });
    actions.push({
      kind: "update",
      targetPath: input.geminiGlobalMdPath,
      targetProduct: "gemini-cli",
      category: "memory",
      description: "Import @claude-migrated-memory.md in ~/.gemini/GEMINI.md",
      managedBlock: {
        markerId: "claude-auto-memory",
        content: "@claude-migrated-memory.md",
      },
    });
  }

  // Claude.ai Web Export
  const exp = input.claudeAiExport;
  if (exp) {
    if (exp.conversationsMemory) {
      if (input.targetAgy) {
        actions.push({
          kind: "create",
          targetPath: path.join(input.agyGlobalRulesDir, "claude-ai-memory.md"),
          targetProduct: "agy",
          category: "export",
          description: "Migrate Claude.ai global conversations memory",
          content: serializeFrontmatter(
            {
              trigger: "always_on",
              description: "Migrated Claude.ai user memory from data export",
            },
            exp.conversationsMemory,
          ),
        });
      }
      if (input.targetGemini) {
        actions.push({
          kind: "create",
          targetPath: path.join(input.geminiGlobalDir, "claude-ai-memory.md"),
          targetProduct: "gemini-cli",
          category: "export",
          description: "Write Claude.ai memory for Gemini CLI",
          content: `# Claude.ai User Memory\n\n${exp.conversationsMemory}\n`,
        });
        actions.push({
          kind: "update",
          targetPath: input.geminiGlobalMdPath,
          targetProduct: "gemini-cli",
          category: "export",
          description: "Import @claude-ai-memory.md in ~/.gemini/GEMINI.md",
          managedBlock: {
            markerId: "claude-ai-memory",
            content: "@claude-ai-memory.md",
          },
        });
      }
    }

    if (exp.memoryFiles && exp.memoryFiles.length > 0) {
      const takenNames = new Set<string>();
      const indexLines: string[] = [
        "# Claude.ai Memory Files Index",
        "",
        `Imported ${exp.memoryFiles.length} structured memory file(s) from Claude.ai export.`,
        "",
      ];

      for (const mf of exp.memoryFiles) {
        const baseSlug = slugify(mf.path.replace(/\.[^.]+$/, "").replace(/\//g, "-"));
        let fileName = `${baseSlug}.md`;
        let suffix = 2;
        while (takenNames.has(fileName)) {
          fileName = `${baseSlug}-${suffix}.md`;
          suffix += 1;
        }
        takenNames.add(fileName);

        const header = [
          `# ${mf.path}`,
          "",
          ...(mf.updatedAt ? [`- **Updated**: ${mf.updatedAt}`, ""] : []),
          mf.content.trim(),
          "",
        ].join("\n");

        indexLines.push(`- [${mf.path}](./${fileName})`);

        if (input.targetAgy) {
          actions.push({
            kind: "create",
            targetPath: path.join(
              input.agyGlobalSkillsDir,
              "ai-memories",
              "references",
              fileName,
            ),
            targetProduct: "agy",
            category: "export",
            description: `Migrate Claude.ai memory file '${mf.path}'`,
            content: header,
          });
        }
        if (input.targetGemini) {
          actions.push({
            kind: "create",
            targetPath: path.join(
              input.geminiGlobalSkillsDir,
              "ai-memories",
              "references",
              fileName,
            ),
            targetProduct: "gemini-cli",
            category: "export",
            description: `Migrate Claude.ai memory file '${mf.path}' for Gemini CLI`,
            content: header,
          });
        }
      }

      const indexContent = indexLines.join("\n") + "\n";
      const skillMd = serializeFrontmatter(
        {
          name: "ai-memories",
          description:
            "Structured memory files imported from Claude.ai web export. Activate when recalling user context, preferences, or notes saved in Claude.ai memory.",
        },
        [
          "# Migrated Claude.ai Memory Files",
          "",
          `Contains ${exp.memoryFiles.length} structured memory note(s) imported from your Claude.ai export.`,
          "",
          "Browse the full list in [references/INDEX.md](./references/INDEX.md).",
          "",
        ].join("\n"),
      );

      if (input.targetAgy) {
        actions.push({
          kind: "create",
          targetPath: path.join(
            input.agyGlobalSkillsDir,
            "ai-memories",
            "references",
            "INDEX.md",
          ),
          targetProduct: "agy",
          category: "export",
          description: `Create ai-memories index (${exp.memoryFiles.length} files)`,
          content: indexContent,
        });
        actions.push({
          kind: "create",
          targetPath: path.join(
            input.agyGlobalSkillsDir,
            "ai-memories",
            "SKILL.md",
          ),
          targetProduct: "agy",
          category: "export",
          description: `Create ai-memories skill (${exp.memoryFiles.length} files)`,
          content: skillMd,
        });
      }
      if (input.targetGemini) {
        actions.push({
          kind: "create",
          targetPath: path.join(
            input.geminiGlobalSkillsDir,
            "ai-memories",
            "references",
            "INDEX.md",
          ),
          targetProduct: "gemini-cli",
          category: "export",
          description: "Create ai-memories index for Gemini CLI",
          content: indexContent,
        });
        actions.push({
          kind: "create",
          targetPath: path.join(
            input.geminiGlobalSkillsDir,
            "ai-memories",
            "SKILL.md",
          ),
          targetProduct: "gemini-cli",
          category: "export",
          description: "Create ai-memories skill for Gemini CLI",
          content: skillMd,
        });
      }
    }

    const usedSlugs = new Set<string>(input.existingSkillSlugs ?? []);
    usedSlugs.add("project-memories");
    usedSlugs.add("ai-memories");

    for (const proj of exp.projects) {
      if (proj.isStarterProject) {
        warnings.push({
          severity: "info",
          category: "export",
          message: `Skipped Claude.ai starter tutorial project '${proj.name}'.`,
        });
        continue;
      }

      const baseSlug = slugify(proj.name);
      let projSlug = baseSlug;
      if (usedSlugs.has(projSlug)) {
        projSlug = `${baseSlug}-project`;
      }
      let n = 2;
      while (usedSlugs.has(projSlug)) {
        projSlug = `${baseSlug}-project-${n}`;
        n += 1;
      }
      usedSlugs.add(projSlug);
      const projMemory = exp.projectMemories[proj.uuid];
      const parts: string[] = [`# ${proj.name}`];
      if (proj.description) parts.push(proj.description);
      if (proj.promptTemplate) {
        parts.push(`## Project Instructions\n\n${proj.promptTemplate}`);
      }
      if (projMemory) {
        parts.push(`## Project Memory\n\n${projMemory}`);
      }

      const refLinks: string[] = [];
      for (const doc of proj.docs) {
        const safeDocName = `${slugify(doc.fileName.replace(/\.[^.]+$/, ""))}${path.extname(doc.fileName) || ".md"}`;
        const relRef = `references/${safeDocName}`;
        refLinks.push(`- [${doc.fileName}](./${relRef})`);

        if (input.targetAgy) {
          actions.push({
            kind: "create",
            targetPath: path.join(input.agyGlobalSkillsDir, projSlug, relRef),
            targetProduct: "agy",
            category: "export",
            description: `Save Claude.ai project doc '${doc.fileName}' (${proj.name})`,
            content: doc.content,
          });
        }
        if (input.targetGemini) {
          actions.push({
            kind: "create",
            targetPath: path.join(input.geminiGlobalSkillsDir, projSlug, relRef),
            targetProduct: "gemini-cli",
            category: "export",
            description: `Save Claude.ai project doc '${doc.fileName}' for Gemini CLI`,
            content: doc.content,
          });
        }
      }

      if (refLinks.length > 0) {
        parts.push(`## Reference Documents\n\n${refLinks.join("\n")}`);
      }

      const skillMd = serializeFrontmatter(
        {
          name: projSlug,
          description:
            proj.description ||
            `Migrated Claude.ai Project '${proj.name}' with instructions and reference docs.`,
        },
        parts.join("\n\n"),
      );

      if (input.targetAgy) {
        actions.push({
          kind: "create",
          targetPath: path.join(input.agyGlobalSkillsDir, projSlug, "SKILL.md"),
          targetProduct: "agy",
          category: "export",
          description: `Convert Claude.ai Project '${proj.name}' to AGY skill '${projSlug}'`,
          content: skillMd,
        });
      }
      if (input.targetGemini) {
        actions.push({
          kind: "create",
          targetPath: path.join(input.geminiGlobalSkillsDir, projSlug, "SKILL.md"),
          targetProduct: "gemini-cli",
          category: "export",
          description: `Convert Claude.ai Project '${proj.name}' to Gemini CLI skill '${projSlug}'`,
          content: skillMd,
        });
      }
    }

    if (exp.conversations.length > 0) {
      const indexRows: string[] = [
        "# Claude.ai Conversation Archive",
        "",
        `Archived ${exp.conversations.length} conversation(s) from \`${path.basename(exp.sourcePath)}\`.`,
        "",
        "| Date | Title | Messages | File |",
        "| --- | --- | --- | --- |",
      ];

      for (let idx = 0; idx < exp.conversations.length; idx++) {
        const conv = exp.conversations[idx];
        const datePrefix = conv.createdAt ? conv.createdAt.slice(0, 10) : "undated";
        const fileName = `${datePrefix}-${slugify(conv.name).slice(0, 48)}-${idx + 1}.md`;
        const relPath = path.posix.join("conversations", fileName);
        const safeTitle = conv.name.replace(/\|/g, "\\|");
        indexRows.push(
          `| ${datePrefix} | ${safeTitle} | ${conv.messages.length} | [Open](${relPath}) |`,
        );

        const bodyLines: string[] = [`# ${conv.name}`, ""];
        if (conv.createdAt) bodyLines.push(`- **Created**: ${conv.createdAt}`);
        if (conv.updatedAt) bodyLines.push(`- **Updated**: ${conv.updatedAt}`);
        if (conv.summary) {
          bodyLines.push("", "## Summary", "", conv.summary);
        }
        bodyLines.push("", "## Transcript", "");
        for (const msg of conv.messages) {
          const speaker = msg.sender === "human" ? "User" : "Claude";
          bodyLines.push(`### ${speaker}`, "", msg.text.trim(), "");
        }

        actions.push({
          kind: "create",
          targetPath: path.join(input.agyArchiveDir, "conversations", fileName),
          targetProduct: "archive",
          category: "export",
          description: `Archive Claude.ai conversation '${conv.name}'`,
          content: bodyLines.join("\n"),
        });
      }

      actions.push({
        kind: "create",
        targetPath: path.join(input.agyArchiveDir, "INDEX.md"),
        targetProduct: "archive",
        category: "export",
        description: `Create searchable conversation archive index (${exp.conversations.length} conversations)`,
        content: indexRows.join("\n") + "\n",
      });
    }
  }

  return { actions, warnings };
}

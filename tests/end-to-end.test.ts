import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { executeMigrationPlan } from "../src/executor.js";
import { buildMigrationPlan } from "../src/planner.js";
import { scanAllSources } from "../src/scanners/index.js";
import { rollbackRun } from "../src/utils/backup.js";
import { getPlatformPaths } from "../src/utils/paths.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "c2a-e2e-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("end-to-end migration, idempotency, rollback, and install-skill", () => {
  it("migrates all 4 sources into AGY + Gemini CLI, stays idempotent, and rolls back cleanly", () => {
    const home = makeTempDir("c2a-e2e-home-");
    const ws = path.join(home, "repo");
    fs.mkdirSync(path.join(home, ".claude", "skills", "lint-check"), { recursive: true });
    fs.mkdirSync(path.join(home, ".claude", "commands"), { recursive: true });
    fs.mkdirSync(path.join(home, ".claude", "agents"), { recursive: true });
    fs.mkdirSync(path.join(home, ".claude", "projects", "-fake-repo", "memory"), { recursive: true });
    fs.mkdirSync(path.join(home, ".config", "Claude"), { recursive: true });
    fs.mkdirSync(path.join(ws, ".claude", "rules"), { recursive: true });

    // Pre-existing Gemini GEMINI.md to test backup & restore
    fs.mkdirSync(path.join(home, ".gemini"), { recursive: true });
    const preExistingGeminiMd = "# My Existing Gemini Notes\nKeep me intact.\n";
    fs.writeFileSync(path.join(home, ".gemini", "GEMINI.md"), preExistingGeminiMd);

    // Sources
    fs.writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "# Global\nBe concise.\n");
    fs.writeFileSync(
      path.join(home, ".claude", "skills", "lint-check", "SKILL.md"),
      "---\nname: lint-check\ndescription: Run lint\n---\nCheck lint.\n",
    );
    fs.writeFileSync(
      path.join(home, ".claude", "commands", "review.md"),
      "---\ndescription: Review PR\n---\nReview $ARGUMENTS\n",
    );
    fs.writeFileSync(
      path.join(home, ".claude", "agents", "auditor.md"),
      "---\nname: auditor\ndescription: Audit\ntools: Read, Bash\n---\nAudit code.\n",
    );
    fs.writeFileSync(
      path.join(home, ".claude", "settings.json"),
      JSON.stringify({
        permissions: { allow: ["Bash(git status *)"], deny: ["Read(.env)"] },
        hooks: {
          PreToolUse: [
            { matcher: "Bash", hooks: [{ type: "command", command: "echo check", timeout: 5 }] },
          ],
        },
      }),
    );
    fs.writeFileSync(
      path.join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          gh: { command: "npx", args: ["-y", "gh-mcp"], env: { GH_TOKEN: "ghp_secret1234567890abcdef" } },
        },
      }),
    );
    fs.writeFileSync(
      path.join(home, ".claude", "projects", "-fake-repo", "memory", "feedback_style.md"),
      "---\nname: Short\ndescription: Short replies\ntype: feedback\n---\nKeep it short.\n",
    );
    fs.writeFileSync(
      path.join(home, ".config", "Claude", "claude_desktop_config.json"),
      JSON.stringify({
        mcpServers: { localfs: { command: "fs-mcp", args: ["/tmp"] } },
      }),
    );
    fs.writeFileSync(path.join(ws, "CLAUDE.md"), "# Repo rules\nRun tests.\n");
    fs.writeFileSync(
      path.join(ws, ".claude", "rules", "ts.md"),
      "---\npaths: \"*.ts\"\ndescription: TS rules\n---\nUse strict TS.\n",
    );

    const exportZip = path.join(home, "claude-export.zip");
    fs.writeFileSync(
      exportZip,
      zipSync({
        "memories.json": strToU8(JSON.stringify({ conversations_memory: "Likes Vim keybindings." })),
        "projects.json": strToU8(
          JSON.stringify([
            {
              uuid: "p1",
              name: "API Docs",
              description: "Docs helper",
              prompt_template: "Be precise.",
              docs: [{ uuid: "d1", file_name: "guide.md", content: "# Guide\nRead this." }],
            },
          ]),
        ),
        "conversations.json": strToU8(
          JSON.stringify([
            {
              uuid: "c1",
              name: "First Chat",
              created_at: "2026-11-01T12:00:00Z",
              updated_at: "2026-11-01T12:30:00Z",
              chat_messages: [{ sender: "human", text: "Hi", created_at: "2026-11-01T12:00:00Z" }],
            },
          ]),
        ),
      }),
    );

    const scan = scanAllSources({
      homeDir: home,
      platform: "linux",
      workspaceDir: ws,
      exportPath: exportZip,
    });
    const options = {
      target: "both" as const,
      layout: "plugin" as const,
      pluginName: "migrated-claude",
      homeDir: home,
      platform: "linux" as const,
      workspaceDir: ws,
      hookShim: true,
    };

    const plan = buildMigrationPlan(scan, options);
    const run1 = executeMigrationPlan(plan, options);
    const paths = getPlatformPaths({ homeDir: home, platform: "linux" });
    const pluginDir = path.join(paths.agyPluginsDir, "migrated-claude");

    // Verify AGY plugin files
    expect(fs.existsSync(path.join(pluginDir, "plugin.json"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "hooks.json"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "hooks", "claude-hook-shim.mjs"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "mcp_config.json"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "rules", "claude-global.md"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "rules", "claude-ai-memory.md"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "skills", "lint-check", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "skills", "review", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "skills", "claude-project-api-docs", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "skills", "claude-project-api-docs", "references", "guide.md"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "agents", "auditor.md"))).toBe(true);

    // Verify sensitive file mode 0600 on POSIX
    if (process.platform !== "win32") {
      const mcpMode = fs.statSync(path.join(pluginDir, "mcp_config.json")).mode & 0o777;
      expect(mcpMode).toBe(0o600);
    }

    // Verify workspace AGY files
    expect(fs.existsSync(path.join(ws, "AGENTS.md"))).toBe(true);
    expect(fs.existsSync(path.join(ws, ".agents", "rules", "ts.md"))).toBe(true);

    // Verify AGY CLI settings
    expect(fs.existsSync(paths.agyCliSettingsPath)).toBe(true);

    // Verify Gemini CLI files
    expect(fs.existsSync(paths.geminiSettingsPath)).toBe(true);
    expect(fs.existsSync(path.join(paths.geminiCommandsDir, "review.toml"))).toBe(true);
    const geminiMdAfter = fs.readFileSync(paths.geminiMdPath, "utf8");
    expect(geminiMdAfter).toContain("Keep me intact.");
    expect(geminiMdAfter).toContain("@claude-global-instructions.md");
    expect(geminiMdAfter).toContain("@claude-migrated-memory.md");
    expect(geminiMdAfter).toContain("@claude-ai-memory.md");

    // Verify archive
    expect(fs.existsSync(path.join(paths.agyArchiveDir, "INDEX.md"))).toBe(true);

    // Idempotency: re-run same plan
    const run2 = executeMigrationPlan(plan, options);
    expect(run2.appliedCount).toBe(0);
    const geminiMdSecond = fs.readFileSync(paths.geminiMdPath, "utf8");
    expect(geminiMdSecond).toBe(geminiMdAfter);

    // Rollback run1 restores pre-existing GEMINI.md and deletes created files
    rollbackRun(paths.backupRootDir, run1.runId);
    expect(fs.readFileSync(paths.geminiMdPath, "utf8")).toBe(preExistingGeminiMd);
    expect(fs.existsSync(path.join(pluginDir, "plugin.json"))).toBe(false);
    expect(fs.existsSync(path.join(ws, "AGENTS.md"))).toBe(false);
    expect(fs.existsSync(path.join(paths.agyArchiveDir, "INDEX.md"))).toBe(false);
  });

  it("installs bundled AGY plugin and Gemini CLI skill via CLI install-skill", () => {
    const home = makeTempDir("c2a-install-");
    const cliPath = path.resolve("dist/cli.js");
    const res = spawnSync("node", [cliPath, "install-skill", "--target", "both"], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: "utf8",
    });

    expect(res.status).toBe(0);
    expect(
      fs.existsSync(path.join(home, ".gemini", "config", "plugins", "claude-to-agy", "plugin.json")),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(home, ".gemini", "skills", "migrate-from-claude", "SKILL.md")),
    ).toBe(true);
  });
});

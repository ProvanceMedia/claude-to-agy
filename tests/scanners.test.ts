import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { scanAllSources, scanClaudeAiExport } from "../src/scanners/index.js";
import { decodeClaudeProjectPath, isTempProjectPath } from "../src/utils/paths.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "c2a-scan-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("path utilities", () => {
  it("decodes hyphenated and dotted project paths via backtracking", () => {
    const tree: Record<string, string[]> = {
      "/": ["Users"],
      "/Users": ["alice"],
      "/Users/alice": ["dev", "other"],
      "/Users/alice/dev": ["control-system", "control", ".agents"],
      "/Users/alice/dev/control-system": [],
      "/Users/alice/dev/control": ["other"],
      "/Users/alice/dev/.agents": [],
    };
    const listDir = (dir: string) => tree[dir.replace(/\\/g, "/")] ?? null;

    expect(
      decodeClaudeProjectPath("-Users-alice-dev-control-system", listDir)?.replace(/\\/g, "/"),
    ).toBe("/Users/alice/dev/control-system");
    expect(
      decodeClaudeProjectPath("-Users-alice-dev--agents", listDir)?.replace(/\\/g, "/"),
    ).toBe("/Users/alice/dev/.agents");
  });

  it("identifies temp project paths", () => {
    expect(isTempProjectPath("/private/tmp/claude-test")).toBe(true);
    expect(isTempProjectPath("-private-var-folders-3x-abc")).toBe(true);
    expect(isTempProjectPath("/Users/alice/dev/my-app")).toBe(false);
  });
});

describe("scanners", () => {
  it("scans Claude Code global, workspace, and Claude Desktop configs", () => {
    const home = makeTempDir("c2a-home-");
    const ws = path.join(home, "dev", "my-app");
    fs.mkdirSync(path.join(home, ".claude", "skills", "deploy"), { recursive: true });
    fs.mkdirSync(path.join(home, ".claude", "commands", "git"), { recursive: true });
    fs.mkdirSync(path.join(home, ".claude", "agents"), { recursive: true });
    fs.mkdirSync(path.join(home, ".claude", "projects", "-private-tmp-throwaway", "memory"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(home, ".claude", "projects", "-fake-real-proj", "memory"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(ws, ".claude", "rules", "frontend"), { recursive: true });
    fs.mkdirSync(path.join(home, ".config", "Claude"), { recursive: true });

    fs.writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "# Global Instructions\nUse TypeScript.\n");
    fs.writeFileSync(
      path.join(home, ".claude", "skills", "deploy", "SKILL.md"),
      "---\nname: deploy\ndescription: Deploy app\n---\nRun deploy.\n",
    );
    fs.writeFileSync(
      path.join(home, ".claude", "skills", "deploy", "helper.sh"),
      "#!/bin/sh\necho ok\n",
    );
    fs.writeFileSync(
      path.join(home, ".claude", "commands", "git", "commit.md"),
      "---\ndescription: Smart commit\n---\nCommit $ARGUMENTS\n",
    );
    fs.writeFileSync(
      path.join(home, ".claude", "agents", "reviewer.md"),
      "---\nname: reviewer\ndescription: Code reviewer\ntools: Read, Bash\n---\nReview code.\n",
    );
    fs.writeFileSync(
      path.join(home, ".claude", "settings.json"),
      JSON.stringify({
        permissions: { allow: ["Bash(git status *)"], deny: ["Read(.env)"] },
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: "echo guard", timeout: 10 }],
            },
          ],
        },
      }),
    );
    fs.writeFileSync(
      path.join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_TOKEN: "ghp_1234567890abcdef12345" } },
          legacy: { type: "sse", url: "https://example.com/sse" },
        },
      }),
    );
    fs.writeFileSync(
      path.join(home, ".claude", "projects", "-private-tmp-throwaway", "memory", "temp.md"),
      "---\nname: Temp\ntype: project\n---\nNoise\n",
    );
    fs.writeFileSync(
      path.join(home, ".claude", "projects", "-fake-real-proj", "memory", "prefs.md"),
      "---\nname: Concise\ndescription: Prefer concise replies\ntype: feedback\n---\nKeep answers brief.\n",
    );
    fs.writeFileSync(
      path.join(home, ".config", "Claude", "claude_desktop_config.json"),
      JSON.stringify({
        mcpServers: {
          sqlite: { command: "sqlite-mcp", args: ["db.sqlite"] },
        },
      }),
    );
    fs.writeFileSync(path.join(ws, "CLAUDE.md"), "# Workspace\nFollow repo conventions.\n");
    fs.writeFileSync(
      path.join(ws, ".claude", "rules", "frontend", "react.md"),
      "---\npaths:\n  - \"*.tsx\"\ndescription: React rules\n---\nUse hooks.\n",
    );
    fs.writeFileSync(
      path.join(ws, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          api: { url: "https://mcp.example.com/mcp" },
        },
      }),
    );

    const scan = scanAllSources({
      homeDir: home,
      platform: "linux",
      workspaceDir: ws,
    });

    expect(scan.instructions).toHaveLength(2);
    expect(scan.rules).toHaveLength(1);
    expect(scan.rules[0].pathsGlobs).toEqual(["*.tsx"]);
    expect(scan.skills).toHaveLength(1);
    expect(scan.skills[0].extraFiles).toEqual(["helper.sh"]);
    expect(scan.commands).toHaveLength(1);
    expect(scan.commands[0].relativeName).toBe("git/commit");
    expect(scan.agents).toHaveLength(1);
    expect(scan.mcpServers.map((s) => s.name).sort()).toEqual(["api", "github", "legacy", "sqlite"]);
    expect(scan.mcpServers.find((s) => s.name === "legacy")?.transport).toBe("sse");
    expect(scan.permissions).toHaveLength(2);
    expect(scan.hooks).toHaveLength(1);
    expect(scan.skippedTempMemoryCount).toBe(1);
    expect(scan.autoMemories).toHaveLength(1);
    expect(scan.autoMemories[0].entries[0].type).toBe("feedback");
  });

  it("parses Claude.ai zip exports and rejects unsafe zip traversal entries", () => {
    const dir = makeTempDir("c2a-zip-");
    const zipPath = path.join(dir, "export.zip");
    const zipped = zipSync({
      "users.json": strToU8(JSON.stringify([{ full_name: "Alice", email_address: "alice@example.com" }])),
      "memories.json": strToU8(
        JSON.stringify({
          conversations_memory: "Alice prefers TypeScript and concise answers.",
          project_memories: { "proj-1": "Project uses Vitest." },
        }),
      ),
      "projects.json": strToU8(
        JSON.stringify([
          {
            uuid: "proj-1",
            name: "Migration Toolkit",
            description: "Build migration CLI",
            prompt_template: "Write clean TypeScript.",
            docs: [{ uuid: "d1", file_name: "notes.md", content: "# Notes\nDetails here." }],
          },
        ]),
      ),
      "conversations.json": strToU8(
        JSON.stringify([
          {
            uuid: "c1",
            name: "Design Discussion",
            created_at: "2026-10-01T10:00:00Z",
            updated_at: "2026-10-01T11:00:00Z",
            chat_messages: [
              { sender: "human", text: "Hello", created_at: "2026-10-01T10:00:00Z" },
              { sender: "assistant", text: "Hi Alice!", created_at: "2026-10-01T10:01:00Z" },
            ],
          },
        ]),
      ),
      "../evil.txt": strToU8("malicious"),
    });
    fs.writeFileSync(zipPath, zipped);

    const { claudeAiExport, warnings } = scanClaudeAiExport(zipPath);
    expect(claudeAiExport).toBeDefined();
    expect(claudeAiExport!.user?.fullName).toBe("Alice");
    expect(claudeAiExport!.conversationsMemory).toContain("TypeScript");
    expect(claudeAiExport!.projects).toHaveLength(1);
    expect(claudeAiExport!.projects[0].docs).toHaveLength(1);
    expect(claudeAiExport!.conversations).toHaveLength(1);
    expect(warnings.some((w) => w.message.includes("unsafe zip entry"))).toBe(true);
  });

  it("skips home directory as workspace so global ~/.claude/ items are never duplicated", () => {
    const home = makeTempDir("c2a-home-dedupe-");
    fs.mkdirSync(path.join(home, ".claude", "skills", "lint"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".claude", "skills", "lint", "SKILL.md"),
      "---\nname: lint\ndescription: Run lint\n---\nLint.\n",
    );
    fs.writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "# Global\n");

    const scan = scanAllSources({
      homeDir: home,
      platform: "linux",
      workspaceDir: home,
    });

    expect(scan.skills).toHaveLength(1);
    expect(scan.instructions).toHaveLength(1);
    expect(
      scan.warnings.some((w) =>
        w.message.includes("Skipped workspace scan for home directory"),
      ),
    ).toBe(true);
  });

  it("scans a folder of multi-part Claude.ai export zips and merges them", () => {
    const dir = makeTempDir("c2a-multizip-");
    fs.writeFileSync(
      path.join(dir, "memories-000.zip"),
      zipSync({
        "memories.json": strToU8(
          JSON.stringify({
            conversations_memory: "Prefers short sentences.",
            project_memories: { p1: "Uses TypeScript." },
          }),
        ),
      }),
    );
    fs.writeFileSync(
      path.join(dir, "projects-000.zip"),
      zipSync({
        "projects.json": strToU8(
          JSON.stringify([
            { uuid: "p1", name: "App", description: "My app", prompt_template: "Be concise.", docs: [] },
          ]),
        ),
      }),
    );
    fs.writeFileSync(
      path.join(dir, "conversations-000.zip"),
      zipSync({
        "conversations.json": strToU8(
          JSON.stringify([
            { uuid: "c1", name: "Plan", created_at: "2026-12-30T10:00:00Z", chat_messages: [] },
          ]),
        ),
      }),
    );

    const { claudeAiExport, warnings } = scanClaudeAiExport(dir);
    expect(warnings).toHaveLength(0);
    expect(claudeAiExport?.conversationsMemory).toBe("Prefers short sentences.");
    expect(claudeAiExport?.projectMemories.p1).toBe("Uses TypeScript.");
    expect(claudeAiExport?.projects).toHaveLength(1);
    expect(claudeAiExport?.conversations).toHaveLength(1);
  });

  it("scans manifest-*.json and warns clearly when memories/projects zips are missing", () => {
    const dir = makeTempDir("c2a-manifest-");
    const manifestPath = path.join(dir, "manifest-test.json");
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        data_files: [
          { category: "memories", filename: "memories-000.zip" },
          { category: "projects", filename: "projects-000.zip" },
          { category: "conversations", filename: "conversations-000.zip" },
        ],
      }),
    );

    // Missing zips -> action-required warning
    const missing = scanClaudeAiExport(manifestPath);
    expect(
      missing.warnings.some(
        (w) =>
          w.severity === "action-required" &&
          w.message.includes("memories-000.zip") &&
          w.message.includes("projects-000.zip"),
      ),
    ).toBe(true);

    // Present memories zip -> loads it and warns only about missing projects zip
    fs.writeFileSync(
      path.join(dir, "memories-000.zip"),
      zipSync({
        "memories.json": strToU8(JSON.stringify({ conversations_memory: "Saved memory." })),
      }),
    );
    const partial = scanClaudeAiExport(manifestPath);
    expect(partial.claudeAiExport?.conversationsMemory).toBe("Saved memory.");
    expect(
      partial.warnings.some(
        (w) =>
          w.severity === "action-required" &&
          w.message.includes("projects-000.zip") &&
          !w.message.includes("memories-000.zip"),
      ),
    ).toBe(true);
  });

  it("parses 2026 per-UUID zip entries (memories/<uuid>.json with memory_files, projects/<uuid>.json)", () => {
    const dir = makeTempDir("c2a-uuid-export-");
    fs.writeFileSync(
      path.join(dir, "memories-000.zip"),
      zipSync({
        "memories/acc-1.json": strToU8(
          JSON.stringify({
            conversations_memory: "Global summary.",
            project_memories: { "proj-uuid-1": "Project specific memory." },
            memory_files: [
              { path: "work/style.md", content: "Use short sentences.", updated_at: "2026-12-30T10:00:00Z" },
            ],
            account_uuid: "acc-1",
          }),
        ),
      }),
    );
    fs.writeFileSync(
      path.join(dir, "projects-000.zip"),
      zipSync({
        "projects/proj-uuid-1.json": strToU8(
          JSON.stringify({
            uuid: "proj-uuid-1",
            name: "First Project",
            description: "Desc 1",
            prompt_template: "Be precise.",
            docs: [{ uuid: "d1", filename: "doc1.md", content: "Hello doc" }],
          }),
        ),
        "projects/proj-uuid-2.json": strToU8(
          JSON.stringify({
            uuid: "proj-uuid-2",
            name: "Second Project",
            description: "Desc 2",
            prompt_template: "Be brief.",
            docs: [],
          }),
        ),
      }),
    );

    const { claudeAiExport, warnings } = scanClaudeAiExport(dir);
    expect(warnings).toHaveLength(0);
    expect(claudeAiExport?.conversationsMemory).toBe("Global summary.");
    expect(claudeAiExport?.projectMemories["proj-uuid-1"]).toBe("Project specific memory.");
    expect(claudeAiExport?.memoryFiles).toHaveLength(1);
    expect(claudeAiExport?.memoryFiles?.[0].path).toBe("work/style.md");
    expect(claudeAiExport?.projects).toHaveLength(2);
    expect(claudeAiExport?.projects.map((p) => p.name).sort()).toEqual([
      "First Project",
      "Second Project",
    ]);
  });
});

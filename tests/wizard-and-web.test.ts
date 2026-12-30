import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { formatPlanReport } from "../src/reporter.js";
import {
  formatGeminiSyncGuide,
  GEMINI_BUSINESS_URL,
  syncGeminiApp,
} from "../src/gemini-app.js";
import type { MigrationPlan } from "../src/types.js";
import { runInteractiveWizard } from "../src/wizard.js";
// @ts-expect-error — plain ESM module shared directly with the browser web converter
import { convertExportInBrowser } from "../web/converter.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "c2a-ww-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("compact plan preview", () => {
  it("groups bulk actions and truncates checklist in compact mode, while verbose prints all", () => {
    const actions: MigrationPlan["actions"] = [
      {
        kind: "create",
        targetPath: "/home/u/.gemini/config/plugins/migrated-claude/plugin.json",
        targetProduct: "agy",
        category: "general",
        description: "Create manifest",
      },
      ...Array.from({ length: 50 }, (_, i) => ({
        kind: "create" as const,
        targetPath: `/home/u/.gemini/config/plugins/migrated-claude/skills/claude-project-memories/references/app/mem-${i}.md`,
        targetProduct: "agy" as const,
        category: "memory" as const,
        description: `Memory ${i}`,
      })),
    ];

    const plan: MigrationPlan = {
      actions,
      warnings: [{ severity: "info", category: "memory", message: "Sample warning" }],
      agyAppPermissionChecklist: {
        allow: Array.from({ length: 15 }, (_, i) => `Terminal commands: cmd-${i}`),
        ask: [],
        deny: [],
      },
      summary: { general: 1, memory: 50 },
    };

    const compact = formatPlanReport(plan, { isDryRun: true, verbose: false });
    expect(compact).toContain("50 action(s)");
    expect(compact).toContain("... and 5 more (re-run with --verbose to list all)");
    expect(compact).toContain("Sample warning");
    expect(compact).not.toContain("mem-49.md");

    const verbose = formatPlanReport(plan, { isDryRun: true, verbose: true });
    expect(verbose).toContain("mem-49.md");
    expect(verbose).toContain("cmd-14");
  });
});

describe("interactive wizard", () => {
  it("exits cleanly in non-TTY mode with a read-only scan", async () => {
    const home = makeTempDir("c2a-wiz-nontty-");
    const out = new PassThrough();
    let captured = "";
    out.on("data", (chunk) => {
      captured += String(chunk);
    });

    const result = await runInteractiveWizard({
      homeDir: home,
      platform: "linux",
      cwd: home,
      output: out,
      isTTY: false,
    });

    expect(result.mode).toBe("non-interactive");
    expect(captured).toContain("non-interactive mode");
    expect(captured).toContain("migrate --dry-run");
  });

  it("walks through prompts and respects dry-run decline without writing files", async () => {
    const home = makeTempDir("c2a-wiz-tty-");
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "# Hello\nRules.\n");

    const input = new PassThrough();
    const output = new PassThrough();
    let captured = "";
    output.on("data", (chunk) => {
      captured += String(chunk);
    });

    // Queue answers: target=3, workspace="", export="", installSkill="n", apply="n"
    input.write("3\n\n\nn\nn\n");
    input.end();

    const result = await runInteractiveWizard({
      homeDir: home,
      platform: "linux",
      cwd: home,
      input,
      output,
      isTTY: true,
    });

    expect(result.mode).toBe("dry-run");
    expect(captured).not.toContain("Migrate detected workspace");
    expect(captured).not.toContain("To apply this migration:");
    expect(captured).toContain("Dry run only — no files were written.");
    expect(fs.existsSync(path.join(home, ".gemini"))).toBe(false);
  });

  it("offers to open Claude.ai manifest download links and imports downloaded zips", async () => {
    const home = makeTempDir("c2a-wiz-manifest-");
    const exportDir = path.join(home, "export");
    fs.mkdirSync(exportDir, { recursive: true });
    const manifestPath = path.join(exportDir, "manifest-demo.json");
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        data_files: [
          {
            category: "memories",
            filename: "memories-000.zip",
            export_url: "https://claude.ai/export/demo/download/mem",
          },
          {
            category: "projects",
            filename: "projects-000.zip",
            export_url: "https://claude.ai/export/demo/download/proj",
          },
          {
            category: "memories",
            filename: "unsafe.zip",
            export_url: "https://evil.example.com/bad",
          },
        ],
      }),
    );

    const openedUrls: string[] = [];
    const mockOpenUrl = (url: string) => {
      openedUrls.push(url);
      if (url.endsWith("/mem")) {
        fs.writeFileSync(
          path.join(exportDir, "memories-000.zip"),
          zipSync({
            "memories/a.json": strToU8(
              JSON.stringify({ conversations_memory: "Imported memory note." }),
            ),
          }),
        );
      } else if (url.endsWith("/proj")) {
        fs.writeFileSync(
          path.join(exportDir, "projects-000.zip"),
          zipSync({
            "projects/p1.json": strToU8(
              JSON.stringify({
                uuid: "p1",
                name: "Demo Project",
                description: "Demo desc",
                prompt_template: "Be brief.",
                docs: [],
              }),
            ),
          }),
        );
      }
    };

    const input = new PassThrough();
    const output = new PassThrough();
    let captured = "";
    output.on("data", (chunk) => {
      captured += String(chunk);
    });

    // target=1 (agy), workspace="", export=manifestPath, open links=Y, continue=Enter, skill=n, apply=y, sync-gemini=n
    input.write(`1\n\n${manifestPath}\ny\n\nn\ny\nn\n`);
    input.end();

    const result = await runInteractiveWizard({
      homeDir: home,
      platform: "linux",
      cwd: home,
      input,
      output,
      isTTY: true,
      openUrl: mockOpenUrl,
    });

    expect(result.mode).toBe("applied");
    expect(openedUrls).toEqual([
      "https://claude.ai/export/demo/download/mem",
      "https://claude.ai/export/demo/download/proj",
    ]);
    expect(captured).toContain("Opened download links in your browser.");
    expect(
      fs.existsSync(
        path.join(
          home,
          ".gemini",
          "config",
          "plugins",
          "migrated-claude",
          "rules",
          "claude-ai-memory.md",
        ),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(
          home,
          ".gemini",
          "config",
          "plugins",
          "migrated-claude",
          "skills",
          "demo-project",
          "SKILL.md",
        ),
      ),
    ).toBe(true);
  });

  it("builds a clean prompt and opens Gemini app when installed (or web fallback)", () => {
    const home = makeTempDir("c2a-sync-gem-");
    const rulesDir = path.join(home, ".gemini", "config", "plugins", "migrated-claude", "rules");
    fs.mkdirSync(rulesDir, { recursive: true });
    fs.writeFileSync(
      path.join(rulesDir, "claude-ai-memory.md"),
      "---\ntrigger: always_on\n---\n\nPrefers UK English and short sentences.\n",
    );

    const copied: string[] = [];
    const opened: Array<{ appPath?: string; preferWeb?: boolean }> = [];

    const appRes = syncGeminiApp({
      homeDir: home,
      platform: "darwin",
      pluginName: "migrated-claude",
      detectAppFn: () => ({ installed: true, appPath: "/Applications/Gemini.app" }),
      copyFn: (text) => {
        copied.push(text);
        return true;
      },
      openFn: (opts) => {
        opened.push(opts);
        return { mode: opts.appPath && !opts.preferWeb ? "app" : "web", target: opts.appPath ?? "web" };
      },
    });

    expect(appRes.found).toBe(true);
    expect(appRes.copiedToClipboard).toBe(true);
    expect(appRes.prompt).toContain("Prefers UK English and short sentences.");
    expect(appRes.prompt).not.toContain("trigger: always_on");
    expect(appRes.opened).toEqual({ mode: "app", target: "/Applications/Gemini.app" });
    expect(fs.existsSync(appRes.savedFilePath!)).toBe(true);

    const webRes = syncGeminiApp({
      homeDir: home,
      platform: "darwin",
      pluginName: "migrated-claude",
      preferWeb: true,
      detectAppFn: () => ({ installed: true, appPath: "/Applications/Gemini.app" }),
      copyFn: () => true,
      openFn: (opts) => ({
        mode: opts.appPath && !opts.preferWeb ? "app" : "web",
        target: "https://gemini.google.com/saved-info",
      }),
    });
    expect(webRes.opened?.mode).toBe("web");

    const businessRes = syncGeminiApp({
      homeDir: home,
      platform: "darwin",
      pluginName: "migrated-claude",
      mode: "business",
      detectAppFn: () => ({ installed: true, appPath: "/Applications/Gemini.app" }),
      copyFn: () => true,
      openFn: (opts) => ({
        mode: opts.mode === "business" ? "business" : "web",
        target: GEMINI_BUSINESS_URL,
      }),
    });
    expect(businessRes.opened).toEqual({
      mode: "business",
      target: "https://enterprise.gemini.google.com",
    });
    expect(businessRes.markdownFilePath).toBeDefined();
    const mdContent = fs.readFileSync(businessRes.markdownFilePath!, "utf8");
    expect(mdContent).toContain("# Migrated Claude Memory");
    expect(mdContent).toContain("Prefers UK English and short sentences.");
    expect(mdContent).not.toContain("trigger: always_on");

    const guide = formatGeminiSyncGuide(businessRes);
    expect(guide).toContain("https://enterprise.gemini.google.com");
    expect(guide).toContain("https://myactivity.google.com/activitycontrols");
    expect(guide).toContain("https://gemini.admin.google.com/configurations");
    expect(guide).toContain("claude-memory-export.md");
  });
});

describe("browser-local web converter", () => {
  it("converts Claude.ai export zip + Claude Desktop config, wraps SSE, and redacts secrets", () => {
    const fakeSecret = "sk-ant-webtestsecret1234567890";
    const exportZip = zipSync({
      "memories.json": strToU8(JSON.stringify({ conversations_memory: "Prefers concise summaries." })),
      "projects.json": strToU8(
        JSON.stringify([
          {
            uuid: "p1",
            name: "Docs Bot",
            description: "Documentation helper",
            prompt_template: "Write clear docs.",
            docs: [{ uuid: "d1", file_name: "style.md", content: "# Style\nShort sentences." }],
          },
        ]),
      ),
      "conversations.json": strToU8(
        JSON.stringify([
          {
            uuid: "c1",
            name: "Launch Plan",
            created_at: "2026-12-01T10:00:00Z",
            chat_messages: [{ sender: "human", text: "Let's ship!" }],
          },
        ]),
      ),
      "../escape.txt": strToU8("nope"),
    });

    const desktopJson = JSON.stringify({
      mcpServers: {
        api: {
          command: "node",
          args: ["mcp.js"],
          env: { OPENAI_API_KEY: fakeSecret },
        },
        legacy: {
          type: "sse",
          url: "https://example.com/sse",
        },
        "Bright Data (Scraping API)": {
          command: "npx",
          args: ["-y", "@brightdata/mcp"],
        },
      },
    });

    const res = convertExportInBrowser(
      {
        claudeExportZipBytes: exportZip,
        claudeDesktopJsonText: desktopJson,
        target: "both",
        wrapSse: true,
        useEnvVars: true,
        pluginName: "my-claude",
      },
      { unzipSync, zipSync },
    );

    // Preview must never leak raw secrets
    const previewJson = JSON.stringify(res.preview);
    expect(previewJson).not.toContain(fakeSecret);
    expect(res.preview.hasMemory).toBe(true);
    expect(res.preview.projectCount).toBe(1);
    expect(res.preview.docCount).toBe(1);
    expect(res.preview.conversationCount).toBe(1);
    expect(res.preview.envVars).toContain("OPENAI_API_KEY");
    expect(res.warnings.some((w: string) => w.includes("unsafe zip entry"))).toBe(true);

    // Output ZIP contents
    const outFiles = unzipSync(res.zipBytes);
    const pluginManifest = JSON.parse(strFromU8(outFiles["my-claude/plugin.json"]));
    expect(pluginManifest.name).toBe("my-claude");
    expect(pluginManifest.version).toBe("0.1.0");
    expect(outFiles["my-claude/rules/claude-ai-memory.md"]).toBeDefined();
    expect(outFiles["my-claude/skills/docs-bot/SKILL.md"]).toBeDefined();
    expect(outFiles["my-claude/skills/docs-bot/references/style.md"]).toBeDefined();
    expect(outFiles["claude-archive/INDEX.md"]).toBeDefined();
    expect(outFiles["INSTALL.md"]).toBeDefined();
    expect(outFiles["claude-memory-export.md"]).toBeDefined();
    const exportedMd = strFromU8(outFiles["claude-memory-export.md"]);
    expect(exportedMd).toContain("# Migrated Claude Memory");
    expect(exportedMd).toContain("Prefers concise summaries.");
    expect(exportedMd).not.toContain("trigger: always_on");
    const installMd = strFromU8(outFiles["INSTALL.md"]);
    expect(installMd).toContain("https://enterprise.gemini.google.com");
    expect(installMd).toContain("https://myactivity.google.com/activitycontrols");
    expect(outFiles["gemini/claude-ai-memory.md"]).toBeDefined();
    expect(outFiles["gemini/settings-mcp-snippet.json"]).toBeDefined();

    const mcpConfig = JSON.parse(strFromU8(outFiles["my-claude/mcp_config.json"]));
    expect(mcpConfig.mcpServers.legacy.command).toBe("npx");
    expect(mcpConfig.mcpServers.api.env.OPENAI_API_KEY).toBe("${OPENAI_API_KEY}");
    expect(mcpConfig.mcpServers["Bright-Data"]).toBeDefined();
    expect(mcpConfig.mcpServers["Bright Data (Scraping API)"]).toBeUndefined();
    expect(JSON.stringify(mcpConfig)).not.toContain(fakeSecret);
  });
});

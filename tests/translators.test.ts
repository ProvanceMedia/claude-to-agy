import path from "node:path";
import { describe, expect, it } from "vitest";
import { translateAgents } from "../src/translators/agents.js";
import { translateMcpServers } from "../src/translators/mcp.js";
import { translatePermissions } from "../src/translators/permissions.js";
import { translateRulesAndInstructions } from "../src/translators/rules.js";
import { translateMemoriesAndExport } from "../src/translators/memory.js";
import { toGeminiCommandToml, translateSkillsAndCommands } from "../src/translators/skills.js";
import { sanitizeScanForJson } from "../src/reporter.js";
import { containsEmbeddedSecret, redactMcpServer, redactObject } from "../src/utils/redact.js";

describe("translators", () => {
  it("warns on >24KB instruction files and splits them when splitLargeRules is true", () => {
    const bigBody = Array.from({ length: 12 }, (_, i) =>
      `## Section ${i + 1}\n\n${"x".repeat(2500)}\n`,
    ).join("\n");

    const warnRun = translateRulesAndInstructions({
      instructions: [
        {
          scope: "global",
          sourcePath: "/home/u/.claude/CLAUDE.md",
          content: bigBody,
          byteSize: Buffer.byteLength(bigBody, "utf8"),
          isLocal: false,
        },
      ],
      rules: [],
      targetAgy: true,
      targetGemini: false,
      agyGlobalRulesDir: "/out/rules",
      geminiGlobalDir: "/g",
      geminiGlobalMdPath: "/g/GEMINI.md",
      splitLargeRules: false,
    });
    expect(warnRun.warnings.some((w) => w.severity === "action-required")).toBe(true);
    expect(warnRun.actions).toHaveLength(1);

    const splitRun = translateRulesAndInstructions({
      instructions: [
        {
          scope: "global",
          sourcePath: "/home/u/.claude/CLAUDE.md",
          content: bigBody,
          byteSize: Buffer.byteLength(bigBody, "utf8"),
          isLocal: false,
        },
      ],
      rules: [],
      targetAgy: true,
      targetGemini: false,
      agyGlobalRulesDir: "/out/rules",
      geminiGlobalDir: "/g",
      geminiGlobalMdPath: "/g/GEMINI.md",
      splitLargeRules: true,
    });
    expect(splitRun.actions.length).toBeGreaterThan(1);
    for (const action of splitRun.actions) {
      expect(Buffer.byteLength(action.content ?? "", "utf8")).toBeLessThanOrEqual(24_000);
    }
  });

  it("flattens nested .claude/rules/ and converts paths: to trigger: glob", () => {
    const out = translateRulesAndInstructions({
      instructions: [],
      rules: [
        {
          scope: "workspace",
          sourcePath: "/ws/.claude/rules/frontend/react.md",
          relativePath: "frontend/react.md",
          name: "react",
          pathsGlobs: ["*.tsx", "*.jsx"],
          description: "React conventions",
          body: "Prefer function components.",
        },
      ],
      targetAgy: true,
      targetGemini: false,
      agyGlobalRulesDir: "/out/rules",
      geminiGlobalDir: "/g",
      geminiGlobalMdPath: "/g/GEMINI.md",
      workspaceDir: "/ws",
    });

    expect(out.actions[0].targetPath).toBe(
      path.join(path.resolve("/ws"), ".agents", "rules", "frontend-react.md"),
    );
    expect(out.actions[0].content).toContain("trigger: glob");
    expect(out.actions[0].content).toContain('globs: "*.tsx, *.jsx"');
  });

  it("converts slash commands to AGY SKILL.md and escaped Gemini CLI TOML", () => {
    const cmd = {
      scope: "global" as const,
      sourcePath: "/u/.claude/commands/git/commit.md",
      relativeName: "git/commit",
      description: 'Commit "carefully"',
      body: 'Run git commit for $ARGUMENTS\nExample: """quoted""" and C:\\path',
    };

    const toml = toGeminiCommandToml(cmd);
    expect(toml).toContain("{{args}}");
    expect(toml).toContain('\\"\\"\\"quoted\\"\\"\\"');
    expect(toml).toContain("C:\\\\path");

    const out = translateSkillsAndCommands({
      skills: [],
      commands: [cmd],
      targetAgy: true,
      targetGemini: true,
      agyGlobalSkillsDir: "/agy/skills",
      geminiGlobalSkillsDir: "/g/skills",
      geminiGlobalCommandsDir: "/g/commands",
    });

    const agySkill = out.actions.find((a) => a.targetProduct === "agy");
    const geminiToml = out.actions.find((a) => a.targetProduct === "gemini-cli");
    expect(agySkill?.targetPath).toBe(path.join("/agy/skills", "git-commit", "SKILL.md"));
    expect(agySkill?.content).toContain("<user-provided arguments>");
    expect(geminiToml?.targetPath).toBe(path.join("/g/commands", "git", "commit.toml"));
  });

  it("maps agent tools, omits unknown tools, and prefixes colliding built-in agent names", () => {
    const out = translateAgents({
      agents: [
        {
          scope: "global",
          sourcePath: "/u/.claude/agents/research.md",
          name: "research",
          frontmatter: {
            description: "Custom researcher",
            tools: "Read, Grep, Bash, BogusTool",
            model: "opus",
            color: "blue",
          },
          body: "Investigate thoroughly.",
        },
      ],
      agyGlobalAgentsDir: "/agy/agents",
    });

    expect(out.actions[0].targetPath).toBe(path.join("/agy/agents", "claude-research.md"));
    const content = out.actions[0].content ?? "";
    expect(content).toContain("name: claude-research");
    expect(content).toContain("subagent: true");
    expect(content).toContain("read_file");
    expect(content).toContain("run_command");
    expect(content).toContain("model: pro");
    expect(content).not.toContain("BogusTool");
    expect(content).not.toContain("color:");
    expect(out.warnings.some((w) => w.message.includes("collides"))).toBe(true);
    expect(out.warnings.some((w) => w.message.includes("BogusTool"))).toBe(true);
  });

  it("handles MCP SSE warnings, --wrap-sse, and redacts secrets", () => {
    const secretVal = "sk-ant-supersecretkey1234567890";
    const servers = [
      {
        source: "claude-code-global" as const,
        scope: "global" as const,
        sourcePath: "/u/.claude.json",
        name: "openai",
        transport: "stdio" as const,
        command: "node",
        args: ["server.js"],
        env: { OPENAI_API_KEY: secretVal, PUBLIC_MODE: "dev" },
        raw: { command: "node", env: { OPENAI_API_KEY: secretVal } },
      },
      {
        source: "claude-desktop" as const,
        scope: "global" as const,
        sourcePath: "/u/claude_desktop_config.json",
        name: "legacy-sse",
        transport: "sse" as const,
        url: "https://example.com/sse",
        raw: { type: "sse", url: "https://example.com/sse" },
      },
    ];

    const redacted = JSON.stringify(redactMcpServer(servers[0]));
    expect(redacted).not.toContain(secretVal);
    expect(redacted).toContain("***REDACTED***");
    expect(redactObject({ apiKey: secretVal }).apiKey).toBe("***REDACTED***");

    const noWrap = translateMcpServers({
      mcpServers: servers,
      targetAgy: true,
      targetGemini: false,
      agyMcpConfigPath: "/agy/mcp_config.json",
      geminiSettingsPath: "/g/settings.json",
      wrapSse: false,
    });
    expect(noWrap.warnings.some((w) => w.severity === "action-required")).toBe(true);
    const noWrapMap = (noWrap.actions[0].jsonPayload?.mcpServers ?? {}) as Record<string, unknown>;
    expect(noWrapMap["legacy-sse"]).toBeUndefined();

    const wrapped = translateMcpServers({
      mcpServers: servers,
      targetAgy: true,
      targetGemini: false,
      agyMcpConfigPath: "/agy/mcp_config.json",
      geminiSettingsPath: "/g/settings.json",
      wrapSse: true,
      useEnvVars: true,
    });
    const wrappedMap = (wrapped.actions[0].jsonPayload?.mcpServers ?? {}) as Record<string, Record<string, unknown>>;
    expect(wrappedMap["legacy-sse"].command).toBe("npx");
    expect(wrappedMap["legacy-sse"].args).toEqual(["-y", "mcp-remote", "https://example.com/sse"]);
    expect((wrappedMap["openai"].env as Record<string, string>).OPENAI_API_KEY).toBe("${OPENAI_API_KEY}");
  });

  it("translates permission rules for AGY CLI, AGY App checklist, and Gemini CLI", () => {
    const out = translatePermissions({
      permissions: [
        { scope: "global", sourcePath: "s", bucket: "allow", raw: "Bash(git status *)" },
        { scope: "global", sourcePath: "s", bucket: "allow", raw: "WebFetch(domain:docs.example.com)" },
        { scope: "global", sourcePath: "s", bucket: "allow", raw: "mcp__github__list_issues" },
        { scope: "global", sourcePath: "s", bucket: "deny", raw: "Read(.env)" },
        { scope: "global", sourcePath: "s", bucket: "ask", raw: "Bash(rm -rf *)" },
      ],
      targetAgy: true,
      targetGemini: true,
      agyCliSettingsPath: "/agy-cli/settings.json",
      geminiSettingsPath: "/g/settings.json",
    });

    const agyAction = out.actions.find((a) => a.targetProduct === "agy")!;
    const perms = agyAction.jsonPayload!.permissions as { allow: string[]; ask: string[]; deny: string[] };
    expect(perms.allow).toContain("command(git status)");
    expect(perms.allow).toContain("read_url(docs.example.com)");
    expect(perms.allow).toContain("mcp(github/list_issues)");
    expect(perms.deny).toContain("read_file(.env)");
    expect(perms.ask).toContain("command(rm -rf)");

    expect(out.agyAppPermissionChecklist.allow).toContain("Terminal commands: git status");
    expect(out.agyAppPermissionChecklist.allow).toContain("MCP tools: github/list_issues");

    const geminiAction = out.actions.find((a) => a.targetProduct === "gemini-cli")!;
    const tools = geminiAction.jsonPayload!.tools as { allowed: string[]; exclude: string[] };
    expect(tools.allowed).toContain("run_shell_command(git status)");
    expect(tools.exclude).toContain("read_file(.env)");
  });

  it("filters secret-bearing and ephemeral permissions, maps ClaudeInChromeDomain, and normalizes // paths", () => {
    const fakePat = "github_pat_FAKEEXAMPLE1234567890";
    const fakePass = "superSecretPw99";

    expect(containsEmbeddedSecret(`Bash(export GH_TOKEN='${fakePat}')`)).toBe(true);
    expect(containsEmbeddedSecret(`Bash(export SSHPASS='${fakePass}')`)).toBe(true);
    expect(containsEmbeddedSecret("Bash(curl -H 'Bearer abcdef123456')")).toBe(true);
    expect(containsEmbeddedSecret("Bash(export NODE_ENV=test)")).toBe(false);
    expect(containsEmbeddedSecret("Bash(export GH_TOKEN=$GH_TOKEN)")).toBe(false);

    const secretRule = `Bash(export GH_TOKEN='${fakePat}')`;
    const passRule = `Bash(export SSHPASS='${fakePass}')`;
    const out = translatePermissions({
      permissions: [
        { scope: "global", sourcePath: "s", bucket: "allow", raw: secretRule },
        { scope: "global", sourcePath: "s", bucket: "allow", raw: passRule },
        { scope: "global", sourcePath: "s", bucket: "allow", raw: "ClaudeInChromeDomain(docs.google.com)" },
        { scope: "global", sourcePath: "s", bucket: "allow", raw: "Read(//tmp/**)" },
        { scope: "global", sourcePath: "s", bucket: "allow", raw: "Bash(gh pr create --body '\nhello')" },
        { scope: "global", sourcePath: "s", bucket: "allow", raw: "Bash(jq . /Users/u/.claude/projects/-Users-u/abc/tool-results/out.json)" },
      ],
      targetAgy: true,
      targetGemini: true,
      agyCliSettingsPath: "/agy-cli/settings.json",
      geminiSettingsPath: "/g/settings.json",
    });

    const agyAction = out.actions.find((a) => a.targetProduct === "agy")!;
    const perms = agyAction.jsonPayload!.permissions as { allow: string[]; ask: string[]; deny: string[] };
    expect(perms.allow).toEqual(["execute_url(docs.google.com)", "read_file(/tmp/**)"]);
    expect(out.agyAppPermissionChecklist.allow).toEqual([
      "Execute URLs: docs.google.com",
      "File reads: /tmp/**",
    ]);

    const geminiAction = out.actions.find((a) => a.targetProduct === "gemini-cli")!;
    const tools = geminiAction.jsonPayload!.tools as { allowed: string[] };
    expect(tools.allowed).toEqual(["read_file(/tmp/**)"]);

    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain(fakePat);
    expect(serialized).not.toContain(fakePass);
    expect(out.warnings.some((w) => w.severity === "warn" && w.message.includes("Skipped 2 permission rule(s) containing embedded secrets"))).toBe(true);
    expect(out.warnings.some((w) => w.severity === "info" && w.message.includes("Skipped 2 ephemeral session permission rule(s)"))).toBe(true);

    const sanitizedScan = sanitizeScanForJson({
      instructions: [],
      rules: [],
      skills: [],
      commands: [],
      agents: [],
      mcpServers: [],
      permissions: [
        { scope: "global", sourcePath: "s", bucket: "allow", raw: secretRule },
        { scope: "global", sourcePath: "s", bucket: "allow", raw: "Bash(git status)" },
      ],
      hooks: [],
      autoMemories: [],
      claudePlugins: [],
      warnings: [],
      skippedTempMemoryCount: 0,
    });
    expect(sanitizedScan.permissions[0].raw).toBe("***REDACTED_PERMISSION_WITH_SECRET***");
    expect(sanitizedScan.permissions[1].raw).toBe("Bash(git status)");
  });

  it("sanitizes AGY MCP server names with spaces/parens and warns on >24KB skill bodies", () => {
    const mcpOut = translateMcpServers({
      mcpServers: [
        {
          source: "claude-desktop",
          scope: "global",
          sourcePath: "/u/claude_desktop_config.json",
          name: "Bright Data (Scraping API)",
          transport: "stdio",
          command: "npx",
          args: ["-y", "@brightdata/mcp"],
          raw: { command: "npx" },
        },
      ],
      targetAgy: true,
      targetGemini: false,
      agyMcpConfigPath: "/agy/mcp_config.json",
      geminiSettingsPath: "/g/settings.json",
    });

    const serversMap = mcpOut.actions[0].jsonPayload!.mcpServers as Record<string, unknown>;
    expect(serversMap["Bright-Data"]).toBeDefined();
    expect(serversMap["Bright Data (Scraping API)"]).toBeUndefined();
    expect(
      mcpOut.warnings.some(
        (w) =>
          w.severity === "info" &&
          w.message.includes("Renamed MCP server 'Bright Data (Scraping API)' to 'Bright-Data'"),
      ),
    ).toBe(true);

    const skillOut = translateSkillsAndCommands({
      skills: [
        {
          scope: "global",
          sourcePath: "/u/.claude/skills/big-skill/SKILL.md",
          skillDir: "/u/.claude/skills/big-skill",
          name: "big-skill",
          frontmatter: { name: "big-skill", description: "Very large skill" },
          body: "a".repeat(25_000),
          extraFiles: [],
        },
      ],
      commands: [],
      targetAgy: true,
      targetGemini: false,
      agyGlobalSkillsDir: "/agy/skills",
      geminiGlobalSkillsDir: "/g/skills",
      geminiGlobalCommandsDir: "/g/commands",
    });

    expect(
      skillOut.warnings.some(
        (w) =>
          w.severity === "warn" &&
          w.message.includes("big-skill") &&
          w.message.includes("24000"),
      ),
    ).toBe(true);
  });

  it("keeps claude-project-memories SKILL.md under 24KB by writing full index to references/INDEX.md", () => {
    const entries = Array.from({ length: 200 }, (_, i) => ({
      filename: `project_entry_${i}_with_a_long_descriptive_filename.md`,
      sourcePath: `/mem/entry_${i}.md`,
      name: `Detailed project memory entry number ${i} about architecture conventions`,
      type: "project" as const,
      body: `Details for entry ${i}.`,
    }));

    const out = translateMemoriesAndExport({
      autoMemories: [
        {
          encodedDir: "-Users-alice-dev-big-app",
          memoryDir: "/mem",
          resolvedProjectPath: "/nonexistent/big-app",
          isTempPath: false,
          entries,
        },
      ],
      targetAgy: true,
      targetGemini: false,
      agyGlobalRulesDir: "/agy/rules",
      agyGlobalSkillsDir: "/agy/skills",
      agyArchiveDir: "/agy/archive",
      geminiGlobalDir: "/g",
      geminiGlobalMdPath: "/g/GEMINI.md",
      geminiGlobalSkillsDir: "/g/skills",
    });

    const skillMd = out.actions.find((a) =>
      a.targetPath.endsWith(path.join("project-memories", "SKILL.md")),
    );
    const indexMd = out.actions.find((a) =>
      a.targetPath.endsWith(path.join("project-memories", "references", "INDEX.md")),
    );
    expect(skillMd).toBeDefined();
    expect(indexMd).toBeDefined();
    expect(Buffer.byteLength(skillMd!.content!, "utf8")).toBeLessThan(24_000);
    expect(skillMd!.content).toContain("references/INDEX.md");
    expect(indexMd!.content).toContain("entry-199");
  });

  it("translates Claude.ai memoryFiles into ai-memories skill and skips starter projects", () => {
    const out = translateMemoriesAndExport({
      autoMemories: [],
      claudeAiExport: {
        sourcePath: "/dl/export",
        projectMemories: {},
        memoryFiles: [
          { path: "work/style.md", content: "Prefer short sentences.", updatedAt: "2026-12-30T10:00:00Z" },
          { path: "personal/tools.md", content: "Uses MacBook Pro." },
        ],
        projects: [
          {
            uuid: "starter",
            name: "How to use Claude",
            description: "Built-in starter",
            promptTemplate: "Welcome",
            isStarterProject: true,
            docs: [],
          },
          {
            uuid: "real",
            name: "BBQ Pitmaster",
            description: "Smoking recipes",
            promptTemplate: "Low and slow.",
            isStarterProject: false,
            docs: [],
          },
        ],
        conversations: [],
      },
      targetAgy: true,
      targetGemini: true,
      agyGlobalRulesDir: "/agy/rules",
      agyGlobalSkillsDir: "/agy/skills",
      agyArchiveDir: "/agy/archive",
      geminiGlobalDir: "/g",
      geminiGlobalMdPath: "/g/GEMINI.md",
      geminiGlobalSkillsDir: "/g/skills",
    });

    const agySkill = out.actions.find(
      (a) =>
        a.targetProduct === "agy" &&
        a.targetPath.endsWith(path.join("ai-memories", "SKILL.md")),
    );
    const agyIndex = out.actions.find(
      (a) =>
        a.targetProduct === "agy" &&
        a.targetPath.endsWith(path.join("ai-memories", "references", "INDEX.md")),
    );
    const agyRef = out.actions.find(
      (a) =>
        a.targetProduct === "agy" &&
        a.targetPath.endsWith(path.join("ai-memories", "references", "work-style.md")),
    );
    const gemSkill = out.actions.find(
      (a) =>
        a.targetProduct === "gemini-cli" &&
        a.targetPath.endsWith(path.join("ai-memories", "SKILL.md")),
    );
    const bbqSkill = out.actions.find(
      (a) =>
        a.targetProduct === "agy" &&
        a.targetPath.endsWith(path.join("bbq-pitmaster", "SKILL.md")),
    );
    const starterSkill = out.actions.find((a) =>
      a.targetPath.includes("how-to-use-claude"),
    );

    expect(agySkill).toBeDefined();
    expect(Buffer.byteLength(agySkill!.content!, "utf8")).toBeLessThan(24_000);
    expect(agyIndex?.content).toContain("work/style.md");
    expect(agyRef?.content).toContain("Prefer short sentences.");
    expect(gemSkill).toBeDefined();
    expect(bbqSkill).toBeDefined();
    expect(starterSkill).toBeUndefined();
    expect(
      out.warnings.some((w) => w.message.includes("starter tutorial project")),
    ).toBe(true);
  });
});

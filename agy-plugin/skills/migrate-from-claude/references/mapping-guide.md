# Claude -> Antigravity & Gemini CLI Mapping Reference

## Directory & File Mappings

| Source (Claude) | Antigravity (AGY) | Gemini CLI |
| --- | --- | --- |
| `~/.claude/CLAUDE.md` | `~/.gemini/config/plugins/<name>/rules/claude-global.md` (`trigger: always_on`) | `~/.gemini/claude-global-instructions.md` (`@`-imported in `~/.gemini/GEMINI.md`) |
| `<ws>/CLAUDE.md` | `<ws>/AGENTS.md` (or `.agents/rules/claude-workspace.md` if `AGENTS.md` exists) | `<ws>/claude-workspace-instructions.md` (`@`-imported in `<ws>/GEMINI.md`) |
| `.claude/rules/**/*.md` | `.agents/rules/<flattened>.md` (`paths:` → `trigger: glob` + `globs:`) | `.gemini/rules/<flattened>.md` (`@`-imported in `GEMINI.md`) |
| `~/.claude/skills/*/SKILL.md` | `skills/<name>/SKILL.md` (+ sibling assets) | `~/.gemini/skills/<name>/SKILL.md` |
| `~/.claude/commands/**/*.md` | `skills/<flattened>/SKILL.md` (`$ARGUMENTS` rewritten) | `~/.gemini/commands/<nested>.toml` (`{{args}}`) |
| `~/.claude/agents/*.md` | `agents/<name>.md` (`subagent: true`, `mainAgent: false`) | — |
| `~/.claude.json`, Claude Desktop, `.mcp.json` | `mcp_config.json` (`0600`) | `settings.json` (`mcpServers`, `0600`) |
| `settings.json` `permissions` | `~/.gemini/antigravity-cli/settings.json` + App UI checklist | `settings.json` (`tools.allowed` / `tools.exclude`) |
| `settings.json` `hooks` | `<plugin>/hooks.json` (at plugin root!) + `hooks/claude-hook-shim.mjs` | `settings.json` (`hooks`: `BeforeTool`, `AfterTool`, `SessionStart`) |
| `~/.claude/projects/*/memory/` | `user`/`feedback` → global rules; `project`/`reference` → `<ws>/.agents/rules/` or `claude-project-memories` skill | `@claude-migrated-memory.md` |
| Claude.ai export `memories.json` | `rules/claude-ai-memory.md` | `@claude-ai-memory.md` |
| Claude.ai export `projects.json` | `skills/claude-project-<slug>/SKILL.md` + `references/` | `~/.gemini/skills/claude-project-<slug>/` |
| Claude.ai export `conversations.json` | `~/.gemini/config/claude-archive/INDEX.md` + `conversations/*.md` | Shared archive folder |

## Tool Name Mappings

| Claude Code | Antigravity | Gemini CLI |
| --- | --- | --- |
| `Read`, `Glob`, `Grep`, `LS` | `read_file` | `read_file` |
| `Edit`, `MultiEdit`, `NotebookEdit` | `edit_file` | `replace` |
| `Write` | `write_file` | `write_file` |
| `Bash` | `run_command`, `manage_task` | `run_shell_command` |
| `WebSearch`, `WebFetch` | `search_web` | — |
| `Task`, `Agent` | `invoke_subagent` | — |

## Critical Antigravity Constraints

- **Per-rule size limit**: 24,000 bytes (truncated on line boundaries when larger).
- **Flat scan depth**: `.agents/rules/` and `.agents/skills/` scan one level deep unless registered via `rules.json` / `skills.json`.
- **Plugin root `hooks.json`**: Native AGY plugins MUST place `hooks.json` at the plugin root (not `hooks/hooks.json`).
- **Strict protojson hook output**: Unrecognized keys cause hook deserialization to fail open.
- **No legacy SSE MCP**: Antigravity supports `stdio` and Streamable HTTP (`/mcp`). Bridge `/sse` endpoints with `npx -y mcp-remote <url>`.
- **Built-in agent names**: `self`, `research`, `browser`, `image-generator` (colliding imports are prefixed with `claude-`).
- **Unknown subagent tool names**: Omitted automatically during migration to avoid subagent hangs.

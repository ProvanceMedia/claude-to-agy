---
name: migrate-from-claude
description: >-
  Use this skill when the user wants to migrate their setup from Claude Code,
  Claude Desktop, or a Claude.ai data export into Google Antigravity (AGY) and/or
  Gemini CLI—including CLAUDE.md instructions, rules, skills, slash commands,
  subagents, auto-memory, hooks, MCP servers, permissions, and archived chats.
---

# Migrate from Claude to Antigravity / Gemini CLI

Combine the deterministic `claude-to-agy` CLI (safe scanning, secret redaction,
file translation, backups, and rollback) with careful AI-assisted upgrades for
parts that benefit from human-level rewriting.

## Safety Rules

- **Never print raw secret values** (API keys, bearer tokens, passwords, or
  `Authorization` headers) from `~/.claude.json`, `.mcp.json`, or
  `claude_desktop_config.json`.
- **Never delete or modify** the user's original `~/.claude/`,
  `claude_desktop_config.json`, or Claude.ai export files.
- Always run a dry-run (`scan` / `plan`) and get explicit confirmation before
  running `migrate --apply`.

## Step-by-Step Workflow

### 1. Discover What Exists (Read-Only)

Run the deterministic scanner first (prefer the installed binary, fall back to
`npx github:ProvanceMedia/claude-to-agy`):

```bash
claude-to-agy scan --json
# Include a project workspace or Claude.ai export if relevant:
# claude-to-agy scan --workspace /path/to/repo --export /path/to/claude-export.zip --json
```

Summarize counts by category for the user:
- Global & workspace `CLAUDE.md` instructions (flag any >24 KB)
- Scoped `.claude/rules/*.md`
- Skills and slash commands
- Custom subagents
- MCP servers (highlight any legacy SSE servers)
- Permission rules and lifecycle hooks
- Auto-memory projects (and how many temp-path folders were skipped)
- Installed Claude Code plugins (`~/.claude/plugins/`)
- Claude.ai export contents (global memory, projects, docs, conversations)

### 2. Confirm Scope & Target

Ask the user:
1. **Target**: `agy` (Antigravity), `gemini-cli`, or `both`.
2. **AGY layout**: `plugin` (recommended — isolated in `~/.gemini/config/plugins/<name>/` and easy to toggle/revert) or `native` (directly in `~/.gemini/config/`).
3. **Options**:
   - Include a project workspace (`--workspace <dir>`)?
   - Import a Claude.ai export (`--export <zip-or-dir>`)?
   - Wrap legacy SSE MCP servers via `mcp-remote` (`--wrap-sse`)?
   - Parameterize MCP secrets as `${VAR_NAME}` (`--use-env-vars`)?
   - Auto-split >24 KB instruction files (`--split-large-rules`)?

### 3. Preview & Apply Deterministically

Run the dry-run plan and surface any `action-required` or `warn` items:

```bash
claude-to-agy migrate --dry-run [chosen flags]
```

Once the user approves, execute:

```bash
claude-to-agy migrate --apply [chosen flags]
```

Record the printed `runId` and rollback command (`claude-to-agy rollback <runId>`).
If Claude Code plugins were detected under `~/.claude/plugins/`, also recommend
running `agy plugin import claude`.

### 4. Offer AI-Assisted Post-Migration Upgrades

After the deterministic import finishes, offer to handle these semantic tasks
with the user's approval:

1. **Split oversized `CLAUDE.md` (>24 KB)** cleanly by topic into focused
   `.agents/rules/*.md` files (`trigger: glob` or `model_decision`) or
   on-demand skills instead of leaving raw byte splits.
2. **Modernize Claude-specific phrasing** inside migrated rules and skills
   (e.g., `/loop` → `/schedule` or `/automation`, `--worktree` / `/batch` →
   `/swarm` or `/run-workflow`, `CLAUDE.md` → `AGENTS.md`, `Bash` →
   `run_command`, `Task` → `invoke_subagent`).
3. **Convert shimmed hooks to native AGY hooks** by rewriting snake_case Claude
   hook scripts to read AGY camelCase JSON and emit strict protojson directly
   (removing the `claude-hook-shim.mjs` wrapper when no longer needed).
4. **Distill noisy auto-memories or Claude.ai memories** into crisp,
   deduplicated rules and remove stale one-off notes.

Consult [mapping-guide.md](./references/mapping-guide.md) for exact schemas and
[workflow-cheatsheet.md](./references/workflow-cheatsheet.md) for workflow
equivalents.

### 5. Verify & Wrap Up

1. Validate any edited JSON files (`plugin.json`, `mcp_config.json`,
   `hooks.json`, `settings.json`).
2. Remind the user to run `agy plugin list` and `/skills reload` (and check the
   Antigravity App **Settings > Permissions** checklist if UI permission rules
   were emitted, since App UI rules are stored separately from CLI
   `settings.json`).
3. Provide the exact rollback command in case they want to undo the run.

### 6. Optional: Sync Memory into Gemini Business or Consumer Gemini

Cloud Gemini apps do not read local `~/.gemini/` files. If the user wants their Claude memory in Gemini:

1. **Google Workspace / Gemini Business (recommended for Work accounts)**:
   - Run `npx github:ProvanceMedia/claude-to-agy sync-gemini --business` to save `gemini-app-memory.txt` and frontmatter-free `claude-memory-export.md`, copy the prompt to the clipboard, and open `https://enterprise.gemini.google.com`.
   - Go to **Customize > Memory > Import with Gemini**, attach `claude-memory-export.md` (or paste from clipboard), and send.
   - Start a new chat and ask what Gemini remembers to verify cross-chat recall.
2. **Personal Google account**:
   - Run `npx github:ProvanceMedia/claude-to-agy sync-gemini` (or `--web`) to open `/Applications/Gemini.app` or `https://gemini.google.com/saved-info` and paste the prompt into **Saved info / Personal Intelligence**.
3. **Troubleshooting consent errors or `/saved-info` redirects**:
   - Check that **Web & App Activity** is ON at `https://myactivity.google.com/activitycontrols`.
   - On Google Workspace accounts, consumer `gemini.google.com` often hides **Saved info** and redirects `/saved-info` to `/app`; use Gemini Business (`https://enterprise.gemini.google.com`) instead.
   - Workspace admins can confirm **Enable memory and personalisation** is ON at `https://gemini.admin.google.com/configurations` (and verify `Gemini app` / `Gemini for business` are ON in `https://admin.google.com` under **AI and agents > Settings**).
4. If the user explicitly asks AGY to perform the UI steps via `cua-driver`, pause immediately for any password, 2FA, CAPTCHA, or OS permission prompt and let the user complete it directly.

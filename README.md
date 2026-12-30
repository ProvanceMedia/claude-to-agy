# claude-to-agy

Migrate your **Claude Code**, **Claude Desktop**, and **Claude.ai** setup into **Google Antigravity (AGY)** and/or **Gemini CLI** — safely, non-destructively, and with full rollback.

## Easiest Ways to Run

### 1. One-Command Interactive Wizard (Recommended)

```bash
npx github:ProvanceMedia/claude-to-agy
```

Running with no arguments starts a guided wizard that scans your setup (read-only), asks which target(s) you want (`Antigravity`, `Gemini CLI`, or `Both`), lets you include a project workspace or Claude.ai export `.zip`, prints a compact preview, and writes files only after you confirm. (In non-interactive pipes/CI, it prints a read-only scan and exits cleanly.)

### 2. Install as an Antigravity Plugin ("Let AGY Migrate Me")

```bash
# From the CLI helper
npx github:ProvanceMedia/claude-to-agy install-skill --target both

# Or install the bundled plugin directly with agy
agy plugin install ./agy-plugin
```

Then run `/migrate-from-claude` inside Antigravity for guided migration plus AI-assisted cleanup (splitting >24 KB rules semantically, modernizing Claude-specific phrasing, and rewriting shimmed hooks).

### 3. Browser-Local Web Converter (No Terminal / No Node)

For **Claude.ai data exports** and **Claude Desktop** users, open the hosted converter at **<https://provancemedia.github.io/claude-to-agy/>** (or open `web/index.html` locally after running `npm run build:web`). Drop `data-export.zip` and/or `claude_desktop_config.json` to download a ready-to-install Antigravity plugin and Gemini CLI bundle — **100% locally in your browser**, with zero uploads.

> **How to get your Claude.ai export:** Go to **claude.ai → Settings → Privacy → Export Data**. Anthropic emails you either a single `.zip` or a `manifest-*.json` with links to part `.zip` files (`memories-000.zip`, `projects-000.zip`, `conversations-000.zip`). If you pass a `manifest-*.json` to the interactive wizard, it offers to open the `memories` and `projects` download links in your browser and import them in the same run.

Source repository: <https://github.com/ProvanceMedia/claude-to-agy>

## Why Use This?

Antigravity includes a built-in `/migrate-agent-settings` importer for global Claude Code MCP servers, skills, commands, subagents, and `~/.claude/CLAUDE.md`. **`claude-to-agy`** fills the remaining gaps and adds a Gemini CLI target:

- **Auto-memory** (`~/.claude/projects/*/memory/`) — intelligently routes `user`/`feedback` memories to global rules and `project`/`reference` memories to workspace rules or a searchable `claude-project-memories` skill, automatically skipping noisy temp paths (`/tmp`, `/var/folders`).
- **Workspace `.claude/`** — migrates `CLAUDE.md` → `AGENTS.md`, flattens nested `.claude/rules/**/*.md`, and translates `paths:` frontmatter into `trigger: glob` + `globs:`.
- **Lifecycle hooks + compatibility shim** — translates events and tool matchers into AGY `hooks.json` (at the plugin root) wrapped with a zero-dependency `claude-hook-shim.mjs` adapter that bridges Claude snake_case hooks to AGY camelCase protojson.
- **Permissions** — filters out secret-bearing and ephemeral session rules, maps `ClaudeInChromeDomain(...)` to `execute_url(...)`, normalizes `//` paths, updates AGY CLI `settings.json`, prints a copy-paste checklist for the AGY App UI (without `action(...)` wrappers), and maps tool rules for Gemini CLI.
- **Claude Desktop** — imports `claude_desktop_config.json` MCP servers across macOS, Linux, and Windows.
- **Claude.ai data exports** — parses `.zip` or extracted folders (`memories.json`, `projects.json`, `conversations.json`, `users.json`), turning Projects + docs into skills and chats into a searchable local Markdown archive.
- **Gemini CLI target** — emits `@`-imported `GEMINI.md` blocks, nested `.toml` slash commands with `{{args}}`, `skills/`, `mcpServers`, `tools`, and `hooks` in `~/.gemini/settings.json`.
- **Bundled Antigravity plugin** — pairs deterministic migration with an AI-assisted `migrate-from-claude` skill (`agy plugin validate ./agy-plugin --strict` passes with zero warnings).

## Scriptable CLI Usage

```bash
# 1. Read-only scan (never prints secret values)
npx github:ProvanceMedia/claude-to-agy scan --workspace /path/to/repo --export ~/Downloads/claude-export.zip

# 2. Compact preview (dry-run is the default; add --verbose to list every file)
npx github:ProvanceMedia/claude-to-agy migrate --dry-run --target both --workspace /path/to/repo

# 3. Apply the migration (writes a full backup manifest)
npx github:ProvanceMedia/claude-to-agy migrate --apply --target both --workspace /path/to/repo

# 4. Roll back a run at any time
npx github:ProvanceMedia/claude-to-agy rollback --list
npx github:ProvanceMedia/claude-to-agy rollback <run-id>
```

| Command | Description |
| --- | --- |
| `(default)` / `wizard` | Interactive step-by-step migration wizard (read-only scan when non-TTY). |
| `scan` | Read-only discovery across Claude Code, Claude Desktop, and optional Claude.ai export (`--json` supported, secrets redacted). |
| `plan` | Print a compact migration plan, warnings, and AGY App permission checklist (`--verbose` for every file). |
| `migrate` | Same as `plan` by default; pass `--apply` to execute with atomic writes and backups. |
| `rollback [runId]` | Restore backed-up files and delete files created by a previous migration run (`--list` shows history). |
| `install-skill` | Install the bundled `claude-to-agy` Antigravity plugin and/or Gemini CLI skill. |
| `sync-gemini` | Save `gemini-app-memory.txt` and `claude-memory-export.md`, copy the prompt to your clipboard, and open Gemini Business (`--business`), `Gemini.app`, or `gemini.google.com/saved-info` (`--web`). |
| `cheatsheet` | Display a quick mapping of Claude Code habits and slash commands to AGY and Gemini CLI. |

### Useful Flags

- `--target agy|gemini-cli|both` (default: `agy`)
- `--layout plugin|native` (default: `plugin`, writes to `~/.gemini/config/plugins/<plugin-name>/`)
- `--plugin-name <name>` (default: `migrated-claude`)
- `--workspace <dir>` — include project `CLAUDE.md`, `.claude/`, and `.mcp.json`
- `--export <zip-or-dir-or-manifest>` — include a Claude.ai data export (single `.zip`, folder of part `.zip` files, or `manifest-*.json` from **claude.ai → Settings → Privacy → Export Data**)
- `--wrap-sse` — bridge legacy SSE MCP servers using `npx -y mcp-remote <url>`
- `--use-env-vars` — replace literal MCP secret values with `${VAR_NAME}` placeholders
- `--split-large-rules` — split instruction/rule files over AGY's 24 KB limit on `## ` headings
- `--no-hook-shim` — emit Claude hook commands directly without the compatibility shim
- `--only <csv>` — migrate only selected categories (`instructions,rules,skills,commands,agents,mcp,permissions,hooks,memory,export`)
- `-v, --verbose` — list every individual file action and permission checklist entry
- `--include-temp-memories` — include auto-memory directories from `/tmp` or `/var/folders`
- `--all-project-memories` — write project memories into every existing decoded project folder
- `--force` — overwrite conflicting entries during JSON merges

## Syncing Memory to Gemini Business & Gemini App

Antigravity and Gemini CLI read local files under `~/.gemini/`. Gemini web and desktop apps use cloud memory instead:

```bash
# Google Workspace / Gemini Business (recommended for Work accounts)
npx github:ProvanceMedia/claude-to-agy sync-gemini --business

# Personal Google account (opens Gemini.app on macOS, or gemini.google.com/saved-info)
npx github:ProvanceMedia/claude-to-agy sync-gemini
npx github:ProvanceMedia/claude-to-agy sync-gemini --web
```

`sync-gemini` writes both `gemini-app-memory.txt` (clipboard prompt) and `claude-memory-export.md` (clean Markdown without frontmatter) into your plugin folder with mode `0600`.

- **Google Workspace / Gemini Business**: Open <https://enterprise.gemini.google.com> → **Customize → Memory → Import with Gemini**, attach `claude-memory-export.md` (or paste from clipboard), and send. Test recall in a new chat.
- **Personal Google account**: Paste into `Gemini.app` or <https://gemini.google.com/saved-info>.

### Troubleshooting Missing Memory / Consent Errors

1. Turn **Web & App Activity** ON at <https://myactivity.google.com/activitycontrols>.
2. On Google Workspace accounts, consumer `gemini.google.com` often hides **Saved info** and redirects `/saved-info` back to `/app`. Use Gemini Business (<https://enterprise.gemini.google.com>) instead.
3. Workspace admins can confirm **Enable memory and personalisation** is ON at <https://gemini.admin.google.com/configurations>, and confirm `Gemini app` and `Gemini for business` are ON in <https://admin.google.com> under **AI and agents → Settings**.

## Security & Privacy Guarantees

- **Non-destructive**: Source files under `~/.claude/`, `claude_desktop_config.json`, and Claude.ai exports are strictly read-only.
- **Redacted output & secret filtering**: Terminal summaries and `--json` outputs redact sensitive keys/tokens, and permission rules containing embedded secrets are automatically skipped (never printed or migrated).
- **Restrictive permissions**: Generated MCP configs and settings files are written with mode `0600`.
- **Safe ZIP handling**: Claude.ai `.zip` exports are parsed in memory and reject absolute paths or `..` traversal entries.
- **Reversible**: Every `migrate --apply` writes a manifest in `~/.claude-to-agy/runs/<run-id>/` with byte-for-byte backups of any modified files.

## Development & Publishing

```bash
npm install
npm run typecheck
npm run build     # builds dist/ and copies browser fflate bundle into web/vendor/
npm test
agy plugin validate ./agy-plugin --strict
```

Included GitHub Actions workflows:
- [`.github/workflows/ci.yml`](.github/workflows/ci.yml) — typecheck, build, and test on Ubuntu, macOS, and Windows (Node 20 & 22).
- [`.github/workflows/pages.yml`](.github/workflows/pages.yml) — deploy `web/` to GitHub Pages.
- [`.github/workflows/release.yml`](.github/workflows/release.yml) — on `v*` tags, attaches `claude-to-agy-plugin.zip` to a GitHub Release and publishes to npm when `NPM_TOKEN` is set.

## License

MIT

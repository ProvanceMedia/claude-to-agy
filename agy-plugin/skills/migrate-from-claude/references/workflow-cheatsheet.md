# Workflow Cheatsheet: Claude Code -> Antigravity & Gemini CLI

| Claude Code Habit | Antigravity (AGY) | Notes |
| --- | --- | --- |
| `/loop [interval] [prompt]` | `/schedule` or `/automation` | `/schedule` wakes the active conversation; `/automation` runs standalone background jobs |
| `/batch` or `--worktree` | `/swarm` or `/run-workflow` | Named parallel workers on a shared board, or Python orchestration script |
| `/plan` | `/plan` or `/grill-me` | Draft a reviewable plan or clarify design decisions one question at a time |
| `/compact` and `/context` | `/compact` and `/context` | Summarize thread history or inspect loaded context |
| `/btw` | `/btw` (or `/fork`) | Side question without polluting the main thread |
| `/rewind` | `/rewind` (CLI) or `/fork` | Roll back history and edits, or branch the conversation |
| Continuous autonomous loop | `/goal` | Keeps iterating until the goal is verified complete |
| Workspace `CLAUDE.md` | `AGENTS.md` or `GEMINI.md` | AGY loads `AGENTS.md` / `GEMINI.md` natively, not `CLAUDE.md` |
| Auto-memory (`MEMORY.md`) | Rules + `/learn` | `/learn` drafts durable rules and skills from session corrections |

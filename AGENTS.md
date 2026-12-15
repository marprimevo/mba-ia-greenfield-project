# AGENTS.md

This repository was built for Claude Code. Cursor agents follow the same workflow by reading the files below. Do not invent a second process.

- Project rules: `CLAUDE.md` and `nestjs-project/CLAUDE.md` (and `next-frontend/CLAUDE.md` when touching the frontend).
- Pipeline skills, in order, under `.claude/skills/`: `research`, `plan-context`, `plan-validate`, `plan-resolve`, `plan-build`, `implement`. Shared rules are in `.claude/skills/plan-pipeline/SKILL.md`.
- Coding rules: `.claude/rules/`. Apply the rule whose `paths` match the file you edit.
- Sub-agents in `.claude/agents/` are readers used by those skills. Do not invoke them as separate tasks; read the source files they would have read.
- Library docs: Context7 before using a new library API. Postgres MCP is configured in `.cursor/mcp.json`.

Phase 03 (videos) is specified in `docs/phases/phase-03-videos/` and decided in `docs/decisions/technical-decisions-phase-03-videos.md`. The running behavior is the **Videos** section of `nestjs-project/CLAUDE.md`.

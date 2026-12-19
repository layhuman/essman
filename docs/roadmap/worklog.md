# Roadmap Work Log

Step-by-step record of work on [roadmap.md](roadmap.md). Newest entry first. Format and rules: [.agents/rules/roadmap-workflow.md](../../.agents/rules/roadmap-workflow.md); procedure: the `roadmap-item` skill.

## Context for a new agent (read once)

- **State (2026-12-19):** phases 1 and 2 are on `main`; phase 2.5 steps 1–4 are on the branch `phase-2.5`. Nothing is pushed or published, and no remote is configured.
- **Where to start:** [architecture.md](../architecture.md) for how it works, [testing-and-debugging.md](../testing-and-debugging.md) for checks and known failure modes.

---

## 2026-12-19 Direct: adopt the agent methodology

- **What changed:**
  - The portable core (the workflow rule and 13 skills) is copied unchanged. The profile is new: `AGENTS.md`, `CLAUDE.md`, `platform-principles.md`, `ui-ux.md`, `mcp-servers.md`, the skills `schema-change` and `fidelity-check`, and `.claude/`.
  - `pnpm verify` (`scripts/verify.mjs`) maps changed paths to checks and runs them side by side. Its `hygiene` check also rejects private documents. It reports skipped tests.
  - New docs: standard, principles, testing guide, decisions, three ADRs for decisions already in the code, this log and the roadmap. CI runs the gate.
- **Verification:** `pnpm verify --all` passes with no skipped tests. The core files are byte-identical to their source. A failing command turns the gate red. The three round-trip parts together cover every local document once. All links in the docs resolve.
- **Review:** author's second pass over the diff; no independent reviewer.
- **Notes:** The original gate reported a failing check as `PASS` when it had no hint for the failure; this copy fixes that and has a test for it. CI has not run yet, because there is no remote. Found on the way: `S1` and `R1`.
- **Next:** the owner confirms the order of work; then `S1`.

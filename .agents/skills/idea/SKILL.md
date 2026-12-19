---
name: idea
description: Explore, challenge, and conclude one raw idea or a multi-idea brain dump (product, UX, commercial, or architecture) — chat first, a dated verdict, then a short note in docs/ideas/ — without touching product code, docs/roadmap/, or the external issue tracker. Use when the user invokes /idea or wants to think an idea through before deciding whether it belongs on the roadmap.
---

# Idea sandbox

Rules: [docs/DOCUMENTATION_STANDARD.md](../../../docs/DOCUMENTATION_STANDARD.md) and [.agents/rules/roadmap-workflow.md](../../rules/roadmap-workflow.md). Index: [docs/ideas/README.md](../../../docs/ideas/README.md); decisions already made: [docs/decisions.md](../../../docs/decisions.md). This skill defines the verdicts.

`docs/ideas/` keeps unvalidated thoughts out of the roadmap and the tracker until the user promotes them through `roadmap-intake`. Never edit product code, `docs/roadmap/`, or tracker issues here.

## 1. Explore first (in chat)

Read `docs/decisions.md`, the roadmap, `docs/ideas/`, the ADRs, and the relevant code **read-only** before asking the user anything; never ask what the repository already answers, and never re-open a recorded decision without naming it. Be a candid sparring partner, not an order-taker.

## 2. Run the challenge (every question, answered in chat)

1. **Who exactly is the user** — which role, in which situation, and how often?
2. **Smallest testable version** — what could ship in one or two commits and prove or disprove the idea?
3. **Cost traps** — build and run cost, including LLM spend per call or per user where it applies.
4. **Pre-mortem** — it is three months later and the idea failed: why?
5. **Already there?** — built, queued on the roadmap, parked in `docs/ideas/`, or decided against in `docs/decisions.md`?

## 3. Conclude with a dated verdict

- `Validated` — worth building now; propose commit-sized slices for `roadmap-intake`.
- `Parked` — with a **reopen trigger**: a date or an event.
- `Dropped` — with a one-line reason.
- `Exploring` — only with a **named next question and who answers it**.

The user gives the verdict (it also gets a row in `docs/decisions.md`); the agent recommends one with its reason. If a technical unknown blocks the verdict, propose a `spike:` roadmap item through `roadmap-intake` instead of building a throwaway prototype here.

## 4. Record last

Once the discussion converges (not before), write or update `docs/ideas/<slug>.md` with the template below and its row in the README index (`Since` = the verdict date). Keep it short: the chat held the debate, the file holds the conclusion.

```markdown
# Idea: <Title>

- **Created:** YYYY-MM-DD HH:MM UTC (HH:MM IST)
- **Updated:** YYYY-MM-DD HH:MM UTC (HH:MM IST)
- **Verdict:** <status> (YYYY-MM-DD) — <reopen trigger | reason | next question + who | slices>

## Problem
## Evidence from the codebase
## Options
## Why this verdict
```

A one-liner the user only wants to jot down goes under `## Quick Inbox` in the README with its timestamp and a one-line codebase reality note; it needs no verdict yet.

## Brain dump (2+ ideas at once)

1. **Cluster and deduplicate:** merge bullets about the same concept; flag anything already built, queued, parked, or decided — record no duplicates.
2. **No file spam:** never generate many shallow `<slug>.md` files in one turn (at most 1–3, only for ideas with real substance) and never cram unrelated ideas into one file; the rest go to `## Quick Inbox`.
3. **Triage in chat:** a sharp 1–2 sentence take on each cluster (already done / worth exploring / cost or UX warning / small enough for `roadmap-intake` directly), then ask which to take through the challenge next.

## Promoting

When the user asks to build a `Validated` idea, switch to `roadmap-intake`; it splits the idea into commit-sized items and marks the idea `Promoted -> <IDs>`.

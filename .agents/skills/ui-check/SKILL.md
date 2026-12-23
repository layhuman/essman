---
name: ui-check
description: Look at a changed screen in a real browser before calling it done — screenshots at the standard widths, zero console errors, no horizontal overflow, screenshots read against the UI rule, and the result shown to the user. Use after any change to a page, component, style, or copy that renders. Without a browser tool it reports "not visually verified" instead of claiming a look.
---

# Browser check

Rules: the repository's UI rule, named in [platform-principles.md](../../rules/platform-principles.md), holds the widths, URLs, and modes.

## Prerequisites

- The app running at the URL the UI rule names; start it if it is down and stop it afterwards.
- A browser tool: the `agent-browser` CLI (any agent with a shell can run it). If it is missing and cannot be installed, use the fallback below — never skip the step silently.

## Procedure

1. **Open** the changed route: `agent-browser open <url>`, then `agent-browser wait --load load` and `agent-browser wait --text "<text the page should show>"`. Avoid `wait --load networkidle`: a dev server's hot-reload connection keeps the network busy, so it times out.
2. **Capture every standard width:** `agent-browser set viewport <width> 900`, `agent-browser wait 500`, `agent-browser screenshot <dir>/<route>-<width>.png` (add `--full` for long pages). `<dir>` is a directory outside the repository — screenshots are never committed. Also capture the states the change touches (empty, error, an open dialog) by driving the page with `agent-browser snapshot -i` and its refs.
3. **Read the signals:** `agent-browser errors` (uncaught exceptions — must be empty), `agent-browser console` (errors — must be empty), `agent-browser network requests` (failed or 4xx/5xx requests — each one explained; a request with no status is still pending, so the page has not reached its final state yet — wait for it and capture again), and `agent-browser eval "document.documentElement.scrollWidth > document.documentElement.clientWidth"` (must print `false`).
4. **Look:** open every screenshot and check it against the UI rule — layout intact, nothing clipped or overlapping, async states present, minimum text size, brand text where the UI rule says it comes from.
5. **Fix and repeat** until clean, then `agent-browser close`.
6. **Report** the screenshot paths, the signals, and anything that was not checked.

## Honesty rule

The only accepted evidence is screenshots that were captured and read (their paths reported in chat) or the sentence "not visually verified — <reason>". An agent that could not look says so; it never writes "looks good".

## Fallback (no browser tool)

Report "not visually verified — no browser tool", list the route at each standard width for the user to check, and put the same sentence in the line for the record.

## Log line

`**Screens:** <route(s)> at <widths>, console clean, screenshots read` or `**Screens:** not visually verified — <reason>`. Screenshot paths stay in chat: they are temporary files outside the repository, so they never go into the record.

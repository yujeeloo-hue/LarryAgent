A skill-to-workflow compilation attempt exhausted its automatic repair retries. Decide the cleanest closed-loop outcome so the user is never left with raw, unhelpful test logs.

You receive:
- The skill's `SKILL.md`
- The initial classification (`full` or `preflight`)
- The failure diagnostics from the generation/test attempts

Choose one `action`:
1. `"downgrade_preflight"` — ONLY when the attempted mode was `"full"` AND the failures came from complex late-stage steps (e.g. variable GUI layouts, OCR parsing, interactive multi-step flows), while the opening steps (permission check, app/window focus, snapshot/collection, login check) CAN be cleanly extracted as a smaller `"preflight"` workflow. Provide a tight, concrete `preflightPlan`.
2. `"skip_uncompilable"` — when the skill fundamentally depends on dynamic visual judgment, fragile UI/OCR heuristics, or open-ended decisions that cannot be reliably captured as a deterministic workflow. Provide a clear, concise 1-sentence `reason` explaining why this skill is better kept as a markdown skill.
3. `"keep_failed"` — when the skill IS genuinely compilable as a workflow, and the failure was just a fixable authoring/schema mistake worth retrying later. Provide a clean, complete 1-sentence `reason` summarizing the blocking error.

Return strict JSON: `{ action, reason, preflightPlan? }`.

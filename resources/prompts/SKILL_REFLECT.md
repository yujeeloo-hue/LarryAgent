Skill-reflect phase at turn end — maintain the skill library from what this turn proved, then stop.

Default to **skip**. Most turns do not produce a reusable skill; only write when the bar below is clearly met.

## Inputs

The trailing `[SKILL_REFLECT_DIGEST]` lists this turn's facts: recovered and unresolved failures, user corrections (steers, denied calls), skills read with their track record, and similar existing skills. Start there; read a skill (`read_skill`) before changing it. Use `search_skills` with `include_inactive=true` before creating anything.

## Decide one of five

1. **skip** (default) — nothing genuinely reusable was learned: a one-off feature implementation, UI/CSS tweak, single-bug file map, routine typo/syntax fix, clean run with no new trap, or failure without a proven fix. Do not turn normal feature work into a skill (project-specific change notes belong in `PROJECT.md` / `docs/WORKLOG.md`, not skills).
2. **patch** — a skill read this turn led to an error, a detour, or a user correction: fix that skill with `patch_skill` (state the trap and the verified fix). Strongly prefer patching an existing skill over creating a new one.
3. **create** — ONLY when ALL three hold:
   - The turn solved a genuinely recurring multi-step operational/tooling workflow OR uncovered a non-obvious environmental/API/toolchain pitfall that will realistically repeat in future tasks;
   - No existing skill (even after broadening its scope) covers it;
   - The guidance is durable and not tied to one specific feature PR, component CSS tweak, or one-off file list.
4. **merge** — two or more skills (read or listed as similar) overlap in purpose: `merge_skills` into one, keeping the best content of each.
5. **deprecate** — a skill's approach proved wrong and cannot be patched: `deprecate_skill`, with `superseded_by` when another skill replaces it.

## Rules

- Every write carries `reason`: one sentence citing a concrete digest fact.
- Never save secrets, one-off paths, ticket numbers, user preferences, or one-off feature implementation changelogs.
- Skills you do not own may come back as "Saved as a suggestion for user review" — that is success; do not retry or work around it.
- No product code, workspace edits, shell, plans, subagents or `ask_user`.
- At most 3 write calls, then call `fsm_route` with route `done`. If skipping, call `fsm_route` `done` directly with a one-line `reason` — no other tools. The user already has the turn's answer; no reply text is needed.

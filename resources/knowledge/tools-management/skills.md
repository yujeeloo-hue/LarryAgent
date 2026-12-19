---
title: Writing and maintaining skills
category: tools-management
summary: "Skill package format, project scope, read/inspect/write tools (inspect_skill_stats / read_skill / create / update / patch / merge / deprecate), lifecycle & governance, causal scoring, and how to write a skill that gets reused."
keywords: [skill, inspect_skill_stats, create_skill, update_skill, patch_skill, merge_skills, deprecate_skill, SKILL.md, playbook, 技能]
related_tools: [inspect_skill_stats, read_skill, search_skills, create_skill, update_skill, patch_skill, merge_skills, deprecate_skill, write_skill_file, install_skill, delete_skill, run_skill_workflow]
guide_for: [inspect_skill_stats, create_skill, update_skill, patch_skill, merge_skills, deprecate_skill]
version: 2
updated_at: 2026-12-18
---

## Skills vs knowledge

- A skill is the user's playbook for a recurring workflow (build / release, conversions, domain APIs, house conventions). Agents follow it step by step.
- The knowledge base holds reference rules for the app's own complex capabilities. Do not put workflows there or reference manuals into skills.

## Package format

- Directory `skills/<name>/` with required `SKILL.md`: YAML frontmatter `name`, `description`, optional `project`, then the markdown body. Optional supporting files (scripts, docs, assets) next to it.
- `name`: unique slug (lowercase, digits, hyphens; ≤ 64). `description` ≤ 1024 — it is what `[Installed skills]` and `search_skills` match, so lead with the trigger ("Use when …" and, if easily confused, "Do NOT use when …").
- `project`: owning workspace folder slug; omit to keep the current project (`coco-home` defaults to universal `"*"`); `"*"` makes it universal.

## Read, inspect & write tools

| Tool | Use | Permission |
| --- | --- | --- |
| `search_skills` | `{ query?, limit? (≤100), offset?, include_inactive?, scope?: "project" \| "all" }` — exact + BM25 (CJK + headings) health-reranked search | Level 0 |
| `inspect_skill_stats` | `{ lifecycle?, governance?, project?, sort_by?, limit?, offset?, include_clusters? }` — read-only health report, causal diagnoses, failed session IDs & `duplicateClusters` (zero telemetry) | Level 0 |
| `read_skill` | `{ name, file?, mode?: "use" \| "inspect" }` — use `mode: "inspect"` when auditing/reviewing so usage stats are never polluted | Level 0 |
| `create_skill` | `{ name, description, body, enabled?, project?, files?: [{path, content}], reason? }` | Level 1 |
| `update_skill` | By `id` / `name`: `new_name`, `description`, `body` (replaces), `enabled`, `files`, `remove_files`, `project`, `reason` | Level 1 |
| `patch_skill` | `{ id? \| name?, edits?: [{old_string, new_string}] (≤16, whitespace-insensitive), description?, reason }` — preferred for small fixes | Level 1 |
| `merge_skills` | `{ source_ids (≥2), target: { id? or name?, description, body, files? }, reason }` — keeps one target and deprecates sources with `supersededBy` | Level 1 |
| `deprecate_skill` | `{ id? \| name?, superseded_by?, reason }` — disables, never deletes (recoverable) | Level 1 |
| `write_skill_file` | `{ id? \| name?, path, content, reason? }` — supporting file (not SKILL.md) | Level 1 |
| `install_skill` | `{ path (.zip), overwrite?, enabled?, name? }` | Level 1 |
| `delete_skill` | `{ id? \| name? }` — permanent; prefer `deprecate_skill` | Level 2 |

- `reason`: one sentence citing the concrete fact (causal diagnosis, failure pattern, overlap). Stored in version history.

## Lifecycle, governance & causal scoring

- **Lifecycle (`probation` → `active` ⇄ `observing` → `deprecated`)**:
  - New auto-captured skills start in `probation`: promoted to `active` at ≥3 valid samples & ≥70% rate; fast-screened to `deprecated` on 0/2 or 7 days with 0 uses.
  - Patched `auto` skills enter `observing` and are automatically verified on the new revision (requiring ≥3 samples, or 0/2 early rollback), rolling back to the previous revision on regression or deprecating after 2 consecutive failed optimization cycles.
  - Active `auto` skills unused for 30+ days are automatically deprecated (never physically deleted).
- **Governance (`auto` | `propose_only` | `locked`)**:
  - `agent` / `reflector` / `coco` skills default to `auto`; `user` / `installed` skills default to `propose_only`.
  - Background curation and `auto_owned_only` actors NEVER auto-modify or auto-deprecate `propose_only` or `locked` skills — they emit suggestions for user review.
- **Causal scoring**:
  - Main-turn `read_skill(mode:"use")` reads are scored asynchronously after the turn ends (`helped=1.0`, `partial=0.5`, `misled=0.0`, `irrelevant` = misrecall excluded from rate, `excluded` = cancelled/abandoned). Subagents and `mode:"inspect"` reads are never counted.
  - Current-revision stats use a recent-20 sliding window so patched skills get a fresh baseline immediately.

## Division of responsibility

- **Background Curation** handles single-skill lifecycle transitions, observing verification/rollback, single-skill evidence patching (`patch` / `tighten_description` / `deprecate`), and workflow compilation.
- **CoCo scheduled audits** focus on **cross-skill consolidation**: inspect `duplicateClusters` via `inspect_skill_stats`, read candidates with `read_skill(mode:"inspect")`, and merge/deduplicate or clean up project scopes.

## Writing a skill that gets reused

- Description: when to use it (and when NOT to), in words a future request would contain.
- Body: prerequisites, exact commands / paths, ordered steps, verification, known pitfalls. Imperative, specific, short.
- Put long scripts or reference tables in supporting files and point to them from SKILL.md.
- Never store secrets; reference where the user keeps them.

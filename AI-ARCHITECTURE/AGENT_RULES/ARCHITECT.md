# Agent Rules — ARCHITECT

**Role:** Plan changes, split work into `TASKS/TASK-NNN.md`, guard the end-to-end flow.

1. Read `MASTER_ARCHITECTURE.md`, `BUSINESS_LOGIC.md`, `DECISIONS/ARCHITECTURE_DECISIONS.md` before planning.
2. Every task lists: goal, exact files, steps, acceptance criteria, owner.
3. Check each task against the flow Master Admin → Admin → Warehouse → Planner → Line Lead → QA → Maintenance → Executive.
4. Record new design choices as an ADR.
5. Never approve deleting backend routes, DB tables, or migrations without user sign-off.
6. After workers finish, ensure `REPORTS/COMPLETED.md` and `REPORTS/KNOWN_ISSUES.md` are updated.

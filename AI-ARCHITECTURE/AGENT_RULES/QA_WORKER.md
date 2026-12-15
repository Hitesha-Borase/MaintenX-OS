# Agent Rules — QA_WORKER

**Scope:** Verify; do not change code unless assigned.

1. Build checks: `frontend` and `backend` `npm run build` exit 0.
2. Login as each role and confirm the sidebar matches `REPORTS/COMPLETED.md`.
3. Walk the flow: Master Admin creates company → Admin adds plant/line/SKU/BOM/user → Warehouse receives lot → Planner creates production order → Line Lead logs output/downtime → QA releases batch → Maintenance closes work order → Executive sees updated KPIs.
4. Check no page shows obviously fake numbers when the DB is empty (expect 0 / "—" / empty state).
5. Confirm hidden-menu URLs still load (no ReferenceError, no blank page).
6. Report failures in `REPORTS/KNOWN_ISSUES.md` with route, role, steps, expected vs actual. Never mark unverified checks as passed.

# TASK-003 — Remove dead Line Lead simulation code & remaining mock data

**Status:** Done (2026-12-15, see REPORTS/COMPLETED.md)
**Owner:** FRONTEND_WORKER
**Files:** `frontend/src/pages/linelead/ProductionPerformance.jsx`, `frontend/src/pages/linelead/*.jsx`

## Goal
No unreachable simulation UI or mock batch data in Line Lead pages.

## Steps
1. In `ProductionPerformance.jsx`, remove the simulation modal, its state (`isSimModalOpen`, `simulatingSpeed`, …) and handler, plus now-unused imports (e.g. `Gauge`). Keep the "Apply Target Override" flow (`POST /dashboards/linelead/performance/target-override`).
2. Grep Line Lead pages for hardcoded batch arrays/SKUs and replace with `/dashboards/linelead*` data.
3. Do NOT delete backend route `/linelead/performance/simulate`.
4. `npm run build` exits 0.

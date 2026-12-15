# TASK-002 — Verify Executive pages show only real API values

**Status:** Done (2026-12-15, see REPORTS/COMPLETED.md)
**Owner:** FRONTEND_WORKER (+ BACKEND_WORKER if an endpoint is missing)
**Files:** `frontend/src/pages/executive/ExecutiveDashboard.jsx`, `enterprise/MultiPlantKPIs.jsx`, `finance/ManufacturingCost.jsx`, `finance/MaterialCost.jsx`, `finance/MachineCost.jsx`, `services/executiveService.js`

## Goal
The 5 visible Executive screens use only `/executive/*` and `/dashboards/kpis` data, with simple labels.

## Steps
1. Search for hardcoded arrays, literal KPI values, and `Math.random`.
2. Replace with service data; show empty state when no data.
3. Simplify labels (e.g. "OEE" → "Machine Efficiency" where shown to executives).
4. Remove links on these pages to hidden Executive menus, or keep them working.
5. `npm run build` exits 0.

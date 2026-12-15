# TASK-001 — Audit System Admin dashboard for fake numbers & duplicate cards

**Status:** Done (2026-12-15, see REPORTS/COMPLETED.md)
**Owner:** FRONTEND_WORKER
**Files:** `frontend/src/pages/admin/AdminDashboard.jsx`, `backend/src/modules/admin/admin.service.ts` (read-only)

## Goal
Every card on `/admin/console` shows a value from the admin API; no duplicate cards/buttons.

## Steps
1. List each card and its data source.
2. Replace literal/fallback numbers with API values (`?? 0` / `"—"`).
3. Remove duplicate cards and links to hidden menus (Data Health, Integrations) or repoint them to visible menus.
4. `npm run build` exits 0.

## Acceptance
- No `|| <number>` fallbacks remain in `AdminDashboard.jsx`.
- Log the change in `REPORTS/COMPLETED.md`.

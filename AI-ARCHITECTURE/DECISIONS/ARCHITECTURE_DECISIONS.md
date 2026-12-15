# Architecture Decisions

## ADR-001 — Hide menus, keep routes
**Context:** Dashboards had too many menus. **Decision:** Remove items only from `NAVIGATION_CONFIG` (`RoleContext.jsx`); keep `<Route>`s in `App.jsx` and all backend endpoints. **Why:** `canAccessPath()` also allows whole role prefixes (`/planner`, `/warehouse`, `/linelead`, `/executive`), so deep links from dashboard cards keep working and nothing breaks end-to-end.

## ADR-002 — No fake numbers in UI
**Decision:** UI values come from the API; fallbacks are `0` or `"—"`. **Why:** Fake fallbacks (e.g. 452 pallets) mislead users when the DB is empty.

## ADR-003 — Identity from JWT, not headers
**Decision:** `authenticate.ts` resolves tenant/plant/role from the verified JWT + `users` row; a mismatching `x-tenant-id` is rejected and `apiClient.js` strips tenant headers. **Why:** Prevents cross-tenant access.

## ADR-004 — Dual API prefix
**Decision:** All modules mount on both `/api/v1` and `/api`; planning also on `/planner` and root; dashboards on `/plant-manager`; executive on `/dashboards/executive`. **Why:** Backward compatibility with older frontend calls. Do not remove aliases.

## ADR-005 — Startup migrations
**Decision:** `server.ts` runs idempotent `migrate-*.ts` checks on boot, each wrapped in try/catch. **Why:** Keeps local DBs in sync. New schema changes must be idempotent.

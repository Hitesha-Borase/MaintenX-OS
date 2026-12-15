# API Contracts

Base: `http://localhost:4000/api/v1` (also `/api`). Mounting: `backend/src/app.ts`.
Auth: `Authorization: Bearer <jwt>` on all routes except login/register/logout/health.
Response envelope: `{ success: true, data, message }`; errors via `plugins/errorHandler.ts`.
Frontend unwraps `data` automatically in `frontend/src/services/apiClient.js`.

## Auth — `/auth` (`modules/auth/auth.routes.ts`)
| Method | Path | Notes |
|---|---|---|
| POST | `/auth/register` | Creates tenant + company admin, returns token |
| POST | `/auth/login` | `{ email, password }` → `{ token, user, tenant }` |
| GET | `/auth/me` | Current user + tenant modules |
| POST | `/auth/sign-off` | 21 CFR Part 11 PIN signature |
| POST | `/auth/logout` | Stateless |

## Module prefixes
| Area | Prefix | Routes file | Frontend service |
|---|---|---|---|
| Master Admin | `/master` | `modules/master/master.routes.ts` | `masterAdminService.js` |
| System Admin | `/admin` | `modules/admin/admin.routes.ts` | `adminService.js` |
| Master data | `/master-data` | `modules/master-data/masterData.routes.ts` | `masterDataService.js` |
| Warehouse | `/warehouse` | `modules/warehouse/warehouse.routes.ts` | `warehouseService.js` |
| Planning | `/planning` (also `/planner`, root) | `modules/planning/planning.routes.ts` | `planningService.js` |
| Production | `/production` | `modules/production/production.routes.ts` | `productionService.js` |
| Role dashboards | `/dashboards` (also `/plant-manager`) | `modules/dashboards/dashboards.routes.ts` | `dashboardService.js` |
| Quality | `/quality` | `modules/quality/quality.routes.ts` | `qualityService.js` |
| Maintenance | `/maintenance` | `modules/maintenance/maintenance.routes.ts` | `maintenanceService.js` |
| Traceability | `/traceability` | `modules/traceability/traceability.routes.ts` | `traceabilityService.js` |
| Executive | `/executive` (also `/dashboards/executive`) | `modules/executive/executive.routes.ts` | `executiveService.js` |
| Public | `POST /public/demo-requests` | `app.ts` | — |

## Key endpoints per flow step
- **Master:** `/master/*` companies, plans, subscriptions (see routes file).
- **Admin:** `GET /admin/data-health/scan`, `/admin/integrations/*`; master data `GET /master-data/skus|plants|lines|work-centers|boms|routings|assets`.
- **Warehouse:** `GET|POST /warehouse/lots`, `GET|POST /warehouse/transactions`, `GET /warehouse/warehouses`, `GET /warehouse/bins`, `POST /warehouse/picking/fefo`.
- **Plan:** `GET|POST /planning/demand/orders`, `GET|POST /planning/aps/schedules`, `GET|POST /planning/mrp/net-requirements`.
- **Produce:** `GET|POST /production/orders`, `PATCH /production/orders/:id/status`, `GET /production/batches`; Line Lead `GET /dashboards/linelead`, `/dashboards/linelead/hb-logs`, `/dashboards/linelead/downtime-logs`, `/dashboards/linelead/recovery`, `/dashboards/linelead/escalations`.
- **QA:** `GET|POST /quality/ccp`, `GET /quality/release/queue`, `POST /quality/release/authorize`, `GET|POST /quality/holds`.
- **Maintain:** `GET|POST /maintenance/work-orders`, `PATCH /maintenance/work-orders/:id/status`, `GET /maintenance/pm-schedules`, `GET /maintenance/reliability`.
- **Executive:** `GET /dashboards/kpis`, `GET /dashboards/command-center`, `/executive/*`.

Rule: never remove or rename an endpoint the frontend calls; add aliases instead.

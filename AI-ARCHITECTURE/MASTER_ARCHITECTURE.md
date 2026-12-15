# MaintenX OS — Master Architecture

## Stack
| Layer | Technology | Entry point |
|---|---|---|
| Frontend | React 19 + Vite 8, React Router 7, lucide-react | `frontend/src/main.jsx`, `frontend/src/App.jsx` |
| Backend | Fastify 5 + TypeScript (tsx in dev) | `backend/src/server.ts`, `backend/src/app.ts` |
| Database | PostgreSQL + Drizzle ORM (`pg` Pool, max 20) | `backend/src/config/database.ts` |
| Auth | `@fastify/jwt` Bearer token, bcryptjs | `backend/src/plugins/jwt.ts`, `backend/src/middleware/authenticate.ts` |

Ports: frontend `5173`, backend `4000`. API base: `/api/v1` (also mounted at `/api`).
Swagger: `/docs`. Health: `/health`.

## Frontend layout (`frontend/src/`)
- `App.jsx` — all routes + guards (`RoleProtectedRoute`, `AdminOnlyRoutes`, `MasterAdminOnlyRoutes`, `DashboardDispatcher`).
- `context/RoleContext.jsx` — `NAVIGATION_CONFIG` (sidebar per role) and `canAccessPath()`.
- `context/*Context.jsx` — domain state (Planning, Production, Quality, CMMS, Inventory, Admin, MasterAdmin, MasterData, CI, Exception, App).
- `services/apiClient.js` — single HTTP client; all `services/*Service.js` use it.
- `components/layout/` — `AppLayout`, `Sidebar`, `Header`, `Breadcrumbs`.
- `pages/<role-or-domain>/` — screens.

## Backend layout (`backend/src/`)
- `modules/<domain>/` — `*.routes.ts`, `*.controller.ts`, `*.service.ts`, `*.schema.ts`.
- `db/schema/*.ts` — Drizzle tables; `db/relations.ts` — relations.
- `db/migrate-*.ts` — idempotent startup migrations run from `server.ts`.
- `plugins/` — cors, helmet, jwt, rateLimit, swagger, errorHandler.
- `shared/` — engines, errors (`AppError`), utils (`responseFormatter`).

## The 8 business modules
| Module | Role / dashboard | Backend module |
|---|---|---|
| Master (SaaS platform) | Master Admin `/master/*` | `master`, `billing` |
| Admin (tenant setup) | System Admin `/dashboard`, `/users`, `/master-data/*` | `admin`, `master-data` |
| Warehouse | `/warehouse/*` | `warehouse`, `traceability` |
| Plan | Planner `/planner/*` | `planning` |
| Produce | Line Lead `/linelead/*`, Operator, Supervisor | `production`, `dashboards` |
| Verify (QA) | `/quality/*` | `quality` |
| Maintain | `/maintenance/*` | `maintenance`, `iot` |
| Executive | `/executive/*` | `executive`, `dashboards` |

Other modules: `auth`, `notifications`, `search`, `ci`, `exceptions`, `ai`, `documents`.

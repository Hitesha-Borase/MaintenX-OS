# Business Logic — End-to-End Flow

```
Master Admin → Admin → Warehouse → Planner → Line Lead → QA → Maintenance → Executive
```

| # | Role | Does | Writes | Feeds |
|---|---|---|---|---|
| 1 | **Master Admin** `/master/*` | Creates company, first admin, plan/subscription | `tenants`, `companies`, `users`, `subscriptions`, `tenant_modules` | Admin login + enabled modules |
| 2 | **Admin** `/dashboard` | Users & roles; plants, departments, lines, work centers; SKUs, BOMs, routings, line targets, quality specs/CCP limits, assets | `users`, `user_roles`, `plants`, `production_lines`, `skus`, `boms`, `routings`, `quality_specs`, `assets` | Every downstream dashboard |
| 3 | **Warehouse** `/warehouse/*` | Receives material, holds lots, ships finished goods | `inventory_lots`, `inventory_transactions`, `shipment_orders` | Planner MRP stock, Operator material |
| 4 | **Planner** `/planner/*` | Customer orders → MRP check → schedule → production orders, material reservation | `customer_orders`, `mrp_requirements`, `aps_schedules`, `production_orders` | Line Lead / Operator work queue |
| 5 | **Line Lead** `/linelead/*` | Runs batches, hourly output, downtime, recovery, escalations | `batches`, `batch_steps`, H/B logs, `downtime_logs` | QA queue; Maintenance breakdowns |
| 6 | **QA** `/quality/*` | CCP checks, holds, batch release | `ccp_checks`, `quality_holds`, `qa_releases` | Warehouse dispatch allowed/blocked |
| 7 | **Maintenance** `/maintenance/*` | Work orders from breakdowns, PM | `work_orders`, `pm_schedules` | Executive MTBF / machine cost |
| 8 | **Executive** `/executive/*` | Plant summary, production/material/machine cost | read-only | — |

## Where each step lives (final cleaned UI)
| Step | Visible menu | Notes |
|---|---|---|
| 1 Master Admin | Companies, Company Administrators, Plans & Pricing, Subscriptions | Unchanged |
| 2 Admin | Users, Roles, Plants, Production Lines, Products & Materials, BOMs / Recipes, Assets / Machines | Routings, line targets, quality specs, CCP limits: URL only |
| 3 Warehouse | Receive Material, Inventory (Raw, Finished Goods, Lots), Shipment Orders, Dispatch, Traceability | — |
| 4 Planner | Production Orders, Material Reservation, Planning Reports | Customer orders via Dashboard card |
| 5 Line Lead | Hourly Output, Downtime & Stops, Issue Recovery, Alerts & Help | Target Override at `/linelead/production-performance` (URL only) |
| 6 QA | Unchanged full Quality menu | — |
| 7 Maintenance | Unchanged | — |
| 8 Executive | Dashboard, All Plants Summary, Production / Material / Machine Cost | — |

## Key rules
- Login resolves role from `user_roles` → `roles.code`; admin roles get permission `*` (`auth.service.ts`).
- Role routing: `DashboardDispatcher` in `App.jsx`.
- A batch can only ship once QA releases it.
- Line Lead "Dispatch Tech" creates a corrective work order (`POST /dashboards/linelead/downtime-logs/:id/dispatch`).
- Hidden menus still exist as routes; dashboard cards may deep-link to them.

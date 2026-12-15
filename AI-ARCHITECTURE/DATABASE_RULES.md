# Database Rules

- **Engine:** PostgreSQL. Local DB name in `backend/.env`: `maintenx-os` (`DATABASE_URL`).
- **ORM:** Drizzle (`drizzle-orm`, `drizzle-kit`). Schemas: `backend/src/db/schema/*.ts`. Relations: `backend/src/db/relations.ts`.
- **Connection:** `backend/src/config/database.ts` (`db`, `pool`). Import from `../../db/index.js` or `../../config/database.js`.

## Rules
1. Every operational query MUST filter by `tenant_id` taken from `request.user.tenantId` (set by `authenticate`), never from client headers.
2. Scope by `plant_id` where the table has it.
3. Use Drizzle query builder; avoid raw SQL string concatenation.
4. Schema changes go through an idempotent `backend/src/db/migrate-*.ts` (`CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`) and the matching `schema/*.ts`.
5. Do not run migrations or destructive scripts (`clean_*`, `pg_restore`) without explicit approval.
6. Passwords and signature PINs are stored only as bcrypt hashes.
7. `audit_logs` is the compliance trail — write via `logAuditTrail()` (`backend/src/middleware/auditContext.ts`).

## Key tables (by domain)
| Domain | Tables | Schema file |
|---|---|---|
| Tenancy | `tenants`, `plants`, `companies`, `subscriptions`, `tenant_modules` | `tenants.ts`, `billing.ts`, `masterAdmin.ts` |
| Identity | `users`, `roles`, `permissions`, `user_roles`, `role_permissions`, `user_invitations`, `approval_rules` | `users.ts` |
| Master data | `skus`, `product_families`, `boms`, `bom_items`, `routings`, `routing_steps`, `production_lines`, `work_centers`, `assets` | `masterData.ts` |
| Planning | `customer_orders`, `aps_schedules`, `mrp_requirements` | `planning.ts` |
| Production | `production_orders`, `batches`, `batch_steps`, `downtime_logs`, `shift_logs` | `production.ts` |
| Quality | `ccp_checks`, `qa_releases`, `quality_holds`, `deviations`, `capa_records` | `quality.ts` |
| Warehouse | `warehouses`, `location_bins`, `inventory_lots`, `inventory_transactions`, `shipment_orders` | `warehouse.ts` |
| Traceability | `lot_genealogies` | `traceability.ts` |
| Maintenance | `work_orders`, `pm_schedules`, `spare_parts` | `maintenance.ts` |
| Platform | `audit_logs`, `notifications` | `audit.ts`, `common.ts` |

## Core relationships
`tenants → plants → production_lines → assets → work_orders`
`skus → boms → bom_items`; `customer_orders → aps_schedules → production_orders → batches → batch_steps / ccp_checks → qa_releases`
`inventory_lots → inventory_transactions`; `lot_genealogies` links parent/child lots.

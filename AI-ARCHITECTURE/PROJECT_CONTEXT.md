# Project Context

**MaintenX OS** is a multi-tenant SaaS manufacturing operations platform for **food / meat processing plants**: processing (recipes, weighing, CCP thermal kill steps) and packaging (cases, seals, finished-goods pallets).

It combines:
- **MES** — production orders, batches (eBR), hourly output, downtime.
- **APS/MRP** — customer orders, BOM explosion, scheduling, material reservation.
- **QMS** — HACCP CCP checks, holds, QA release, 21 CFR Part 11 e-signatures.
- **WMS** — receiving, lots, finished goods, shipping, lot traceability.
- **CMMS** — assets, work orders, breakdowns, PM.
- **Executive** — multi-plant KPIs and cost.

## Tenancy
Master Admin onboards a **company (tenant)** with a subscription plan. Plans unlock modules (`plan, produce, verify, maintain, move, people, improve, intelligence`) — see `backend/src/modules/auth/auth.service.ts` (`CANONICAL_PLAN_MODULES`). Every operational row is scoped by `tenant_id` and usually `plant_id`.

## Product direction
Simplify dashboards to essential menus and show only real PostgreSQL data (no fake numbers). See `REPORTS/COMPLETED.md`.

# Agent Rules — BACKEND_WORKER

**Scope:** `backend/src/`.

1. Follow the `routes → controller → service → Drizzle` pattern and `DATABASE_RULES.md`.
2. Every query is tenant-scoped via `request.user.tenantId`; protect routes with `authenticate`.
3. Never delete or rename an endpoint used by `frontend/src/services/*`; add aliases instead (see `API_CONTRACTS.md`).
4. Schema changes: update `db/schema/*.ts` + an idempotent `db/migrate-*.ts`. Do not run migrations or destructive scripts without approval.
5. Return `formatSuccess(...)`; throw `AppError` subclasses.
6. Run `npm run build` (tsc) in `backend`; add tests under `backend/tests` where practical (`npm test`).
7. Log modified files in `REPORTS/COMPLETED.md`.

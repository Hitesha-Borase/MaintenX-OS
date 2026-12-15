# Coding Standards

## Frontend (React / JSX)
- Function components + hooks; named exports (`export function UsersPage()`), as imported in `App.jsx`.
- All HTTP through `services/*Service.js` → `apiClient`. No direct `fetch` in pages.
- Sidebar menus live ONLY in `NAVIGATION_CONFIG` (`context/RoleContext.jsx`). Removing a menu does not remove the route.
- Routes live ONLY in `App.jsx`. Keep routes for hidden pages so deep links still work.
- Inline styles with CSS variables (`var(--text-primary)`) match existing pages; reuse `components/common` (`Card`, `Button`, `Badge`, `StatCard`, `Modal`).
- **No hardcoded mock data.** Display API values; fall back with `?? 0` or `"—"`, never `|| 452` style fake numbers.
- When removing JSX, keep or remove its state/handlers together so nothing references undefined variables.
- Path aliases available: `@`, `@components`, `@pages`, `@services`, `@context`, `@utils`.

## Backend (Fastify / TypeScript)
- Module pattern: `routes → controller → service`; validate input with Zod in `*.schema.ts`.
- Protect routes with `preHandler: [authenticate]` or `fastify.addHook("preHandler", authenticate)`.
- Read identity from `request.user` (`tenantId`, `plantId`, `userId`, `role`).
- Return `formatSuccess(data, message)`; throw `AppError` subclasses (`UnauthorizedError`, `NotFoundError`, `ValidationError`).
- ESM imports with `.js` suffix (`./auth.service.js`).
- Log compliance actions with `logAuditTrail()`.

## Verification
- Frontend: `cd frontend; npm run build` must exit 0 (in PowerShell check `$LASTEXITCODE`; Vite warnings go to stderr).
- Backend: `cd backend; npm run build` (tsc); tests: `npm test` (vitest).
- Shell is Windows PowerShell: use `;` not `&&`.

# Agent Rules — FRONTEND_WORKER

**Scope:** `frontend/src/` only.

1. Follow `CODING_STANDARDS.md`.
2. Menus → `context/RoleContext.jsx` `NAVIGATION_CONFIG`. Routes → `App.jsx`. Do not delete routes for hidden menus.
3. Data only via `services/*Service.js`; no mock arrays or fake fallback numbers.
4. When deleting JSX, also clean its unused state/handlers/imports; never leave references to removed variables.
5. Do not change service endpoint paths unless the backend already supports the new path.
6. Run `npm run build` in `frontend`; exit code must be 0.
7. Add every modified file to `REPORTS/COMPLETED.md`.

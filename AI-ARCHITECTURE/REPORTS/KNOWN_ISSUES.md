# Known Issues

## Hidden (not deleted) menus — routes still reachable by URL
- **Admin:** User Invitations/Status/Activity, Permission Matrix, Role Mapping, Approval Permissions, Security, System Reports, Support, ERP/Barcode Integrations, Data Health; Organization: Companies, Departments, Work Centers; Master Data: Product Families, UOM, Packaging, Routings, Operations, Line Targets, Changeover Matrix, Sanitation & Allergens, Skills, Quality Specs, CCP Limits.
- **Warehouse:** WMS Operations, Purchasing & POs, Supplier Scorecards, Incoming Deliveries, Barcode/QR Scan, Packaging Materials, Locations (Warehouses, Bins/Racks, Staging, Transfers), Inventory Operations, Pick Lists (FEFO), Picking Execution, Pallets & Containers, Shipment Tracking, Reports.
- **Planner:** Demand, Forecast, MRP, APS/Scheduling groups, Planning Assistant.
- **Line Lead:** Setup & Cleaning, Operators & Shift, Line Output (still contains the Target Override flow).
- **Executive:** Budget vs Actual, Labour Cost, Scrap/Rework Cost, Cost Savings, Trends, Risks, Opportunities, AI Briefing, Reports.

## Open issues
1. **Flow gaps from hidden menus (decide before release):**
   - Planner: Customer Orders (`/planner/demand/customer-orders`) and Publish Schedule (`/planner/aps/publish`) have no sidebar link. Customer Orders is reachable only from the Planner Dashboard "Customer Orders" card.
   - Admin: Routings, Line Targets, Quality Specs and CCP Limits are hidden, but Planner/Line Lead/QA depend on them. They are reachable by URL only.
   - Admin: "Assets / Machines" points to `/master-data/machine-capability` (Machine Capability page). No separate admin asset page exists; the asset register is `/maintenance/assets`.
2. Admin dashboard: system health audit / latency UI was removed; `adminService.runHealthAudit()` and the backend endpoint still exist but nothing in the UI calls them.
3. Admin dashboard still has a 6th KPI card, "Pending approvals" (→ `/users`).
4. Executive pages: only `|| <number>` fallbacks were checked; `MultiPlantKPIs` shows static "Target: 85% / 98%" text descriptions.
5. Quality pages create client-side IDs with `Math.random` (`Deviations.jsx`, `NonConformance.jsx`, `QualityStatusPage.jsx`) and a fake "Verification Hash" in `ApprovedReleases.jsx`. Not changed, because these are payload values sent to the API.
6. `maintenance/Asset360.jsx` uses a default spare-part unit cost `|| 50` when creating a request.
7. `frontend/src/components/layout/Sidebar.jsx` keeps a hardcoded admin menu under `currentRole?.id === "admin_legacy"` (never active) that still lists Integrations/Data Health.
8. Warehouse Profile badges fall back to hardcoded `["Receiving Dock Lead", "LOT Inspector"]`; Quality Profile initials fall back to `"RT"`.
9. `backend/.env` holds real-looking DB password and default JWT secrets; AI provider is `mock`, Razorpay keys are placeholders, IoT simulator off.

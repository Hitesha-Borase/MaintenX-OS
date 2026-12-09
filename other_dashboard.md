# MaintenX-OS: Data Flow (Kaunsa Data Kahan Jaata Hai)

## 1. Organization (`System Admin -> 4. Organization`)
- **Companies**: Master Admin aur Finance/ERP me legal entity aur currency ke liye.
- **Plants**: Har dashboard (Planner, Plant Manager, Warehouse, QA, Maintenance) me facility filter aur plant selection ke liye.
- **Departments**: User Management (Create/Edit User), Skills & Qualifications, aur Operations me team/dept grouping ke liye.
- **Lines**: Planner (APS Capacity & Schedule), Line Lead, aur Operator dashboard me production run karne ke liye.
- **Work Centers**: Planner (machine load), Maintenance (asset/PM tracking), aur Operator dashboard me station tracking ke liye.

## 2. Users & Approvals (`System Admin -> 2. User Management & 3. Roles`)
- **Users**: Login karne par user apne role ke hisaab se apna dashboard (Planner, Line Lead, Operator, QA, Warehouse, Maintenance, Plant Manager) kholta hai.
- **Approval Permissions**: Planner (Schedule Publish), QA (Batch Release), aur Master Data (BOM/Routing approval) par sign-off ke liye.

## 3. Master Data (`System Admin -> 5. Master Data`)
- **Item / SKU Master**: Planner (Customer Orders, MRP, Production Orders), Warehouse (Inventory), aur QA (Inspections) me use hota hai.
- **Product Families**: SKU grouping aur Planner me changeover ke liye.
- **UOM**: BOM, Item Master, Warehouse, aur Planner me unit conversion (Kg, Cases, Pcs) ke liye.
- **Packaging**: BOM, Warehouse, aur Line Lead/Operator me box/pouch/label specs ke liye.
- **BOM / Recipes**: Planner (MRP material check), Warehouse (Material Issue), aur Operator ke liye.
- **Routings**: Planner (APS speed/line), Line Lead, aur Operator me step-by-step process ke liye.
- **Operations**: Routings aur Operator dashboard me standard steps aur time ke liye.
- **Line Targets**: Planner (APS capacity) aur Line Lead (Shift Target vs Actual) ke liye.
- **Changeover Matrix**: Planner (APS) me ek SKU se doosre SKU par switch karne ka time nikalne ke liye.
- **Sanitation / Allergens**: Planner (CIP washout blocks), QA, aur Line Lead ke liye.
- **Skills & Qualifications**: Line Lead (certified operator assign karne) ke liye.
- **Quality Checks**: QA aur Operator dashboard me pass/fail limits check karne ke liye.
- **Food Safety Limits**: QA aur Operator dashboard me critical food safety checks verify karne ke liye.

## 4. Floor Execution Flow
1. **Planner**: Customer Order banata hai -> MRP check karta hai -> Schedule Publish karta hai.
2. **Warehouse**: Published schedule ke hisaab se Material Issue karta hai.
3. **Line Lead / Operator**: Assigned Line par batch Start/Complete karta hai.
4. **QA**: Quality Specs check karke batch Release ya Hold karta hai.

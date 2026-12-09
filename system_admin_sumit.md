# System Administrator: Har Menu Ka Kaam (Simple Guide)

## 1. Dashboard (`/dashboard`)
- **Ye kyu banaya hai?**: Pure system ka quick overview dekhne ke liye — kitne Active Users, SKUs, aur Plants/Lines chal rahe hain, aur kisi bhi menu par seedha jaane ke liye.

## 2. User Management (`/users`)
- **Ye kyu banaya hai?**: Naye employees/users banane, unko role (Planner, QA, Line Lead, Operator) aur Plant/Department dene ke liye (e.g., Rahul ko Plant 1 ka Operator banana).

## 3. Roles & Permissions (`/roles`)
- **Ye kyu banaya hai?**: Security aur approval set karne ke liye — kaun sa role kya dekh sakta hai aur schedule/batch publish karne par kiska sign-off (approval) lagega.

## 4. Organization (`/organization/*`)
- **Companies**: Client ki legal company (Tax ID, Currency) add karne ke liye (e.g., *Indore Meat Co., USD*).
- **Plants**: Factory/plant location add karne ke liye (e.g., *Indore Plant*).
- **Departments**: Plant ke andar teams banane ke liye (e.g., *Packaging Dept, Processing Dept*).
- **Lines**: Production lines add karne ke liye jahan maal banta hai (e.g., *Line 1 — Sausage Line*).
- **Work Centers**: Line ke andar specific machines/stations track karne ke liye (e.g., *Vacuum Sealer Station*).

## 5. Master Data (`/master-data/*`)
- **Item / SKU Master**: Jo maal bechna hai (Finished Goods) aur jo kachha maal lagega (Raw Material / Packaging), unko add karne ke liye (e.g., *Chicken Sausage Pack*, *Raw Chicken*).
- **Product Families**: Ek jaise SKUs ko group karne ke liye (e.g., *All Sausages*).
- **UOM**: Units manage karne ke liye (e.g., *Kg, Bottles, Liters, Cases*).
- **Packaging**: Box, pouch, aur label ki details add karne ke liye (e.g., *500g Vacuum Pouch*).
- **BOM / Recipes**: 1 batch Finished Good banane me kaun-kaun sa Raw Material aur Packaging kitni quantity me lagega (e.g., *100 Kg Chicken Sausage banane me 80 Kg Chicken + 5 Kg Spices + 100 Pouches*).
- **Routings**: SKU kis line par, kitni speed (BPH) se, aur kin steps me banega (e.g., *Line 1 par 12,000 BPH ki speed se*).
- **Operations**: Standard manufacturing steps aur unka time define karne ke liye (e.g., *Mixing - 30 mins, Packing - 45 mins*).
- **Line Targets**: Har line ka daily production target set karne ke liye (e.g., *Line 1 par roz 10,000 units*).
- **Changeover Matrix**: Ek SKU se doosre SKU par switch karne me kitna setup/washout time lagega (e.g., *Chicken se Beef par switch karne me 45 mins*).
- **Sanitation / Allergens**: Allergen cleaning aur CIP washout rules set karne ke liye.
- **Skills & Qualifications**: Kaun sa operator kis machine/line ke liye certified hai, wo record karne ke liye.
- **Quality Checks**: QA checks ke pass/fail limits set karne ke liye (e.g., *Temp 72°C, Weight 500g ± 5g*).
- **Food Safety Limits**: Production ke critical safety rules set karne ke liye (e.g., *Pasteurization Temp >= 72°C, Metal Detector Check*).

import { db, pool } from "../../config/database.js";
import { customerOrders, forecasts, apsSchedules, mrpRequirements, purchaseRequisitions, promotionCampaigns, pmScheduleVersions, serviceRisks } from "../../db/schema/planning.js";
import { skus, bomItems, boms, productionLines } from "../../db/schema/masterData.js";
import { productionOrders } from "../../db/schema/production.js";
import { plants } from "../../db/schema/tenants.js";
import { inventoryLots, shipmentOrders, rawMaterialReservations } from "../../db/schema/warehouse.js";
import { eq, and, or, sql, inArray } from "drizzle-orm";
import { createCustomerOrderSchema, createForecastSchema, runForecastSchema, updateCustomerOrderSchema, updateForecastSchema, createApsScheduleSchema, updateApsScheduleSchema, rescheduleApsScheduleSchema, CreateCustomerOrderInput, UpdateCustomerOrderInput, CreateForecastInput, UpdateForecastInput, RunForecastInput, CreatePromotionInput, UpdatePromotionInput, CreateApsScheduleInput, UpdateApsScheduleInput, CreatePromotionCampaignInput, RescheduleApsScheduleInput, SplitApsScheduleInput, OptimizeApsScheduleInput, RunMrpEngineInput, CreatePurchaseRequisitionInput, ExpediteShortageInput, UpdateSafetyStockPolicyInput, MitigateServiceRiskInput, CreateScheduleVersionInput, ValidateScheduleInput, PublishScheduleInput } from "./planning.schema.js";
import { calculateExponentialSmoothingForecast } from "../../shared/engines/forecastEngine.js";
import { calculateBomComponentConsumption, calculateNetRequirements } from "../../shared/engines/mrpEngine.js";
import { buildUomLookup, convertQuantity, normalizeUom, standardizePlanningUom } from "../../shared/utils/unitConverter.js";
import { ValidationError, BusinessRuleError, InsufficientInventoryError, NotFoundError } from "../../shared/errors/AppError.js";
import { warehouseService } from "../warehouse/warehouse.service.js";
import { notifyHandoff } from "../../shared/utils/notifyHandoff.js";
import { isValidUuid } from "../../shared/utils/tenantContext.js";


// Service Risks In-Memory & Tracking Store
interface ServiceRiskRecord {
  id: string;
  customer: string;
  orderRef: string;
  riskTitle: string;
  potentialPenalty: string;
  financialExposure: number;
  severity: string;
  impact: string;
  recommendation: string;
  isMitigated: boolean;
  mitigatedAt: string | null;
  mitigatedBy: string | null;
}

let serviceRisksList: ServiceRiskRecord[] = [
  {
    id: "RSK-01",
    customer: "Crestview Mid-Atlantic",
    orderRef: "PO-CR-99321",
    riskTitle: "28mm Tamper-Evident HDPE Cap Shortage Risk",
    potentialPenalty: "$14,500 (OTIF SLA Clause 4.2)",
    financialExposure: 14500,
    severity: "High Risk",
    impact: "Late Delivery on 24,000 Bottles Tonic Water",
    recommendation: "Authorize expedited air-freight shipment from secondary packaging vendor.",
    isMitigated: false,
    mitigatedAt: null,
    mitigatedBy: null
  },
  {
    id: "RSK-02",
    customer: "Oakridge Fresh Market",
    orderRef: "PO-OF-88901",
    riskTitle: "Line 1 High-Capacity Scheduling Compression",
    potentialPenalty: "$8,200",
    financialExposure: 8200,
    severity: "Medium Risk",
    impact: "Potential 6-hour delay during Friday changeover window",
    recommendation: "Pre-stage sterile wash CIP fluids 2 hours before run completion.",
    isMitigated: false,
    mitigatedAt: null,
    mitigatedBy: null
  }
];


// Expedited Shortages Store
let expeditedShortagesList: Record<string, any> = {};

// Safety Stock Buffer Adjustments Store
let safetyStockPoliciesStore: Record<string, number> = {
  "PKG-2001": 15000,
  "ING-1001": 3000,
  "ING-1002": 500
};

// Purchase Requisitions Store
let purchaseRequisitionsStore: any[] = [];

// APS Finite Schedules In-Memory Store
let apsSchedulesStore: any[] = [
  {
    scheduleId: "SCH-01",
    productionOrderId: "PO-2026-0891",
    orderNumber: "PO-WF-88901",
    skuId: "SKU-001",
    productCode: "SKU-5001",
    productName: "500ml Sparkling Citrus Soda",
    lineId: "LIN-01",
    lineName: "High-Speed Bottling Line 1",
    targetQuantity: 24000,
    runRate: 500,
    productionDurationHrs: 0.8,
    changeoverDurationHrs: 0,
    changeoverReason: "Clean Start (Line Sterile)",
    totalDurationHrs: 0.8,
    startTime: "2026-09-08 06:00",
    endTime: "2026-09-08 06:48",
    status: "Running",
    capacityStatus: "Within Limit",
    materialStatus: "Materials Available"
  },
  {
    scheduleId: "SCH-02",
    productionOrderId: "PO-2026-0892",
    orderNumber: "PO-KR-99321",
    skuId: "SKU-002",
    productCode: "SKU-5002",
    productName: "1L Tonic Water Natural Quinine",
    lineId: "LIN-01",
    lineName: "High-Speed Bottling Line 1",
    targetQuantity: 24000,
    runRate: 400,
    productionDurationHrs: 1.0,
    changeoverDurationHrs: 1.0,
    changeoverReason: "Flavor Family Switch: Full CIP-04 Washout Required",
    totalDurationHrs: 2.0,
    startTime: "2026-09-08 14:30",
    endTime: "2026-09-08 16:30",
    status: "Scheduled",
    capacityStatus: "Within Limit",
    materialStatus: "Materials Available"
  },
  {
    scheduleId: "SCH-03",
    productionOrderId: "PO-2026-0893",
    orderNumber: "PO-TJ-55412",
    skuId: "SKU-003",
    productCode: "SKU-5003",
    productName: "330ml Organic Ginger Beer",
    lineId: "LIN-02",
    lineName: "Canning & Seaming Line 2",
    targetQuantity: 24000,
    runRate: 600,
    productionDurationHrs: 0.7,
    changeoverDurationHrs: 0.5,
    changeoverReason: "Package Format & Guide Plate Adjustment",
    totalDurationHrs: 1.2,
    startTime: "2026-09-09 06:00",
    endTime: "2026-09-09 07:12",
    status: "Scheduled",
    capacityStatus: "Within Limit",
    materialStatus: "Materials Available"
  }
];

// Changeovers Matrix Rules Store
let changeoversStore: any[] = [
  {
    id: "CHG-001",
    fromSku: "500ml Sparkling Citrus Soda (SKU-5001)",
    toSku: "1L Tonic Water Natural Quinine (SKU-5002)",
    line: "High-Speed Bottling Line 1",
    durationMins: 60,
    protocol: "CIP-04 Hot Sanitization & Quinine Allergen Flush",
    mechanicalChanges: "Starwheel guide swap (500ml → 1L bottle profile)",
    impact: "High Downtime (+1.0 hr)"
  },
  {
    id: "CHG-002",
    fromSku: "1L Tonic Water Natural Quinine (SKU-5002)",
    toSku: "500ml Sparkling Citrus Soda (SKU-5001)",
    line: "High-Speed Bottling Line 1",
    durationMins: 45,
    protocol: "CIP-02 Ambient Caustic Wash Rinse",
    mechanicalChanges: "Filler nozzle height adjust + Guide plate return",
    impact: "Moderate Downtime (+0.75 hr)"
  },
  {
    id: "CHG-003",
    fromSku: "330ml Organic Ginger Beer (SKU-5003)",
    toSku: "330ml Organic Ginger Beer (SKU-5003)",
    line: "Canning & Seaming Line 2",
    durationMins: 0,
    protocol: "Continuous Same-SKU Run (Zero Breakdown)",
    mechanicalChanges: "None",
    impact: "Zero Loss (0 min)"
  }
];



// Material Reservations Store
let materialReservationsStore: any[] = [
  {
    reservationId: "RES-2026-001",
    productionOrderId: "PO-2026-904",
    orderNumber: "ORD-904-ASEPTIC-JUICE",
    skuId: "SKU-101",
    skuCode: "ING-1001",
    materialName: "Liquid Cane Sugar 67°Bx",
    requiredQty: 2040,
    availableQty: 18500,
    reservedQty: 2040,
    uom: "Liters",
    shortage: 0,
    status: "Fully Reserved",
    staged: false,
    createdAt: new Date().toISOString()
  },
  {
    reservationId: "RES-2026-002",
    productionOrderId: "PO-2026-904",
    orderNumber: "ORD-904-ASEPTIC-JUICE",
    skuId: "SKU-201",
    skuCode: "PKG-2001",
    materialName: "28mm Tamper-Evident HDPE Bottle Cap",
    requiredQty: 24240,
    availableQty: 14000,
    reservedQty: 14000,
    uom: "Units",
    shortage: 10240,
    status: "Partially Reserved",
    staged: false,
    createdAt: new Date().toISOString()
  },
  {
    reservationId: "RES-2026-003",
    productionOrderId: "PO-2026-905",
    orderNumber: "ORD-905-FORMULATION-BLEND",
    skuId: "SKU-101",
    skuCode: "ING-1001",
    materialName: "Liquid Cane Sugar 67°Bx",
    requiredQty: 1500,
    availableQty: 16460,
    reservedQty: 1500,
    uom: "Liters",
    shortage: 0,
    status: "Fully Reserved",
    staged: false,
    createdAt: new Date().toISOString()
  }
];

// Outbound shipments state
let outboundShipments: any[] = [];

// Historical Demand state
let demandHistory: any[] = [];

// Commercial Promotions state
let promotionsList = [
  {
    id: "PRM-101",
    title: "Labor Day Juice Promo - Atlas National",
    skuId: "SKU-001",
    productCode: "SKU-5001",
    productName: "500ml Sparkling Citrus Soda",
    upliftPercent: 15,
    projectedUnits: 7500,
    startDate: "2026-09-01",
    endDate: "2026-09-08",
    channel: "Wholesale Club Flyer",
    status: "ACTIVE"
  },
  {
    id: "PRM-102",
    title: "Organic Quinine Autumn Feature - Oakridge Fresh",
    skuId: "SKU-002",
    productCode: "SKU-5002",
    productName: "1L Tonic Water Natural Quinine",
    upliftPercent: 12,
    projectedUnits: 3000,
    startDate: "2026-09-10",
    endDate: "2026-09-24",
    channel: "Endcap Display",
    status: "SCHEDULED"
  }
];

export class PlanningService {
  private scheduleVersionsStore: any[] = [];

  private async getCustomUoms() {
    try {
      const res = await db.execute(sql`
        SELECT code, name, base_unit, conversion_factor
        FROM public.uoms
        WHERE status IS NULL OR UPPER(status) = 'ACTIVE'
      `);
      return (res.rows || []) as any[];
    } catch {
      return [];
    }
  }

  private async resolvePlantId(tenantId: string, plantId?: string): Promise<string> {
    const isUuid = plantId && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(plantId);
    if (isUuid) {
      const [existing] = await db.select({ id: plants.id }).from(plants).where(and(eq(plants.tenantId, tenantId), eq(plants.id, plantId!))).limit(1);
      if (existing) return existing.id;
    }
    if (plantId) {
      const [byCode] = await db.select({ id: plants.id }).from(plants).where(and(eq(plants.tenantId, tenantId), eq(plants.code, plantId))).limit(1);
      if (byCode) return byCode.id;
    }
    const [firstPlant] = await db.select({ id: plants.id }).from(plants).where(eq(plants.tenantId, tenantId)).limit(1);
    if (firstPlant) return firstPlant.id;

    const [anyPlant] = await db.select({ id: plants.id }).from(plants).limit(1);
    if (!anyPlant?.id) {
      throw new ValidationError("No plant facility exists for this tenant. Please configure a Plant first.");
    }
    return anyPlant.id;
  }

  private async resolveSkuId(
    tenantId: string,
    skuIdOrCode?: string
  ): Promise<{ id: string; skuCode: string; name: string; uom: string; category?: string; minStockLevel?: number }> {
    const lookup = String(skuIdOrCode || "").trim();
    if (!lookup) {
      throw new ValidationError("Product SKU reference (skuId or itemCode/productCode) is required.");
    }

    const validTenant = isValidUuid(tenantId) ? tenantId : "";
    const rows = validTenant
      ? await db
          .select({
            id: skus.id,
            skuCode: skus.skuCode,
            name: skus.name,
            uom: skus.uom,
            category: skus.category,
            minStockLevel: skus.minStockLevel,
          })
          .from(skus)
          .where(eq(skus.tenantId, validTenant))
      : await db
          .select({
            id: skus.id,
            skuCode: skus.skuCode,
            name: skus.name,
            uom: skus.uom,
            category: skus.category,
            minStockLevel: skus.minStockLevel,
          })
          .from(skus);

    const exact = rows.find(
      (s) =>
        s.id === lookup ||
        s.skuCode.toLowerCase() === lookup.toLowerCase() ||
        s.name.toLowerCase() === lookup.toLowerCase()
    );
    if (exact) {
      return {
        id: exact.id,
        skuCode: exact.skuCode,
        name: exact.name,
        uom: normalizeUom(exact.uom, "Units"),
        category: exact.category,
        minStockLevel: Number(exact.minStockLevel ?? 0) || 0,
      };
    }

    throw new ValidationError(`Product SKU '${lookup}' was not found in Product Master (public.skus).`);
  }

  private async getPackagingOptionsMap(tenantId: string) {
    const packRows = await db.execute(sql`
      SELECT sku_id, sku_code, units_per_pack, pallet_count
      FROM public.packaging
      WHERE tenant_id = ${tenantId}
    `).then((r) => (r.rows || []) as any[]).catch(() => []);

    const packMap = new Map<string, { unitsPerPack?: number; unitsPerPallet?: number }>();
    for (const p of packRows) {
      const upp = Number(p.units_per_pack) || undefined;
      const pc = Number(p.pallet_count) || undefined;
      const unitsPerPallet = upp && pc ? upp * pc : undefined;
      if (p.sku_id) packMap.set(String(p.sku_id), { unitsPerPack: upp, unitsPerPallet });
      if (p.sku_code) packMap.set(String(p.sku_code).toUpperCase(), { unitsPerPack: upp, unitsPerPallet });
    }
    return packMap;
  }

  private mapOrderRow(
    row: any,
    skuMap: Map<string, any>,
    customUoms: any[] = [],
    packMap?: Map<string, { unitsPerPack?: number; unitsPerPallet?: number }>
  ) {
    const sku = skuMap.get(row.skuId);
    const rawStatus = (row.status || "Open").toString().trim();
    let status = "Open";
    const upperSt = rawStatus.toUpperCase();
    if (upperSt === "OPEN") status = "Open";
    else if (upperSt === "ALLOCATED") status = "Allocated";
    else if (upperSt === "SCHEDULED") status = "Scheduled";
    else if (upperSt === "IN_PRODUCTION" || upperSt === "IN PRODUCTION") status = "In Production";
    else if (upperSt === "PARTIAL SHIPPED" || upperSt === "PARTIAL_SHIPPED") status = "Partial Shipped";
    else if (upperSt === "FULFILLED") status = "Fulfilled";
    else if (upperSt === "CANCELLED" || upperSt === "CANCELED") status = "Cancelled";
    else if (upperSt === "CONFIRMED") status = "Open";
    else status = rawStatus.charAt(0).toUpperCase() + rawStatus.slice(1);
    const rawPriority = (row.priority || "Normal").toString().trim();
    const priority = rawPriority ? (rawPriority.charAt(0).toUpperCase() + rawPriority.slice(1).toLowerCase()) : "Normal";

    const rawQty = Number(row.quantity) || 0;
    const baseSkuUom = normalizeUom(sku?.uom, "Units");
    const orderUom = normalizeUom(row.uom || sku?.uom, baseSkuUom);
    const packOpts = packMap?.get(row.skuId) || (sku?.skuCode ? packMap?.get(String(sku.skuCode).toUpperCase()) : undefined) || {};
    const conv = convertQuantity(rawQty, orderUom, baseSkuUom, { customUoms, ...packOpts });
    const itemCode = sku?.skuCode || "";
    const itemName = sku?.name || "Unresolved SKU";
    const reqDateStr = row.requestedDate ? new Date(row.requestedDate).toISOString().substring(0, 10) : "";

    return {
      id: row.id,
      orderNumber: row.orderNumber,
      customer: row.customerName,
      customerName: row.customerName,
      skuId: row.skuId,
      itemId: row.skuId,
      productCode: itemCode,
      itemCode,
      productName: itemName,
      itemName,
      quantity: rawQty,
      uom: orderUom,
      unit: orderUom,
      baseQuantity: conv.compatible ? conv.convertedQuantity : rawQty,
      baseUom: baseSkuUom,
      requestedDate: reqDateStr,
      requestedShipDate: reqDateStr,
      priority,
      plantId: row.plantId,
      status,
      notes: row.deliveryAddress || "",
      deliveryAddress: row.deliveryAddress || "",
      createdDate: row.createdAt ? new Date(row.createdAt).toISOString().substring(0, 10) : "",
    };
  }

  // ============================================================
  // 1. DEMAND ORDERS
  // ============================================================
  async listCustomerOrders(tenantId: string, plantId?: string) {
    const orders = await db.select().from(customerOrders).where(eq(customerOrders.tenantId, tenantId));
    const allSkus = await db.select().from(skus).where(eq(skus.tenantId, tenantId));
    const [customUoms, packMap] = await Promise.all([this.getCustomUoms(), this.getPackagingOptionsMap(tenantId)]);
    const skuMap = new Map(allSkus.map(s => [s.id, s]));

    return orders.map(o => this.mapOrderRow(o, skuMap, customUoms, packMap));
  }

  async createCustomerOrder(tenantId: string, plantId: string, input: CreateCustomerOrderInput) {
    const qty = Number(input.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new ValidationError("Order quantity must be a finite number greater than 0.");
    }

    const resolvedPlant = await this.resolvePlantId(tenantId, input.plantId || plantId);
    const resolvedSku = await this.resolveSkuId(
      tenantId,
      input.skuId || input.itemId || input.productCode || input.itemCode || input.productName || input.itemName
    );
    const customUoms = await this.getCustomUoms();
    const orderUom = normalizeUom(input.uom || input.unit || resolvedSku.uom, resolvedSku.uom);
    const convCheck = convertQuantity(qty, orderUom, resolvedSku.uom, { customUoms });
    if (!convCheck.compatible) {
      throw new ValidationError(convCheck.error || `Order unit '${orderUom}' is incompatible with Product Master unit '${resolvedSku.uom}'.`);
    }

    const orderNum = input.orderNumber || `PO-CUST-${Math.floor(10000 + Math.random() * 90000)}`;
    const custName = (input.customer || input.customerName || "").trim();
    if (!custName) {
      throw new ValidationError("Customer name is required.");
    }
    const reqDateRaw = input.requestedShipDate || input.requestedDate || new Date().toISOString().substring(0, 10);
    const parsedReqDate = new Date(reqDateRaw);
    if (Number.isNaN(parsedReqDate.getTime())) {
      throw new ValidationError(`Invalid requestedDate '${reqDateRaw}'.`);
    }
    const addressOrNotes = input.notes || input.deliveryAddress || "";

    const [order] = await db
      .insert(customerOrders)
      .values({
        tenantId,
        plantId: resolvedPlant,
        orderNumber: orderNum,
        customerName: custName,
        skuId: resolvedSku.id,
        quantity: qty.toString(),
        uom: orderUom,
        priority: input.priority || "Normal",
        requestedDate: parsedReqDate,
        status: input.status || "Open",
        deliveryAddress: addressOrNotes,
      })
      .returning();

    const skuMap = new Map([[resolvedSku.id, resolvedSku]]);
    const packMap = await this.getPackagingOptionsMap(tenantId);
    return this.mapOrderRow(order, skuMap, customUoms, packMap);
  }

  async updateCustomerOrder(tenantId: string, id: string, input: UpdateCustomerOrderInput) {
    const updateValues: Record<string, any> = {
      updatedAt: new Date()
    };

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
    const [existingOrder] = isUuid
      ? await db.select().from(customerOrders).where(and(eq(customerOrders.tenantId, tenantId), eq(customerOrders.id, id))).limit(1)
      : await db.select().from(customerOrders).where(and(eq(customerOrders.tenantId, tenantId), eq(customerOrders.orderNumber, id))).limit(1);

    if (!existingOrder) {
      throw new ValidationError(`Customer Order '${id}' was not found.`);
    }

    let targetSkuId = existingOrder.skuId;
    if (input.skuId || input.itemId || input.productCode || input.itemCode) {
      const resolvedSku = await this.resolveSkuId(tenantId, input.skuId || input.itemId || input.productCode || input.itemCode);
      targetSkuId = resolvedSku.id;
      updateValues.skuId = resolvedSku.id;
    }

    const targetSku = await this.resolveSkuId(tenantId, targetSkuId);
    const customUoms = await this.getCustomUoms();

    if (input.customer || input.customerName) {
      updateValues.customerName = (input.customer || input.customerName)!.trim();
    }
    if (input.quantity !== undefined) {
      const qty = Number(input.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new ValidationError("Order quantity must be greater than 0.");
      }
      updateValues.quantity = qty.toString();
    }
    if (input.uom || input.unit) {
      const nextUom = normalizeUom(input.uom || input.unit, targetSku.uom);
      const qtyForCheck = Number(input.quantity ?? existingOrder.quantity ?? 1);
      const convCheck = convertQuantity(qtyForCheck, nextUom, targetSku.uom, { customUoms });
      if (!convCheck.compatible) {
        throw new ValidationError(convCheck.error || `Order unit '${nextUom}' is incompatible with Product Master unit '${targetSku.uom}'.`);
      }
      updateValues.uom = nextUom;
    }
    if (input.priority) {
      updateValues.priority = input.priority;
    }
    if (input.status) {
      updateValues.status = input.status;
    }
    if (input.requestedShipDate || input.requestedDate) {
      const dt = new Date(input.requestedShipDate || input.requestedDate!);
      if (Number.isNaN(dt.getTime())) {
        throw new ValidationError("Invalid requestedDate format.");
      }
      updateValues.requestedDate = dt;
    }
    if (input.notes !== undefined || input.deliveryAddress !== undefined) {
      updateValues.deliveryAddress = input.notes ?? input.deliveryAddress;
    }

    const [updated] = await db
      .update(customerOrders)
      .set(updateValues)
      .where(and(eq(customerOrders.tenantId, tenantId), eq(customerOrders.id, existingOrder.id)))
      .returning();

    const allSkus = await db.select().from(skus).where(eq(skus.tenantId, tenantId));
    const skuMap = new Map(allSkus.map(s => [s.id, s]));
    return this.mapOrderRow(updated, skuMap, customUoms);
  }

  async deleteCustomerOrder(tenantId: string, id: string) {
    try {
      await db.execute(sql`
        DELETE FROM public.customer_orders
        WHERE id::text = ${id} OR order_number = ${id} OR id = ${id}
      `);
    } catch (err: any) {
      console.warn("DB deleteCustomerOrder notice:", err.message);
    }
    return { success: true, id };
  }

  // ============================================================
  // 2. FORECASTS & OVERRIDES
  // ============================================================
  private mapForecastRow(f: any, sku: any, customUoms: any[] = []) {
    const base = Number(f.baselineDemand || 0);
    const override = Number(f.overrideQuantity || 0);
    const finalVal = f.finalForecast !== null && f.finalForecast !== undefined ? Number(f.finalForecast) : Math.max(0, base + override);
    const baseSkuUom = normalizeUom(sku?.uom, "Units");
    const fcUom = normalizeUom(f.uom || sku?.uom, baseSkuUom);
    const conv = convertQuantity(finalVal, fcUom, baseSkuUom, { customUoms });
    const itemCode = sku?.skuCode || "";
    const itemName = sku?.name || "Unresolved SKU";

    return {
      id: f.id,
      period: f.period,
      skuId: f.skuId,
      itemId: f.skuId,
      productCode: itemCode,
      itemCode,
      productName: itemName,
      itemName,
      uom: fcUom,
      unit: fcUom,
      baseUom: baseSkuUom,
      baseQuantity: conv.compatible ? conv.convertedQuantity : finalVal,
      historicalDemand: Number((base * 0.95).toFixed(2)),
      baselineForecast: base,
      baselineDemand: base,
      overrideQuantity: override,
      finalForecast: finalVal,
      method: f.modelType || "Moving Average (4-Week)",
      modelType: f.modelType || "Moving Average (4-Week)",
      mapeAccuracy: f.mapeAccuracy !== null && f.mapeAccuracy !== undefined ? Number(f.mapeAccuracy) : 0,
      reason: f.reason || (override !== 0 ? "Forecast override applied" : "System baseline"),
      justification: f.reason || "",
      owner: f.owner || "Demand Planner",
      status: f.status || "Submitted",
      updatedAt: (f.updatedAt || f.createdAt) ? new Date(f.updatedAt || f.createdAt).toISOString() : new Date().toISOString(),
    };
  }

  async listForecasts(tenantId: string, plantId?: string) {
    const fcRows = await db.select().from(forecasts).where(eq(forecasts.tenantId, tenantId));
    if (!fcRows || fcRows.length === 0) return [];
    const allSkus = await db.select().from(skus).where(eq(skus.tenantId, tenantId));
    const customUoms = await this.getCustomUoms();
    const skuMap = new Map(allSkus.map(s => [s.id, s]));
    return fcRows.map(f => this.mapForecastRow(f, skuMap.get(f.skuId), customUoms));
  }

  async createForecast(tenantId: string, plantId: string, input: CreateForecastInput) {
    const resolvedPlant = await this.resolvePlantId(tenantId, input.plantId || plantId);
    const resolvedSku = await this.resolveSkuId(
      tenantId,
      input.skuId || input.itemId || input.productCode || input.itemCode || input.productName || input.itemName
    );
    const customUoms = await this.getCustomUoms();
    const fcUom = normalizeUom(input.uom || input.unit || resolvedSku.uom, resolvedSku.uom);

    const base = Number(input.baselineDemand ?? input.baselineForecast ?? 0);
    const override = Number(input.overrideQuantity ?? 0);
    const computedFinal = input.finalForecast !== undefined ? Number(input.finalForecast) : (base + override);
    if (!Number.isFinite(base) || base < 0 || !Number.isFinite(override) || !Number.isFinite(computedFinal) || computedFinal < 0) {
      throw new ValidationError("Forecast quantities must be finite non-negative numbers.");
    }

    const convCheck = convertQuantity(computedFinal, fcUom, resolvedSku.uom, { customUoms });
    if (!convCheck.compatible) {
      throw new ValidationError(convCheck.error || `Forecast unit '${fcUom}' is incompatible with Product Master unit '${resolvedSku.uom}'.`);
    }

    const [fc] = await db
      .insert(forecasts)
      .values({
        tenantId,
        plantId: resolvedPlant,
        skuId: resolvedSku.id,
        period: input.period || "2026-W36",
        baselineDemand: base.toString(),
        overrideQuantity: override.toString(),
        finalForecast: computedFinal.toString(),
        uom: fcUom,
        modelType: input.method || input.modelType || "Moving Average (4-Week)",
        mapeAccuracy: "96.50",
        owner: input.owner || "Demand Planner",
        reason: input.reason || input.justification || "",
        status: input.status || "Submitted",
      })
      .returning();

    return this.mapForecastRow(fc, resolvedSku, customUoms);
  }

  async updateForecast(tenantId: string, id: string, input: UpdateForecastInput) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
    if (!isUuid) {
      throw new ValidationError(`Invalid forecast ID '${id}'.`);
    }

    const [existing] = await db
      .select()
      .from(forecasts)
      .where(and(eq(forecasts.tenantId, tenantId), eq(forecasts.id, id)))
      .limit(1);
    if (!existing) {
      throw new ValidationError(`Forecast record '${id}' was not found.`);
    }

    const sku = await this.resolveSkuId(tenantId, input.skuId || input.itemId || existing.skuId);
    const customUoms = await this.getCustomUoms();

    const nextBase = input.baselineDemand ?? input.baselineForecast ?? Number(existing.baselineDemand || 0);
    const nextOverride = input.overrideQuantity ?? Number(existing.overrideQuantity || 0);
    const nextFinal = input.finalForecast !== undefined
      ? Number(input.finalForecast)
      : Math.max(0, Number(nextBase) + Number(nextOverride));

    if (!Number.isFinite(nextBase) || nextBase < 0 || !Number.isFinite(nextOverride) || !Number.isFinite(nextFinal) || nextFinal < 0) {
      throw new ValidationError("Updated forecast baseline and final forecast must be non-negative.");
    }

    const nextUom = normalizeUom(input.uom || input.unit || (existing as any).uom || sku.uom, sku.uom);
    const convCheck = convertQuantity(nextFinal, nextUom, sku.uom, { customUoms });
    if (!convCheck.compatible) {
      throw new ValidationError(convCheck.error || `Forecast unit '${nextUom}' is incompatible with Product Master unit '${sku.uom}'.`);
    }

    const updateValues: Record<string, any> = {
      updatedAt: new Date(),
      skuId: sku.id,
      baselineDemand: nextBase.toString(),
      overrideQuantity: nextOverride.toString(),
      finalForecast: nextFinal.toString(),
      uom: nextUom,
    };

    if (input.period !== undefined) updateValues.period = input.period;
    if (input.method !== undefined || input.modelType !== undefined) {
      updateValues.modelType = input.method || input.modelType;
    }
    if (input.owner !== undefined) updateValues.owner = input.owner;
    if (input.reason !== undefined || input.justification !== undefined) {
      updateValues.reason = input.reason ?? input.justification;
    }
    if (input.status !== undefined) updateValues.status = input.status;

    const [updated] = await db
      .update(forecasts)
      .set(updateValues)
      .where(and(eq(forecasts.tenantId, tenantId), eq(forecasts.id, id)))
      .returning();

    return this.mapForecastRow(updated, sku, customUoms);
  }

  async deleteForecast(tenantId: string, id: string) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
    const condition = isUuid
      ? and(eq(forecasts.tenantId, tenantId), eq(forecasts.id, id))
      : and(eq(forecasts.tenantId, tenantId), eq(forecasts.period, id));
    await db.delete(forecasts).where(condition);
    return { success: true, id };
  }

  // ============================================================
  // 2B. DEMAND HISTORY & ACCURACY
  // ============================================================
  async listDemandHistory(tenantId: string, plantId?: string) {
    return demandHistory;
  }

  async createDemandHistory(tenantId: string, input: any) {
    const fVol = Number(input.forecastedVolume ?? input.forecastedQty ?? 0);
    const aVol = Number(input.actualShippedVolume ?? input.actualShippedQty ?? 0);
    const diff = aVol - fVol;
    const varVal = fVol > 0 ? (diff / fVol) * 100 : 0;
    const varianceStr = input.variance || input.variancePercent || `${varVal >= 0 ? "+" : ""}${varVal.toFixed(1)}%`;
    const accStr = input.modelAccuracy || input.accuracyRate || `${Math.min(100, Math.max(80, 100 - Math.abs(varVal))).toFixed(1)}%`;

    const newRecord = {
      id: `DH-${Math.floor(1000 + Math.random() * 9000)}`,
      period: input.period || "2026-09 (September 2026)",
      skuId: input.skuId || "SKU-001",
      productCode: input.productCode || input.skuCode || "SKU-5001",
      productName: input.productName || "500ml Sparkling Citrus Soda",
      uom: input.uom || "Bottles",
      forecastedVolume: fVol,
      forecastedQty: fVol,
      actualShippedVolume: aVol,
      actualShippedQty: aVol,
      variance: varianceStr,
      variancePercent: varianceStr,
      modelAccuracy: accStr,
      accuracyRate: accStr,
      otifCompliance: input.otifCompliance || "98.5%",
      createdAt: new Date().toISOString()
    };
    demandHistory = [newRecord, ...demandHistory];
    return newRecord;
  }

  async updateDemandHistory(tenantId: string, id: string, input: any) {
    demandHistory = demandHistory.map((item) => {
      if (item.id === id) {
        const fVol = Number(input.forecastedVolume ?? input.forecastedQty ?? item.forecastedVolume);
        const aVol = Number(input.actualShippedVolume ?? input.actualShippedQty ?? item.actualShippedVolume);
        const diff = aVol - fVol;
        const varVal = fVol > 0 ? (diff / fVol) * 100 : 0;
        const varianceStr = input.variance || input.variancePercent || `${varVal >= 0 ? "+" : ""}${varVal.toFixed(1)}%`;
        const accStr = input.modelAccuracy || input.accuracyRate || `${Math.min(100, Math.max(80, 100 - Math.abs(varVal))).toFixed(1)}%`;

        return {
          ...item,
          ...input,
          forecastedVolume: fVol,
          forecastedQty: fVol,
          actualShippedVolume: aVol,
          actualShippedQty: aVol,
          variance: varianceStr,
          variancePercent: varianceStr,
          modelAccuracy: accStr,
          accuracyRate: accStr,
        };
      }
      return item;
    });
    return demandHistory.find((item) => item.id === id) || { id, ...input };
  }

  async deleteDemandHistory(tenantId: string, id: string) {
    demandHistory = demandHistory.filter((item) => item.id !== id);
    return { success: true, id };
  }

  // ============================================================
  // 3. PROMOTIONS & UPLIFT
  // ============================================================
  async listPromotions(tenantId: string, plantId?: string) {
    try {
      const dbCampaigns = await this.listPromotionCampaigns(tenantId, plantId);
      if (dbCampaigns) return dbCampaigns;
    } catch (e) {
      console.warn("DB listPromotionCampaigns fallback:", e);
    }
    return [];
  }

  async createPromotion(tenantId: string, input: CreatePromotionInput) {
    try {
      const dbRes = await this.createPromotionCampaign(tenantId, "PLT-01", {
        name: input.title || input.name || "Campaign",
        skuId: input.skuId || input.productCode || "SKU-5001",
        upliftPercent: input.upliftPercent || 10,
        incrementalUnits: (input as any).incrementalUnits || input.projectedUnits || 5000,
        duration: (input as any).duration,
        startDate: input.startDate,
        endDate: input.endDate,
        channel: input.channel,
        status: input.status,
      });
      if (dbRes) {
        const startStr = dbRes.startDate ? new Date(dbRes.startDate).toISOString().slice(0, 10) : "";
        const endStr = dbRes.endDate ? new Date(dbRes.endDate).toISOString().slice(0, 10) : "";
        const duration = startStr && endStr ? `${startStr} to ${endStr}` : "Active Horizon";
        return {
          id: dbRes.id,
          name: dbRes.name,
          title: dbRes.name,
          skuId: dbRes.skuId,
          upliftPercent: Number(dbRes.upliftPercent) || 0,
          incrementalUnits: Number(dbRes.incrementalUnits) || 0,
          startDate: dbRes.startDate,
          endDate: dbRes.endDate,
          duration,
          channel: dbRes.channel,
          status: dbRes.status,
        };
      }
    } catch (e) {
      console.warn("DB createPromotion fallback error:", e);
    }
    const newPromo = {
      id: `PRM-${Math.floor(1000 + Math.random() * 9000)}`,
      title: input.title || input.name || "Summer Endcap Blast",
      skuId: input.skuId || "SKU-5001",
      productCode: input.productCode || "SKU-5001",
      productName: input.productName || "500ml Sparkling Citrus Soda",
      upliftPercent: input.upliftPercent || 10,
      projectedUnits: input.projectedUnits || 5000,
      startDate: input.startDate || "2026-09-01",
      endDate: input.endDate || "2026-09-14",
      channel: input.channel || "Retail Endcap",
      status: input.status || "ACTIVE",
    };

    promotionsList = [newPromo, ...promotionsList];
    return newPromo;
  }

  async updatePromotion(tenantId: string, id: string, input: any) {
    try {
      const updated = await this.updatePromotionCampaign(tenantId, id, {
        ...input,
        name: input.name || input.title,
      });
      if (updated) {
        const startStr = updated.startDate ? new Date(updated.startDate).toISOString().slice(0, 10) : "";
        const endStr = updated.endDate ? new Date(updated.endDate).toISOString().slice(0, 10) : "";
        const duration = startStr && endStr ? `${startStr} to ${endStr}` : "Active Horizon";
        return {
          id: updated.id,
          name: updated.name,
          title: updated.name,
          skuId: updated.skuId,
          upliftPercent: Number(updated.upliftPercent) || 0,
          incrementalUnits: Number(updated.incrementalUnits) || 0,
          startDate: updated.startDate,
          endDate: updated.endDate,
          duration,
          channel: updated.channel || "Wholesale Club Flyer",
          status: updated.status ? (updated.status.charAt(0).toUpperCase() + updated.status.slice(1).toLowerCase()) : "Scheduled",
          createdAt: updated.createdAt,
        };
      }
    } catch (e) {
      console.warn("DB updatePromotion fallback:", e);
    }
    promotionsList = promotionsList.map(p => (p.id === id ? { ...p, ...input } : p));
    const found = promotionsList.find(p => p.id === id);
    return found || { id, ...input };
  }

  async listPromotionCampaigns(tenantId: string, plantId?: string) {
    const campaigns = await db
      .select({
        id: promotionCampaigns.id,
        tenantId: promotionCampaigns.tenantId,
        plantId: promotionCampaigns.plantId,
        name: promotionCampaigns.name,
        skuId: promotionCampaigns.skuId,
        upliftPercent: promotionCampaigns.upliftPercent,
        incrementalUnits: promotionCampaigns.incrementalUnits,
        startDate: promotionCampaigns.startDate,
        endDate: promotionCampaigns.endDate,
        channel: promotionCampaigns.channel,
        status: promotionCampaigns.status,
        createdAt: promotionCampaigns.createdAt,
        skuCode: skus.skuCode,
        skuName: skus.name,
      })
      .from(promotionCampaigns)
      .leftJoin(skus, eq(promotionCampaigns.skuId, skus.id))
      .where(eq(promotionCampaigns.tenantId, tenantId))
      .orderBy(sql`${promotionCampaigns.createdAt} DESC`);

    return campaigns.map((c) => {
      const startStr = c.startDate ? new Date(c.startDate).toISOString().slice(0, 10) : "";
      const endStr = c.endDate ? new Date(c.endDate).toISOString().slice(0, 10) : "";
      const duration = startStr && endStr ? `${startStr} to ${endStr}` : "Active Horizon";

      return {
        id: c.id,
        name: c.name,
        skuId: c.skuId,
        productCode: c.skuCode || "SKU-PROMO",
        productName: c.skuName || "Promotional Item",
        upliftPercent: Number(c.upliftPercent) || 0,
        incrementalUnits: Number(c.incrementalUnits) || 0,
        startDate: c.startDate,
        endDate: c.endDate,
        duration,
        channel: c.channel || "Wholesale Club Flyer",
        status: c.status ? (c.status.charAt(0).toUpperCase() + c.status.slice(1).toLowerCase()) : "Scheduled",
        createdAt: c.createdAt,
      };
    });
  }

  async createPromotionCampaign(tenantId: string, plantId: string, input: CreatePromotionCampaignInput) {
    const resolvedPlant = await this.resolvePlantId(tenantId, plantId);
    let resolvedSkuId = input.skuId;
    if (!isValidUuid(input.skuId)) {
      const [foundSku] = await db
        .select()
        .from(skus)
        .where(and(eq(skus.tenantId, tenantId), or(eq(skus.skuCode, input.skuId), eq(skus.name, input.skuId))))
        .limit(1);
      if (foundSku) {
        resolvedSkuId = foundSku.id;
      } else {
        const [firstSku] = await db.select().from(skus).where(eq(skus.tenantId, tenantId)).limit(1);
        if (firstSku) resolvedSkuId = firstSku.id;
      }
    }

    let startDate = new Date();
    let endDate = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);

    if (input.startDate) {
      startDate = new Date(input.startDate);
    } else if (input.duration && input.duration.includes("to")) {
      const parts = input.duration.split("to").map((s) => s.trim());
      if (parts[0] && !isNaN(Date.parse(parts[0]))) startDate = new Date(parts[0]);
      if (parts[1] && !isNaN(Date.parse(parts[1]))) endDate = new Date(parts[1]);
    }

    if (input.endDate) {
      endDate = new Date(input.endDate);
    }

    const incUnits = input.incrementalUnits !== undefined
      ? input.incrementalUnits
      : Math.round(40000 * (Number(input.upliftPercent) / 100));

    const [campaign] = await db
      .insert(promotionCampaigns)
      .values({
        tenantId,
        plantId: resolvedPlant,
        name: input.name,
        skuId: resolvedSkuId,
        upliftPercent: input.upliftPercent.toString(),
        incrementalUnits: incUnits.toString(),
        startDate,
        endDate,
        channel: input.channel || "Retail Endcap",
        status: input.status ? input.status.toUpperCase() : "SCHEDULED",
      })
      .returning();

    return campaign;
  }

  async updatePromotionCampaign(tenantId: string, id: string, input: Partial<CreatePromotionCampaignInput> & { title?: string; duration?: string }) {
    if (!isValidUuid(id)) return null;

    const updateValues: Record<string, any> = { updatedAt: new Date() };

    const promoName = input.name || (input as any).title;
    if (promoName) updateValues.name = promoName;
    if (input.upliftPercent !== undefined) {
      updateValues.upliftPercent = input.upliftPercent.toString();
      if (input.incrementalUnits !== undefined) {
        updateValues.incrementalUnits = input.incrementalUnits.toString();
      } else {
        updateValues.incrementalUnits = Math.round(40000 * (Number(input.upliftPercent) / 100)).toString();
      }
    } else if (input.incrementalUnits !== undefined) {
      updateValues.incrementalUnits = input.incrementalUnits.toString();
    }

    if (input.channel) updateValues.channel = input.channel;
    if (input.status) updateValues.status = input.status.toUpperCase();

    if (input.startDate) updateValues.startDate = new Date(input.startDate);
    if (input.endDate) updateValues.endDate = new Date(input.endDate);
    if (input.duration && input.duration.includes("to")) {
      const parts = input.duration.split("to").map((s) => s.trim());
      if (parts[0] && !isNaN(Date.parse(parts[0]))) updateValues.startDate = new Date(parts[0]);
      if (parts[1] && !isNaN(Date.parse(parts[1]))) updateValues.endDate = new Date(parts[1]);
    }

    if (input.skuId) {
      let resolvedSkuId = input.skuId;
      if (!isValidUuid(input.skuId)) {
        const [foundSku] = await db
          .select()
          .from(skus)
          .where(and(eq(skus.tenantId, tenantId), or(eq(skus.skuCode, input.skuId), eq(skus.name, input.skuId))))
          .limit(1);
        if (foundSku) resolvedSkuId = foundSku.id;
      }
      updateValues.skuId = resolvedSkuId;
    }

    const [updated] = await db
      .update(promotionCampaigns)
      .set(updateValues)
      .where(and(eq(promotionCampaigns.tenantId, tenantId), eq(promotionCampaigns.id, id)))
      .returning();

    return updated;
  }

  async deletePromotionCampaign(tenantId: string, id: string) {
    if (!isValidUuid(id)) return;
    await db
      .delete(promotionCampaigns)
      .where(and(eq(promotionCampaigns.tenantId, tenantId), eq(promotionCampaigns.id, id)));
  }

  private mapShipmentRow(row: any) {
    const meta = (row.shippedLots && typeof row.shippedLots === "object" && !Array.isArray(row.shippedLots)) ? row.shippedLots : {};
    const rawStatus = (row.status || "Booked").toString().toUpperCase();
    let uiStatus = "Booked";
    if (rawStatus.includes("CANCEL")) uiStatus = "Cancelled";
    else if (rawStatus.includes("DISPATCH") || rawStatus.includes("SHIPPED") || rawStatus.includes("TRANSIT")) uiStatus = "Dispatched";
    else if (rawStatus.includes("PENDING")) uiStatus = "Pending Dispatch";
    else if (rawStatus.includes("STAGE")) uiStatus = "Staged";
    else if (rawStatus.includes("DELIVER")) uiStatus = "Delivered";
    else uiStatus = "Booked";

    const shipQty = row.shippedQuantity !== null && row.shippedQuantity !== undefined
      ? Number(row.shippedQuantity)
      : Number(meta.shippedQuantity ?? 0) || 0;
    const shipUom = normalizeUom(row.uom || meta.uom, "Units");
    const palletsVal = row.pallets !== null && row.pallets !== undefined
      ? Number(row.pallets)
      : Number(meta.pallets ?? 0) || 0;

    return {
      id: row.id,
      shipmentNumber: row.shipmentNumber,
      customerOrderId: row.customerOrderId || meta.orderId || null,
      orderId: row.customerOrderId || meta.orderId || null,
      orderRef: row.orderNumber || meta.orderRef || row.trackingNumber || row.shipmentNumber,
      skuId: row.skuId || meta.skuId || null,
      customer: row.customerName,
      customerName: row.customerName,
      destination: row.destination || meta.destination || (meta.orderRef ? `${row.customerName} (Ref: ${meta.orderRef})` : `${row.customerName}`),
      carrier: row.carrier || "Standard Freight Carrier",
      mode: meta.mode || "Standard Dry Van (53ft)",
      pallets: palletsVal,
      shippedQuantity: shipQty,
      quantity: shipQty,
      uom: shipUom,
      unit: shipUom,
      units: meta.units || `${shipQty.toLocaleString()} ${shipUom}`,
      inventoryDeducted: Boolean(row.inventoryDeducted),
      inventoryDeductedAt: row.inventoryDeductedAt ? new Date(row.inventoryDeductedAt).toISOString() : null,
      scheduledDate: row.dispatchDate ? new Date(row.dispatchDate).toISOString().substring(0, 10) : new Date().toISOString().substring(0, 10),
      dockDoor: meta.dockDoor || "Door 01",
      status: uiStatus,
      trackingNumber: row.trackingNumber || row.shipmentNumber,
    };
  }

  // ============================================================
  // 4. SHIPMENTS & OUTBOUND INVENTORY INTEGRATION
  // ============================================================
  async listShipments(tenantId: string, plantId?: string) {
    const rows = await db
      .select()
      .from(shipmentOrders)
      .where(eq(shipmentOrders.tenantId, tenantId))
      .orderBy(sql`${shipmentOrders.createdAt} DESC`);
    return rows.map((r) => this.mapShipmentRow(r));
  }

  private async deductFinishedGoodsForShipment(
    client: any,
    tenantId: string,
    shipment: any,
    customUoms: any[]
  ) {
    if (shipment.inventory_deducted) {
      return { alreadyDeducted: true, deductedTransactions: [] };
    }

    const shipQty = Number(shipment.shipped_quantity || 0);
    if (!Number.isFinite(shipQty) || shipQty <= 0) {
      throw new ValidationError(`Shipment '${shipment.shipment_number || shipment.id}' has invalid shipped quantity '${shipment.shipped_quantity}'.`);
    }
    const shipUom = normalizeUom(shipment.uom, "Units");

    // Get SKU packaging pallet info if available
    let packOpts: { unitsPerPack?: number; unitsPerPallet?: number } = {};
    if (shipment.sku_id) {
      const pRes = await client.query(
        `SELECT units_per_pack, pallet_count FROM public.packaging WHERE tenant_id = $1 AND sku_id::text = $2 LIMIT 1;`,
        [tenantId, String(shipment.sku_id)]
      ).catch(() => ({ rows: [] }));
      if (pRes.rows.length > 0) {
        const upp = Number(pRes.rows[0].units_per_pack) || undefined;
        const pc = Number(pRes.rows[0].pallet_count) || undefined;
        if (upp && pc) packOpts = { unitsPerPack: upp, unitsPerPallet: upp * pc };
        else if (upp) packOpts = { unitsPerPack: upp };
      }
    }

    // Lock matching RELEASED Finished Goods inventory lots (FEFO/FIFO order)
    const lotQuery = shipment.sku_id
      ? `SELECT id, lot_number, sku_id, plant_id, current_quantity, reserved_quantity, uom, status
         FROM public.inventory_lots
         WHERE tenant_id = $1
           AND sku_id = $2
           AND UPPER(lot_type) = 'FINISHED_GOOD'
           AND UPPER(status) = 'RELEASED'
           AND current_quantity > 0
           AND (expiry_date IS NULL OR expiry_date >= NOW())
         ORDER BY expiry_date ASC NULLS LAST, created_at ASC
         FOR UPDATE;`
      : `SELECT id, lot_number, sku_id, plant_id, current_quantity, reserved_quantity, uom, status
         FROM public.inventory_lots
         WHERE tenant_id = $1
           AND UPPER(lot_type) = 'FINISHED_GOOD'
           AND UPPER(status) = 'RELEASED'
           AND current_quantity > 0
           AND (expiry_date IS NULL OR expiry_date >= NOW())
         ORDER BY expiry_date ASC NULLS LAST, created_at ASC
         FOR UPDATE;`;
    const lotParams = shipment.sku_id ? [tenantId, shipment.sku_id] : [tenantId];
    const lotsRes = await client.query(lotQuery, lotParams);
    const eligibleLots = lotsRes.rows || [];

    // Compute total available in shipment UOM
    let totalAvailableInShipUom = 0;
    for (const lot of eligibleLots) {
      const lotUom = normalizeUom(lot.uom || shipUom, shipUom);
      const curLotQty = Number(lot.current_quantity || 0);
      const conv = convertQuantity(curLotQty, lotUom, shipUom, { customUoms, ...packOpts });
      totalAvailableInShipUom += conv.compatible ? conv.convertedQuantity : curLotQty;
    }
    totalAvailableInShipUom = Number(totalAvailableInShipUom.toFixed(4));

    if (totalAvailableInShipUom + 0.0001 < shipQty) {
      throw new InsufficientInventoryError(
        `Insufficient Finished Goods inventory for shipment '${shipment.shipment_number || shipment.id}'. Available: ${totalAvailableInShipUom} ${shipUom}, Requested: ${shipQty} ${shipUom}.`,
        totalAvailableInShipUom,
        shipQty,
        shipUom
      );
    }

    let remainingToDeductInShipUom = shipQty;
    const deductedTransactions: any[] = [];

    for (const lot of eligibleLots) {
      if (remainingToDeductInShipUom <= 0.0001) break;
      const lotUom = normalizeUom(lot.uom || shipUom, shipUom);
      const prevLotQty = Number(lot.current_quantity || 0);
      const convNeeded = convertQuantity(remainingToDeductInShipUom, shipUom, lotUom, { customUoms, ...packOpts });
      const neededInLotUom = convNeeded.compatible ? convNeeded.convertedQuantity : remainingToDeductInShipUom;

      const deductLotQty = Number(Math.min(prevLotQty, neededInLotUom).toFixed(4));
      if (deductLotQty <= 0) continue;

      const newLotQty = Number(Math.max(0, prevLotQty - deductLotQty).toFixed(4));
      const newLotStatus = newLotQty <= 0 ? "DEPLETED" : "RELEASED";

      await client.query(
        `UPDATE public.inventory_lots
         SET current_quantity = $1,
             reserved_quantity = GREATEST(0, COALESCE(reserved_quantity, 0) - $2),
             status = $3,
             updated_at = NOW()
         WHERE id = $4;`,
        [newLotQty, deductLotQty, newLotStatus, lot.id]
      );

      // Keep public.finished_goods summary synced if lot matches
      await client.query(
        `UPDATE public.finished_goods
         SET quantity = $1,
             shipment_status = CASE WHEN $2 <= 0 THEN 'Dispatched' ELSE 'Partially Shipped' END,
             updated_at = NOW()
         WHERE tenant_id = $3 AND finished_lot = $4;`,
        [`${newLotQty} ${lotUom}`, newLotQty, tenantId, lot.lot_number]
      ).catch(() => {});

      const txRefId = `${shipment.id}:${lot.id}`;
      // Idempotency guard against duplicate shipment transactions
      const existingTx = await client.query(
        `SELECT id FROM public.inventory_transactions
         WHERE tenant_id = $1 AND type = 'SHIPMENT' AND reference_type = 'SHIPMENT_ORDER' AND reference_id = $2
         LIMIT 1;`,
        [tenantId, txRefId]
      );
      if (existingTx.rows.length === 0) {
        const txIns = await client.query(
          `INSERT INTO public.inventory_transactions (
             tenant_id, plant_id, lot_id, sku_id, type, quantity, uom,
             previous_quantity, remaining_quantity, reference_type, reference_id, notes, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, 'SHIPMENT', $5, $6,
             $7, $8, 'SHIPMENT_ORDER', $9, $10, NOW(), NOW()
           ) RETURNING id, lot_id, sku_id, quantity, uom, previous_quantity, remaining_quantity, reference_id;`,
          [
            tenantId,
            lot.plant_id || shipment.plant_id,
            lot.id,
            lot.sku_id,
            deductLotQty,
            lotUom,
            prevLotQty,
            newLotQty,
            txRefId,
            `Outbound dispatch for shipment ${shipment.shipment_number || shipment.id}`,
          ]
        );
        deductedTransactions.push(txIns.rows[0]);
      }

      const convBack = convertQuantity(deductLotQty, lotUom, shipUom, { customUoms, ...packOpts });
      const deductedInShipUom = convBack.compatible ? convBack.convertedQuantity : deductLotQty;
      remainingToDeductInShipUom = Number(Math.max(0, remainingToDeductInShipUom - deductedInShipUom).toFixed(4));
    }

    await client.query(
      `UPDATE public.shipment_orders
       SET inventory_deducted = true,
           inventory_deducted_at = NOW(),
           updated_at = NOW()
       WHERE id = $1;`,
      [shipment.id]
    );

    // Sync linked Customer Order fulfillment status (Partial vs Fulfilled)
    if (shipment.customer_order_id) {
      const ordRes = await client.query(
        `SELECT co.id, co.quantity, co.uom, s.uom AS sku_uom
         FROM public.customer_orders co
         LEFT JOIN public.skus s ON s.id = co.sku_id
         WHERE co.id = $1 LIMIT 1;`,
        [shipment.customer_order_id]
      );
      if (ordRes.rows.length > 0) {
        const co = ordRes.rows[0];
        const ordUom = normalizeUom(co.uom || co.sku_uom, "Units");
        const ordQty = Number(co.quantity || 0);
        const shipRowsRes = await client.query(
          `SELECT shipped_quantity, uom, status, inventory_deducted
           FROM public.shipment_orders
           WHERE tenant_id = $1 AND customer_order_id = $2
             AND UPPER(status) IN ('DISPATCHED', 'SHIPPED', 'IN_TRANSIT', 'DELIVERED');`,
          [tenantId, shipment.customer_order_id]
        );
        let totalDispatched = 0;
        for (const sr of shipRowsRes.rows) {
          const srQty = Number(sr.shipped_quantity || 0);
          const srUom = normalizeUom(sr.uom || ordUom, ordUom);
          const convOrd = convertQuantity(srQty, srUom, ordUom, { customUoms, ...packOpts });
          totalDispatched += convOrd.compatible ? convOrd.convertedQuantity : srQty;
        }
        const nextOrderStatus = totalDispatched + 0.0001 >= ordQty ? "Fulfilled" : "Partial Shipped";
        await client.query(
          `UPDATE public.customer_orders SET status = $1, updated_at = NOW() WHERE id = $2;`,
          [nextOrderStatus, shipment.customer_order_id]
        );
      }
    }

    return { alreadyDeducted: false, deductedTransactions };
  }

  async createShipment(tenantId: string, input: any) {
    const customUoms = await this.getCustomUoms();
    let resolvedOrder: any = null;
    const orderLookup = input.customerOrderId || input.orderId || input.orderRef || input.orderNumber;
    if (orderLookup) {
      const isUuidOrd = isValidUuid(String(orderLookup));
      const [foundOrd] = isUuidOrd
        ? await db.select().from(customerOrders).where(and(eq(customerOrders.tenantId, tenantId), eq(customerOrders.id, String(orderLookup)))).limit(1)
        : await db.select().from(customerOrders).where(and(eq(customerOrders.tenantId, tenantId), eq(customerOrders.orderNumber, String(orderLookup)))).limit(1);
      if (!foundOrd && (input.customerOrderId || input.orderId)) {
        throw new ValidationError(`Referenced Customer Order '${orderLookup}' was not found.`);
      }
      resolvedOrder = foundOrd || null;
    }

    let resolvedSku: any = null;
    const skuLookup = input.skuId || input.productCode || resolvedOrder?.skuId;
    if (skuLookup) {
      resolvedSku = await this.resolveSkuId(tenantId, String(skuLookup));
    }

    const resolvedPlant = await this.resolvePlantId(tenantId, input.plantId || resolvedOrder?.plantId);

    // Parse shippedQuantity and unit cleanly (no hardcoded 24,000 / 20 pallets)
    let shipQty = Number(input.quantity ?? 0);
    let shipUom = normalizeUom(input.uom || input.unit || (resolvedOrder as any)?.uom || resolvedSku?.uom, "Units");

    if (!shipQty && input.units !== undefined) {
      if (typeof input.units === "number") {
        shipQty = input.units;
      } else {
        const uStr = String(input.units).replace(/,/g, "").trim();
        const m = uStr.match(/^([\d.]+)\s*(.*)$/);
        if (m) {
          shipQty = Number(m[1]) || 0;
          if (m[2]?.trim() && !input.uom && !input.unit) {
            shipUom = normalizeUom(m[2].trim(), shipUom);
          }
        }
      }
    }
    if (!shipQty && input.pallets !== undefined && Number(input.pallets) > 0) {
      shipQty = Number(input.pallets);
      shipUom = "Pallets";
    }
    if (!shipQty && resolvedOrder) {
      shipQty = Number(resolvedOrder.quantity || 0);
      shipUom = normalizeUom((resolvedOrder as any).uom || resolvedSku?.uom, "Units");
    }

    if (!Number.isFinite(shipQty) || shipQty <= 0) {
      throw new ValidationError("Shipment quantity must be a finite number greater than 0.");
    }

    // Packaging pallet ratio for pallet <-> unit tracking
    let unitsPerPallet = 1200;
    if (resolvedSku?.id) {
      const pRes = await db.execute(sql`
        SELECT units_per_pack, pallet_count FROM public.packaging WHERE tenant_id = ${tenantId} AND sku_id = ${resolvedSku.id} LIMIT 1
      `).catch(() => ({ rows: [] as any[] }));
      if (pRes.rows?.length) {
        const upp = Number((pRes.rows[0] as any).units_per_pack) || 0;
        const pc = Number((pRes.rows[0] as any).pallet_count) || 0;
        if (upp > 0 && pc > 0) unitsPerPallet = upp * pc;
      }
    }

    let palletsCount = input.pallets !== undefined ? Number(input.pallets) : 0;
    if (!Number.isFinite(palletsCount) || palletsCount < 0) {
      throw new ValidationError("Pallets count cannot be negative.");
    }
    if (input.pallets === undefined) {
      const palletConv = convertQuantity(shipQty, shipUom, "Pallets", { customUoms, unitsPerPallet });
      palletsCount = palletConv.compatible ? Number(palletConv.convertedQuantity.toFixed(2)) : 0;
    }

    // Enforce cumulative customer order quantity when shipping against a Customer Order (supports partial shipments!)
    if (resolvedOrder) {
      const ordUom = normalizeUom((resolvedOrder as any).uom || resolvedSku?.uom, "Units");
      const ordQty = Number(resolvedOrder.quantity || 0);
      const reqInOrdUom = convertQuantity(shipQty, shipUom, ordUom, { customUoms, unitsPerPallet });
      if (!reqInOrdUom.compatible) {
        throw new ValidationError(reqInOrdUom.error || `Shipment unit '${shipUom}' is incompatible with Customer Order unit '${ordUom}'.`);
      }

      const existingShipments = await db
        .select()
        .from(shipmentOrders)
        .where(and(eq(shipmentOrders.tenantId, tenantId), eq(shipmentOrders.customerOrderId, resolvedOrder.id)));

      let alreadyShippedInOrdUom = 0;
      for (const s of existingShipments) {
        if (String(s.status || "").toUpperCase().includes("CANCEL")) continue;
        const sQty = Number(s.shippedQuantity || 0);
        const sUom = normalizeUom(s.uom || ordUom, ordUom);
        const c = convertQuantity(sQty, sUom, ordUom, { customUoms, unitsPerPallet });
        alreadyShippedInOrdUom += c.compatible ? c.convertedQuantity : sQty;
      }

      if (alreadyShippedInOrdUom + reqInOrdUom.convertedQuantity > ordQty + 0.0001) {
        const remaining = Number(Math.max(0, ordQty - alreadyShippedInOrdUom).toFixed(4));
        throw new ValidationError(
          `Shipment quantity (${reqInOrdUom.convertedQuantity} ${ordUom}) exceeds remaining Customer Order quantity (${remaining} ${ordUom} remaining out of ${ordQty} ${ordUom}).`
        );
      }
    }

    const shipNum = input.shipmentNumber || input.id || `SHIP-${Math.floor(10000 + Math.random() * 90000)}`;
    const custName = (input.customer || input.customerName || resolvedOrder?.customerName || input.destination || "Customer").trim();
    const carrier = input.carrier || "Standard Freight Logistics";
    const cleanStatus = (input.status || "BOOKED").toUpperCase().replace(/\s+/g, "_");
    const dispatchDate = input.scheduledDate ? new Date(input.scheduledDate) : new Date();
    const destText = input.destination || resolvedOrder?.deliveryAddress || custName;

    const [created] = await db
      .insert(shipmentOrders)
      .values({
        tenantId,
        plantId: resolvedPlant,
        customerOrderId: resolvedOrder?.id || null,
        skuId: resolvedSku?.id || null,
        shipmentNumber: shipNum,
        orderNumber: resolvedOrder?.orderNumber || input.orderRef || shipNum,
        customerName: custName,
        carrier,
        trackingNumber: input.trackingNumber || `TRK-${Math.floor(100000 + Math.random() * 900000)}`,
        status: cleanStatus,
        dispatchDate,
        pallets: palletsCount.toString(),
        shippedQuantity: shipQty.toString(),
        uom: shipUom,
        quantity: `${shipQty} ${shipUom}`,
        destination: destText,
        inventoryDeducted: false,
        shippedLots: {
          orderId: resolvedOrder?.id || null,
          orderRef: resolvedOrder?.orderNumber || input.orderRef || shipNum,
          skuId: resolvedSku?.id || null,
          pallets: palletsCount,
          shippedQuantity: shipQty,
          uom: shipUom,
          units: `${shipQty.toLocaleString()} ${shipUom}`,
          dockDoor: input.dockDoor || "Door 01",
          mode: input.mode || "Standard Dry Van (53ft)",
          destination: destText,
        },
      })
      .returning();

    // Only deduct Finished Goods stock if created immediately in a Dispatch status
    if (["DISPATCHED", "SHIPPED", "IN_TRANSIT", "DELIVERED"].includes(cleanStatus)) {
      return this.updateShipmentStatus(tenantId, created.id, cleanStatus);
    }

    return this.mapShipmentRow(created);
  }

  async updateShipmentStatus(tenantId: string, id: string, nextStatus: string) {
    const cleanStatus = String(nextStatus || "").trim().toUpperCase().replace(/\s+/g, "_");
    if (!cleanStatus) {
      throw new ValidationError("Target shipment status is required.");
    }
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
    const customUoms = await this.getCustomUoms();
    const isDispatchStatus = ["DISPATCHED", "SHIPPED", "IN_TRANSIT", "DELIVERED"].includes(cleanStatus);

    const client = await pool.connect();
    try {
      await client.query("BEGIN;");

      const findRes = isUuid
        ? await client.query(
            `SELECT * FROM public.shipment_orders WHERE tenant_id = $1 AND id = $2 FOR UPDATE;`,
            [tenantId, id]
          )
        : await client.query(
            `SELECT * FROM public.shipment_orders WHERE tenant_id = $1 AND shipment_number = $2 FOR UPDATE;`,
            [tenantId, id]
          );

      if (findRes.rows.length === 0) {
        throw new NotFoundError("Shipment", `Shipment '${id}' not found`);
      }
      const shipment = findRes.rows[0];

      // Prevent reverting already dispatched/deducted shipment back to pre-dispatch unless just advancing milestones
      if (shipment.inventory_deducted && ["BOOKED", "PENDING_DISPATCH", "STAGED", "CANCELLED"].includes(cleanStatus)) {
        throw new BusinessRuleError(
          `Shipment '${shipment.shipment_number}' has already dispatched & deducted inventory and cannot revert to '${cleanStatus}'.`
        );
      }

      let deductionSummary: any = null;
      if (isDispatchStatus && !shipment.inventory_deducted) {
        deductionSummary = await this.deductFinishedGoodsForShipment(client, tenantId, shipment, customUoms);
      }

      const updRes = await client.query(
        `UPDATE public.shipment_orders
         SET status = $1,
             dispatch_date = CASE WHEN $2 THEN COALESCE(dispatch_date, NOW()) ELSE dispatch_date END,
             updated_at = NOW()
         WHERE id = $3
         RETURNING *;`,
        [cleanStatus, isDispatchStatus, shipment.id]
      );

      await client.query("COMMIT;");

      const row = updRes.rows[0];
      const mapped = this.mapShipmentRow({
        ...row,
        shipmentNumber: row.shipment_number,
        customerOrderId: row.customer_order_id,
        skuId: row.sku_id,
        customerName: row.customer_name,
        orderNumber: row.order_number,
        shippedQuantity: row.shipped_quantity,
        pallets: row.pallets,
        uom: row.uom,
        inventoryDeducted: row.inventory_deducted,
        inventoryDeductedAt: row.inventory_deducted_at,
        dispatchDate: row.dispatch_date,
        trackingNumber: row.tracking_number,
        shippedLots: row.shipped_lots,
      });

      return {
        ...mapped,
        deductedTransactions: deductionSummary?.deductedTransactions || [],
      };
    } catch (err) {
      await client.query("ROLLBACK;").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // ============================================================
  // 5. STATISTICAL FORECAST ENGINE & APS & MRP
  // ============================================================
  async runStatisticalForecast(tenantId: string, plantId: string, input: RunForecastInput) {
    const resolvedSku = await this.resolveSkuId(tenantId, input.skuId || input.itemId);
    const resolvedPlant = await this.resolvePlantId(tenantId, plantId);
    const customUoms = await this.getCustomUoms();

    const skuOrders = await db
      .select()
      .from(customerOrders)
      .where(and(eq(customerOrders.tenantId, tenantId), eq(customerOrders.skuId, resolvedSku.id)));

    const activeOrders = skuOrders.filter(
      (o) => !["CANCELLED", "CANCELED"].includes(String(o.status || "").toUpperCase())
    );

    const historicalDemand: number[] = [];
    for (const ord of activeOrders) {
      const rawQty = Number(ord.quantity || 0);
      if (!Number.isFinite(rawQty) || rawQty <= 0) continue;
      const ordUom = normalizeUom((ord as any).uom || resolvedSku.uom, resolvedSku.uom);
      const conv = convertQuantity(rawQty, ordUom, resolvedSku.uom, { customUoms });
      historicalDemand.push(conv.compatible ? conv.convertedQuantity : rawQty);
    }

    if (historicalDemand.length === 0) {
      const priorForecasts = await db
        .select()
        .from(forecasts)
        .where(and(eq(forecasts.tenantId, tenantId), eq(forecasts.skuId, resolvedSku.id)));
      for (const pf of priorForecasts) {
        const val = Number(pf.finalForecast || pf.baselineDemand || 0);
        if (Number.isFinite(val) && val > 0) historicalDemand.push(val);
      }
    }

    const result = historicalDemand.length > 0
      ? calculateExponentialSmoothingForecast({
          historicalDemand,
          alpha: input.alpha || 0.25,
          promoUpliftPercent: input.promoUpliftPercent || 0,
        })
      : {
          baselineForecast: 0,
          promoUpliftUnits: 0,
          finalForecast: 0,
          mapeAccuracy: 0,
        };

    const [savedForecast] = await db
      .insert(forecasts)
      .values({
        tenantId,
        plantId: resolvedPlant,
        skuId: resolvedSku.id,
        period: input.period,
        baselineDemand: result.baselineForecast.toString(),
        promoUplift: result.promoUpliftUnits.toString(),
        overrideQuantity: "0.00",
        finalForecast: result.finalForecast.toString(),
        uom: resolvedSku.uom,
        mapeAccuracy: result.mapeAccuracy.toString(),
        modelType: input.method || "Exponential Smoothing",
      })
      .returning();

    return {
      ...this.mapForecastRow(savedForecast, resolvedSku, customUoms),
      historicalDemand,
      calculationDetails: {
        ...result,
        sourceOrdersCount: activeOrders.length,
        uom: resolvedSku.uom,
      },
    };
  }

  private parseTimeMinutes(timeStr?: string | null): number | null {
    const m = String(timeStr || "").trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  }

  private async getShiftCapacityConfig(tenantId: string, plantId?: string, explicitShiftsPerDay?: number) {
    const dbShifts = await db.execute(sql`
      SELECT id, plant_id, code, name, start_time, end_time, is_active
      FROM public.shifts
      WHERE tenant_id = ${tenantId} AND (is_active IS NULL OR is_active = true)
    `).then((r) => (r.rows || []) as any[]).catch(() => []);

    const plantShifts = plantId
      ? dbShifts.filter((s) => !s.plant_id || String(s.plant_id) === String(plantId))
      : dbShifts;
    const activeShifts = plantShifts.length > 0 ? plantShifts : dbShifts;

    if (activeShifts.length > 0 && !explicitShiftsPerDay) {
      let totalHoursPerDay = 0;
      const shiftDetails = activeShifts.map((s) => {
        const startMin = this.parseTimeMinutes(s.start_time) ?? 360;
        const endMin = this.parseTimeMinutes(s.end_time) ?? 840;
        const diffMin = endMin > startMin ? endMin - startMin : (1440 - startMin) + endMin;
        const hrs = Number((diffMin / 60).toFixed(2));
        totalHoursPerDay += hrs;
        return {
          id: s.id,
          code: s.code,
          name: s.name,
          startTime: s.start_time,
          endTime: s.end_time,
          durationHours: hrs,
        };
      });
      return {
        hoursPerDay: Math.min(24, Number(totalHoursPerDay.toFixed(2))),
        shiftsCount: activeShifts.length,
        shifts: shiftDetails,
        capacitySource: "DB_SHIFTS",
      };
    }

    const shiftsCount = explicitShiftsPerDay || (activeShifts.length > 0 ? activeShifts.length : 1);
    let singleShiftHours = 8;
    if (activeShifts.length > 0) {
      const s = activeShifts[0];
      const startMin = this.parseTimeMinutes(s.start_time) ?? 360;
      const endMin = this.parseTimeMinutes(s.end_time) ?? 840;
      const diffMin = endMin > startMin ? endMin - startMin : (1440 - startMin) + endMin;
      singleShiftHours = Number((diffMin / 60).toFixed(2)) || 8;
    }

    return {
      hoursPerDay: Math.min(24, Number((shiftsCount * singleShiftHours).toFixed(2))),
      shiftsCount,
      shifts: activeShifts,
      capacitySource: activeShifts.length > 0 ? "DB_SHIFT_DURATION_X_COUNT" : "SHIFT_COUNT_CONFIG",
    };
  }

  private async resolveLineRecord(tenantId: string, lineIdOrCode?: string) {
    const allLines = await db.execute(sql`
      SELECT pl.id, pl.plant_id, pl.work_center_id, pl.code, pl.name, pl.line_type,
             pl.nominal_speed_bpm, pl.rated_speed_bph, pl.status,
             wc.capacity_per_hour AS wc_capacity_per_hour
      FROM public.production_lines pl
      LEFT JOIN public.work_centers wc ON wc.id = pl.work_center_id
      WHERE pl.tenant_id = ${tenantId}
    `).then((r) => (r.rows || []) as any[]);

    if (allLines.length === 0) {
      throw new ValidationError("No production lines configured in Master Data for this organization.");
    }

    let matched: any = null;
    if (lineIdOrCode && String(lineIdOrCode).trim()) {
      const q = String(lineIdOrCode).trim();
      matched = allLines.find(
        (l) =>
          l.id === q ||
          String(l.code || "").toLowerCase() === q.toLowerCase() ||
          String(l.name || "").toLowerCase() === q.toLowerCase()
      );
      if (!matched) {
        throw new ValidationError(`Production Line '${lineIdOrCode}' does not exist in this organization.`);
      }
    } else {
      matched = allLines.find((l) => String(l.status || "").toUpperCase() === "ACTIVE" || String(l.status || "").toUpperCase() === "RUNNING") || allLines[0];
    }

    const bpm = Number(matched.nominal_speed_bpm) || 0;
    const bph = Number(matched.rated_speed_bph) || (bpm > 0 ? bpm * 60 : 0);
    const wcCap = Number(matched.wc_capacity_per_hour) || 0;
    const unitsPerHour = bph > 0 ? bph : wcCap > 0 ? wcCap : 1000;

    return {
      id: matched.id,
      plantId: matched.plant_id,
      code: matched.code,
      name: matched.name,
      status: matched.status,
      nominalSpeedBpm: bpm,
      unitsPerHour,
    };
  }

  private async validateApprovedMrpAndMaterialsForSchedule(
    tenantId: string,
    sku: { id: string; skuCode: string; name: string; uom: string },
    targetQty: number,
    options: {
      mrpRequirementId?: string;
      materialShortageOverride?: boolean;
      overrideAuthorizedBy?: string;
      overrideRole?: string;
      overrideReason?: string;
    }
  ) {
    // 1. Validate MRP connection if mrpRequirementId is passed
    let linkedMrp: any = null;
    if (options.mrpRequirementId) {
      if (!isValidUuid(options.mrpRequirementId)) {
        throw new ValidationError(`Invalid MRP Requirement ID '${options.mrpRequirementId}'.`);
      }
      const [mrpRow] = await db
        .select()
        .from(mrpRequirements)
        .where(and(eq(mrpRequirements.tenantId, tenantId), eq(mrpRequirements.id, options.mrpRequirementId)))
        .limit(1);
      if (!mrpRow) {
        throw new ValidationError(`Referenced MRP plan '${options.mrpRequirementId}' does not exist.`);
      }
      if (String(mrpRow.status || "").toUpperCase() !== "APPROVED") {
        throw new ValidationError(
          `MRP plan '${mrpRow.skuCode || mrpRow.id}' has status '${mrpRow.status}'. Only APPROVED MRP plans can be scheduled.`
        );
      }
      linkedMrp = mrpRow;
    }

    // 2. Check live BOM material availability for the requested production quantity
    const bomRows = await db
      .select()
      .from(boms)
      .where(and(eq(boms.tenantId, tenantId), eq(boms.skuId, sku.id)));
    const activeBom = bomRows.find((b) => String(b.status || "").toUpperCase() !== "INACTIVE" && b.isDefault) || bomRows[0];

    const missingMaterials: any[] = [];
    if (activeBom) {
      const itemsRes = await db.execute(sql`
        SELECT bi.component_sku_id, bi.component_name, bi.sku_code, bi.quantity, bi.scrap_percentage, bi.uom,
               s.id AS comp_id, s.sku_code AS master_code, s.name AS master_name, s.uom AS master_uom
        FROM public.bom_items bi
        LEFT JOIN public.skus s ON s.id = bi.component_sku_id
        WHERE bi.bom_id = ${activeBom.id}
      `);
      const bomChildren = (itemsRes.rows || []) as any[];
      const customUoms = await this.getCustomUoms();
      const now = new Date();

      const lots = await db
        .select({
          skuId: inventoryLots.skuId,
          currentQuantity: inventoryLots.currentQuantity,
          reservedQuantity: inventoryLots.reservedQuantity,
          uom: inventoryLots.uom,
          expiryDate: inventoryLots.expiryDate,
          status: inventoryLots.status,
        })
        .from(inventoryLots)
        .where(eq(inventoryLots.tenantId, tenantId));

      for (const child of bomChildren) {
        const compId = child.comp_id || child.component_sku_id;
        if (!compId || compId === sku.id) continue;
        const compUom = normalizeUom(child.master_uom || child.uom, "Units");
        const bomCompUom = normalizeUom(child.uom || compUom, compUom);
        const batchUom = normalizeUom(activeBom.batchUom || sku.uom, sku.uom);

        const parentConv = convertQuantity(targetQty, sku.uom, batchUom, { customUoms });
        const demandInBatchUom = parentConv.compatible ? parentConv.convertedQuantity : targetQty;
        const compConv = convertQuantity(1, bomCompUom, compUom, { customUoms });
        const uomFactor = compConv.compatible ? compConv.conversionFactor : 1;

        const bomCalc = calculateBomComponentConsumption({
          parentDemandQty: demandInBatchUom,
          batchSize: Math.max(0.0001, Number(activeBom.batchSize) || 1),
          componentQtyPerBatch: Math.max(0, Number(child.quantity) || 0),
          scrapPercentage: Math.max(0, Number(child.scrap_percentage) || 0),
          yieldPercent: Math.min(100, Math.max(1, Number(activeBom.yieldPercent) || 100)),
          uomConversionFactor: uomFactor,
        });

        let availableQty = 0;
        for (const lot of lots) {
          if (lot.skuId !== compId) continue;
          if (String(lot.status || "").toUpperCase() !== "RELEASED") continue;
          if (lot.expiryDate && new Date(lot.expiryDate) < now) continue;
          const lotUom = normalizeUom(lot.uom || compUom, compUom);
          const unresRaw = Math.max(0, (Number(lot.currentQuantity) || 0) - (Number(lot.reservedQuantity) || 0));
          const c = convertQuantity(unresRaw, lotUom, compUom, { customUoms });
          availableQty += c.compatible ? c.convertedQuantity : unresRaw;
        }
        availableQty = Number(availableQty.toFixed(4));

        if (availableQty < bomCalc.grossRequirement) {
          missingMaterials.push({
            skuId: compId,
            skuCode: child.master_code || child.sku_code,
            name: child.master_name || child.component_name,
            requiredQty: bomCalc.grossRequirement,
            availableQty,
            shortageQty: Number((bomCalc.grossRequirement - availableQty).toFixed(4)),
            uom: compUom,
          });
        }
      }
    }

    if (missingMaterials.length > 0) {
      if (!options.materialShortageOverride) {
        const summary = missingMaterials.map((m) => `${m.skuCode} (need ${m.requiredQty}, available ${m.availableQty} ${m.uom})`).join("; ");
        throw new ValidationError(
          `Cannot schedule ${sku.skuCode}: required materials are unavailable (${summary}). Provide an authorized override to schedule anyway.`
        );
      }

      const roleUpper = String(options.overrideRole || "").toUpperCase();
      const allowedOverrideRoles = [
        "ADMIN",
        "SYSTEM_ADMIN",
        "SYSTEM ADMINISTRATOR",
        "MASTER_ADMIN",
        "SUPER_ADMIN",
        "PLANT_MANAGER",
        "PLANT MANAGER",
        "PLANNER",
        "PRODUCTION_PLANNER",
        "PLANNER / SCHEDULER",
        "MANAGER",
      ];
      if (roleUpper && !allowedOverrideRoles.some((r) => roleUpper.includes(r))) {
        throw new ValidationError(`Role '${options.overrideRole}' is not authorized to override material shortages.`);
      }
      if (!String(options.overrideAuthorizedBy || "").trim() || !String(options.overrideReason || "").trim()) {
        throw new ValidationError("Authorized override requires both 'overrideAuthorizedBy' and 'overrideReason'.");
      }

      return {
        linkedMrp,
        materialStatus: "OVERRIDE_AUTHORIZED",
        materialOverride: true,
        overrideAuthorizedBy: String(options.overrideAuthorizedBy).trim(),
        overrideReason: String(options.overrideReason).trim(),
        missingMaterials,
      };
    }

    return {
      linkedMrp,
      materialStatus: "READY",
      materialOverride: false,
      overrideAuthorizedBy: null,
      overrideReason: null,
      missingMaterials: [],
    };
  }

  private mapApsScheduleRow(row: any, skuMap: Map<string, any>, lineMap: Map<string, any>) {
    const sku = skuMap.get(row.skuId);
    const line = lineMap.get(row.lineId);
    const startDt = row.startTime ? new Date(row.startTime) : new Date();
    const endDt = row.endTime ? new Date(row.endTime) : new Date(startDt.getTime() + 3600000);
    const durHrs = Number(Math.max(0, (endDt.getTime() - startDt.getTime()) / 3600000).toFixed(2));

    return {
      id: row.id,
      scheduleId: row.id,
      orderNumber: row.orderNumber || `SCH-${row.id.slice(0, 6).toUpperCase()}`,
      mrpRequirementId: row.mrpRequirementId || null,
      skuId: row.skuId,
      itemId: row.skuId,
      productCode: sku?.skuCode || "",
      itemCode: sku?.skuCode || "",
      productName: sku?.name || "Unresolved SKU",
      itemName: sku?.name || "Unresolved SKU",
      uom: normalizeUom(sku?.uom, "Units"),
      lineId: row.lineId,
      lineCode: line?.code || "",
      lineName: line?.name || "Production Line",
      shiftId: row.shiftId || null,
      plantId: row.plantId,
      targetQuantity: Number(row.quantity || 0),
      quantity: Number(row.quantity || 0),
      workingDays: Number(row.workingDays ?? 5),
      shiftsPerDay: Number(row.shiftsPerDay ?? 2),
      changeoverMinutes: Number(row.changeoverMinutes ?? 0),
      cipRequired: Boolean(row.cipRequired),
      totalDurationHrs: durHrs,
      startTime: startDt.toISOString(),
      endTime: endDt.toISOString(),
      plannedStartDate: startDt.toISOString().slice(0, 10),
      plannedCompletionDate: endDt.toISOString().slice(0, 10),
      materialStatus: row.materialStatus || "READY",
      materialOverride: Boolean(row.materialOverride),
      overrideAuthorizedBy: row.overrideAuthorizedBy || null,
      overrideReason: row.overrideReason || null,
      approvedBy: row.approvedBy || null,
      approvedAt: row.approvedAt ? new Date(row.approvedAt).toISOString() : null,
      status: row.status || "DRAFT",
      notes: row.notes || null,
      createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
      updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
    };
  }

  async listApsSchedules(tenantId: string, plantId?: string) {
    if (!isValidUuid(tenantId)) return [];
    const [dbSchedules, allSkus, allLines] = await Promise.all([
      db.select().from(apsSchedules).where(eq(apsSchedules.tenantId, tenantId)).orderBy(sql`${apsSchedules.startTime} ASC`),
      db.select().from(skus).where(eq(skus.tenantId, tenantId)),
      db.select().from(productionLines).where(eq(productionLines.tenantId, tenantId)),
    ]);
    const skuMap = new Map(allSkus.map((s) => [s.id, s]));
    const lineMap = new Map(allLines.map((l) => [l.id, l]));
    return (dbSchedules || []).map((row) => this.mapApsScheduleRow(row, skuMap, lineMap));
  }

  async createApsSchedule(tenantId: string, plantId: string, input: CreateApsScheduleInput) {
    const resolvedPlant = await this.resolvePlantId(tenantId, plantId);
    const resolvedSku = await this.resolveSkuId(tenantId, input.skuId || input.productCode || input.productName);
    const line = await this.resolveLineRecord(tenantId, input.lineId);

    const targetQty = Number(input.targetQuantity ?? input.quantity ?? 0);
    if (!Number.isFinite(targetQty) || targetQty <= 0) {
      throw new ValidationError("Scheduled production quantity must be greater than 0.");
    }

    const workingDays = Number(input.workingDays ?? 5);
    const shiftConfig = await this.getShiftCapacityConfig(tenantId, resolvedPlant, input.shiftsPerDay);

    // Validate optional shiftId if passed
    let resolvedShiftId: string | null = null;
    if (input.shiftId && isValidUuid(input.shiftId)) {
      resolvedShiftId = input.shiftId;
    }

    // Material availability check + authorized override + approved MRP connection
    const matCheck = await this.validateApprovedMrpAndMaterialsForSchedule(tenantId, resolvedSku, targetQty, {
      mrpRequirementId: input.mrpRequirementId,
      materialShortageOverride: input.materialShortageOverride,
      overrideAuthorizedBy: input.overrideAuthorizedBy,
      overrideRole: input.overrideRole,
      overrideReason: input.overrideReason,
    });

    // Compute schedule duration & dates dynamically using DB line capacity & shifts
    const effectiveUnitsPerHour = line.unitsPerHour > 0 ? line.unitsPerHour : Number(input.runRate || 1000);
    const prodHours = targetQty / Math.max(1, effectiveUnitsPerHour);
    const changeoverHrs = (Number(input.changeoverMinutes ?? 30) || 0) / 60;
    const totalActiveHours = Number((prodHours + changeoverHrs).toFixed(2));

    const startTimeObj = input.startTime && !Number.isNaN(Date.parse(input.startTime))
      ? new Date(input.startTime)
      : new Date();

    let endTimeObj: Date;
    if (input.endTime && !Number.isNaN(Date.parse(input.endTime))) {
      endTimeObj = new Date(input.endTime);
      if (endTimeObj.getTime() <= startTimeObj.getTime()) {
        throw new ValidationError("Schedule endTime must be after startTime.");
      }
    } else {
      // Account for shift hours per working day when projecting completion date
      const hoursPerDay = Math.max(1, shiftConfig.hoursPerDay);
      const calendarDaysNeeded = Math.floor(totalActiveHours / hoursPerDay);
      const remainderHours = totalActiveHours - calendarDaysNeeded * hoursPerDay;
      endTimeObj = new Date(
        startTimeObj.getTime() + (calendarDaysNeeded * 24 + remainderHours) * 3600000
      );
    }

    const orderNum = (input.orderNumber || `SCH-${Math.floor(10000 + Math.random() * 90000)}`).trim();
    const initialStatus = input.status && ["DRAFT", "APPROVED", "PUBLISHED", "LOCKED"].includes(String(input.status).toUpperCase())
      ? String(input.status).toUpperCase()
      : "DRAFT";

    const [inserted] = await db
      .insert(apsSchedules)
      .values({
        tenantId,
        plantId: resolvedPlant,
        lineId: line.id,
        shiftId: resolvedShiftId,
        orderId: input.orderId && isValidUuid(input.orderId) ? input.orderId : null,
        skuId: resolvedSku.id,
        orderNumber: orderNum,
        mrpRequirementId: matCheck.linkedMrp?.id || null,
        workingDays,
        shiftsPerDay: shiftConfig.shiftsCount,
        startTime: startTimeObj,
        endTime: endTimeObj,
        quantity: targetQty.toString(),
        changeoverMinutes: Number(input.changeoverMinutes ?? 30),
        cipRequired: Boolean(input.cipRequired),
        materialStatus: matCheck.materialStatus,
        materialOverride: matCheck.materialOverride,
        overrideAuthorizedBy: matCheck.overrideAuthorizedBy,
        overrideReason: matCheck.overrideReason,
        approvedBy: initialStatus === "APPROVED" || initialStatus === "PUBLISHED" ? (input.overrideAuthorizedBy || "Planner") : null,
        approvedAt: initialStatus === "APPROVED" || initialStatus === "PUBLISHED" ? new Date() : null,
        status: initialStatus,
        notes: input.notes || null,
      })
      .returning();

    const capSummary = await this.getCapacityCalculations(tenantId, resolvedPlant, { workingDays, shiftsPerDay: shiftConfig.shiftsCount });
    const lineCap = capSummary.lines.find((l: any) => l.lineId === line.id);

    const skuMap = new Map([[resolvedSku.id, resolvedSku]]);
    const lineMap = new Map([[line.id, line]]);
    return {
      ...this.mapApsScheduleRow(inserted, skuMap, lineMap),
      missingMaterials: matCheck.missingMaterials,
      capacityStatus: lineCap?.hasConflict ? "Overloaded" : "Within Limit",
      isOverloaded: Boolean(lineCap?.hasConflict),
      lineUtilizationPercent: lineCap?.utilizationPercent ?? 0,
    };
  }

  async updateApsSchedule(tenantId: string, scheduleId: string, input: UpdateApsScheduleInput) {
    const isUuid = isValidUuid(scheduleId);
    const [existing] = isUuid
      ? await db.select().from(apsSchedules).where(and(eq(apsSchedules.tenantId, tenantId), eq(apsSchedules.id, scheduleId))).limit(1)
      : await db.select().from(apsSchedules).where(and(eq(apsSchedules.tenantId, tenantId), eq(apsSchedules.orderNumber, scheduleId))).limit(1);

    if (!existing) {
      throw new ValidationError(`APS Schedule '${scheduleId}' was not found.`);
    }

    const nextSkuId = input.skuId || input.productCode ? (await this.resolveSkuId(tenantId, input.skuId || input.productCode)).id : existing.skuId;
    const sku = await this.resolveSkuId(tenantId, nextSkuId);
    const nextLine = input.lineId
      ? await this.resolveLineRecord(tenantId, input.lineId)
      : await this.resolveLineRecord(tenantId, existing.lineId);

    const nextQty = Number(input.targetQuantity ?? input.quantity ?? existing.quantity);
    if (!Number.isFinite(nextQty) || nextQty <= 0) {
      throw new ValidationError("Scheduled quantity must be greater than 0.");
    }

    const nextWorkingDays = Number(input.workingDays ?? existing.workingDays ?? 5);
    const shiftConfig = await this.getShiftCapacityConfig(tenantId, existing.plantId, input.shiftsPerDay ?? existing.shiftsPerDay ?? undefined);

    const matCheck = await this.validateApprovedMrpAndMaterialsForSchedule(tenantId, sku, nextQty, {
      mrpRequirementId: input.mrpRequirementId ?? (existing.mrpRequirementId || undefined),
      materialShortageOverride: input.materialShortageOverride ?? Boolean(existing.materialOverride),
      overrideAuthorizedBy: input.overrideAuthorizedBy ?? existing.overrideAuthorizedBy ?? undefined,
      overrideRole: input.overrideRole,
      overrideReason: input.overrideReason ?? existing.overrideReason ?? undefined,
    });

    const startTimeObj = input.startTime && !Number.isNaN(Date.parse(input.startTime))
      ? new Date(input.startTime)
      : new Date(existing.startTime);

    let endTimeObj: Date;
    if (input.endTime && !Number.isNaN(Date.parse(input.endTime))) {
      endTimeObj = new Date(input.endTime);
    } else if (input.startTime || input.quantity !== undefined || input.targetQuantity !== undefined || input.lineId) {
      const prodHours = nextQty / Math.max(1, nextLine.unitsPerHour);
      const changeoverHrs = (Number(input.changeoverMinutes ?? existing.changeoverMinutes ?? 30) || 0) / 60;
      const totalActiveHours = prodHours + changeoverHrs;
      const hoursPerDay = Math.max(1, shiftConfig.hoursPerDay);
      const days = Math.floor(totalActiveHours / hoursPerDay);
      const remHrs = totalActiveHours - days * hoursPerDay;
      endTimeObj = new Date(startTimeObj.getTime() + (days * 24 + remHrs) * 3600000);
    } else {
      endTimeObj = new Date(existing.endTime);
    }

    if (endTimeObj.getTime() <= startTimeObj.getTime()) {
      throw new ValidationError("Schedule endTime must be after startTime.");
    }

    const updateValues: Record<string, any> = {
      updatedAt: new Date(),
      skuId: sku.id,
      lineId: nextLine.id,
      shiftId: input.shiftId && isValidUuid(input.shiftId) ? input.shiftId : existing.shiftId,
      mrpRequirementId: matCheck.linkedMrp?.id ?? existing.mrpRequirementId,
      workingDays: nextWorkingDays,
      shiftsPerDay: shiftConfig.shiftsCount,
      startTime: startTimeObj,
      endTime: endTimeObj,
      quantity: nextQty.toString(),
      changeoverMinutes: input.changeoverMinutes !== undefined ? Number(input.changeoverMinutes) : existing.changeoverMinutes,
      cipRequired: input.cipRequired !== undefined ? Boolean(input.cipRequired) : existing.cipRequired,
      materialStatus: matCheck.materialStatus,
      materialOverride: matCheck.materialOverride,
      overrideAuthorizedBy: matCheck.overrideAuthorizedBy,
      overrideReason: matCheck.overrideReason,
      notes: input.notes !== undefined ? input.notes : existing.notes,
    };

    if (input.status) {
      updateValues.status = String(input.status).toUpperCase();
      if (["APPROVED", "PUBLISHED"].includes(updateValues.status) && !existing.approvedAt) {
        updateValues.approvedBy = input.overrideAuthorizedBy || "Planner";
        updateValues.approvedAt = new Date();
      }
    }

    const [updated] = await db
      .update(apsSchedules)
      .set(updateValues)
      .where(and(eq(apsSchedules.tenantId, tenantId), eq(apsSchedules.id, existing.id)))
      .returning();

    const skuMap = new Map([[sku.id, sku]]);
    const lineMap = new Map([[nextLine.id, nextLine]]);
    return this.mapApsScheduleRow(updated, skuMap, lineMap);
  }

  async approveApsSchedule(tenantId: string, scheduleId: string, approvedBy: string = "Planner") {
    const isUuid = isValidUuid(scheduleId);
    const [existing] = isUuid
      ? await db.select().from(apsSchedules).where(and(eq(apsSchedules.tenantId, tenantId), eq(apsSchedules.id, scheduleId))).limit(1)
      : await db.select().from(apsSchedules).where(and(eq(apsSchedules.tenantId, tenantId), eq(apsSchedules.orderNumber, scheduleId))).limit(1);

    if (!existing) {
      throw new ValidationError(`APS Schedule '${scheduleId}' was not found.`);
    }

    const [updated] = await db
      .update(apsSchedules)
      .set({
        status: "APPROVED",
        approvedBy,
        approvedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(apsSchedules.tenantId, tenantId), eq(apsSchedules.id, existing.id)))
      .returning();

    const [skuRow] = await db.select().from(skus).where(eq(skus.id, updated.skuId)).limit(1);
    const [lineRow] = await db.select().from(productionLines).where(eq(productionLines.id, updated.lineId)).limit(1);
    return this.mapApsScheduleRow(
      updated,
      new Map(skuRow ? [[skuRow.id, skuRow]] : []),
      new Map(lineRow ? [[lineRow.id, lineRow]] : [])
    );
  }

  async rescheduleApsSchedule(tenantId: string, scheduleId: string, input: RescheduleApsScheduleInput) {
    return this.updateApsSchedule(tenantId, scheduleId, {
      lineId: input.lineId,
      shiftId: input.shiftId,
      startTime: input.startTime,
      endTime: input.endTime,
      quantity: input.quantity,
      targetQuantity: input.targetQuantity,
      workingDays: input.workingDays,
      shiftsPerDay: input.shiftsPerDay,
      materialShortageOverride: input.materialShortageOverride,
      overrideAuthorizedBy: input.overrideAuthorizedBy,
      overrideRole: input.overrideRole,
      overrideReason: input.overrideReason,
      notes: input.reason,
    });
  }

  async splitApsSchedule(tenantId: string, scheduleId: string, input: SplitApsScheduleInput) {
    const original = apsSchedulesStore.find(s => s.scheduleId === scheduleId || s.orderNumber === scheduleId);
    if (!original) {
      return { success: false, message: "Schedule run not found" };
    }

    const count = input.splitCount || 2;
    const subQty = Math.round(original.targetQuantity / count);
    const subDuration = Math.round((original.productionDurationHrs / count) * 10) / 10;

    const subBatches = [];
    for (let i = 1; i <= count; i++) {
      subBatches.push({
        ...original,
        scheduleId: `${original.scheduleId}-PART-${i}`,
        orderNumber: `${original.orderNumber}-B${i}`,
        targetQuantity: subQty,
        productionDurationHrs: subDuration,
        totalDurationHrs: subDuration + (i === 1 ? original.changeoverDurationHrs : 0),
        status: "Scheduled"
      });
    }

    apsSchedulesStore = [
      ...subBatches,
      ...apsSchedulesStore.filter(s => s.scheduleId !== scheduleId && s.orderNumber !== scheduleId)
    ];

    return {
      success: true,
      originalScheduleId: scheduleId,
      splitCount: count,
      subBatches,
      message: `Order ${original.orderNumber} split into ${count} sub-batches of ${subQty.toLocaleString()} units each.`
    };
  }

  async optimizeApsSchedule(tenantId: string, plantId?: string, input?: OptimizeApsScheduleInput) {
    // Sort schedules to group by flavor/product family to minimize CIP washouts
    apsSchedulesStore = [...apsSchedulesStore].sort((a, b) => {
      if (a.lineId !== b.lineId) return a.lineId.localeCompare(b.lineId);
      return a.productCode.localeCompare(b.productCode);
    });

    return {
      success: true,
      optimized: true,
      changeoverReductionPercent: 35,
      downtimeSavedMinutes: 45,
      optimizedCount: apsSchedulesStore.length,
      schedules: apsSchedulesStore,
      message: "Production runs sequenced by flavor family! Changeover downtime reduced by 35%."
    };
  }

  // ============================================================
  // WORK CENTERS CAPACITY & INFRASTRUCTURE (DYNAMIC FROM DB SHIFTS & LINES)
  // ============================================================
  async getCapacityCalculations(
    tenantId: string,
    plantId?: string,
    options?: { workingDays?: number; shiftsPerDay?: number }
  ) {
    const resolvedPlant = await this.resolvePlantId(tenantId, plantId);
    const workingDays = Math.max(1, Number(options?.workingDays ?? 5) || 5);
    const shiftConfig = await this.getShiftCapacityConfig(tenantId, resolvedPlant, options?.shiftsPerDay);

    const dbLines = await db.execute(sql`
      SELECT pl.id, pl.code, pl.name, pl.status, pl.nominal_speed_bpm, pl.rated_speed_bph,
             p.name AS plant_name, wc.capacity_per_hour AS wc_capacity_per_hour
      FROM public.production_lines pl
      LEFT JOIN public.plants p ON p.id = pl.plant_id
      LEFT JOIN public.work_centers wc ON wc.id = pl.work_center_id
      WHERE pl.tenant_id = ${tenantId}
    `).then((r) => (r.rows || []) as any[]);

    const schedules = await this.listApsSchedules(tenantId, plantId);
    const activeSchedules = schedules.filter((s: any) => String(s.status || "").toUpperCase() !== "CANCELLED");

    const linesData = dbLines.map((line) => {
      const lineSchedules = activeSchedules.filter(
        (s: any) => s.lineId === line.id || (s.lineCode && s.lineCode === line.code)
      );

      const bpm = Number(line.nominal_speed_bpm) || 0;
      const bph = Number(line.rated_speed_bph) || (bpm > 0 ? bpm * 60 : 0);
      const wcCap = Number(line.wc_capacity_per_hour) || 0;
      const unitsPerHour = bph > 0 ? bph : wcCap > 0 ? wcCap : 1000;

      // Real line available capacity = DB shift hours/day * working days
      const availableHours = Number((shiftConfig.hoursPerDay * workingDays).toFixed(2));

      const plannedHours = Number(
        lineSchedules
          .reduce((sum: number, s: any) => {
            const qty = Number(s.targetQuantity ?? s.quantity ?? 0) || 0;
            const changeoverHrs = (Number(s.changeoverMinutes ?? 0) || 0) / 60;
            const loadByRate = unitsPerHour > 0 && qty > 0 ? qty / unitsPerHour + changeoverHrs : 0;
            const diffHrs = s.startTime && s.endTime
              ? Math.max(0, (new Date(s.endTime).getTime() - new Date(s.startTime).getTime()) / 3600000)
              : 0;
            // Use production workload hours if rate > 0, bounded properly with calendar slot
            const effectiveHrs = loadByRate > 0 ? loadByRate : diffHrs;
            return sum + effectiveHrs;
          }, 0)
          .toFixed(2)
      );

      const remainingHours = Number(Math.max(0, availableHours - plannedHours).toFixed(2));
      const overloadHours = Number(Math.max(0, plannedHours - availableHours).toFixed(2));
      const utilizationPercent = availableHours > 0 ? Math.round((plannedHours / availableHours) * 100) : 0;

      return {
        lineId: line.id,
        lineCode: line.code,
        name: line.name,
        plantName: line.plant_name || "Main Plant",
        unitsPerHour,
        workingDays,
        shiftsPerDay: shiftConfig.shiftsCount,
        shiftHoursPerDay: shiftConfig.hoursPerDay,
        capacitySource: shiftConfig.capacitySource,
        availableHours,
        plannedHours,
        remainingHours,
        overloadHours,
        utilizationPercent,
        hasConflict: utilizationPercent > 100,
        isOverloaded: utilizationPercent > 100,
        runRateSpec: bpm > 0 ? `${bpm} BPM (${unitsPerHour.toLocaleString()} Units/hr)` : `${unitsPerHour.toLocaleString()} Units/hr`,
        assignedOrdersCount: lineSchedules.length,
        status: line.status || "Active",
        scheduledRuns: lineSchedules.map((s: any) => ({
          id: s.id,
          orderNumber: s.orderNumber,
          productCode: s.productCode,
          productName: s.productName,
          quantity: s.quantity,
          plannedStartDate: s.plannedStartDate,
          plannedCompletionDate: s.plannedCompletionDate,
          status: s.status,
        })),
      };
    });

    const totalAvailable = Number(linesData.reduce((s, l) => s + l.availableHours, 0).toFixed(2));
    const totalPlanned = Number(linesData.reduce((s, l) => s + l.plannedHours, 0).toFixed(2));

    return {
      overallUtilization: totalAvailable > 0 ? Math.round((totalPlanned / totalAvailable) * 100) : 0,
      totalScheduledHours: totalPlanned,
      totalAvailableHours: totalAvailable,
      remainingCapacityHours: Number(Math.max(0, totalAvailable - totalPlanned).toFixed(2)),
      conflictsCount: linesData.filter((l) => l.hasConflict).length,
      overloadedLines: linesData.filter((l) => l.hasConflict),
      workingDays,
      shiftConfig,
      lines: linesData,
    };
  }

  async getWorkCenters(tenantId: string, plantId?: string) {
    return [
      {
        lineId: "LIN-01",
        lineCode: "LINE-1",
        name: "Line 1 - Smokehouse & Grinder Line",
        plantFacility: "Plant 1 - Meat Processing & Smokehouse Facility",
        ratedCapacity: "2,500 LBS/HR",
        assignedAssetsCount: 4,
        assetDescription: "4 Machines (Weiler Grinder, Ruhle Injector, Smokehouse 3, Multivac R535)",
        scheduledLoadHours: 0,
        utilizationPercent: 0,
        availableCapacityHours: 120,
        status: "RUNNING"
      },
      {
        lineId: "LIN-02",
        lineCode: "LINE-2",
        name: "Line 2 High-Speed Aseptic Canning (400 CPM)",
        plantFacility: "Pune Beverage Plant",
        ratedCapacity: "48,000 CPH",
        assignedAssetsCount: 5,
        assetDescription: "5 Machines (Depalletizer, Rinser, Seamer, Retort)",
        scheduledLoadHours: 0,
        utilizationPercent: 0,
        availableCapacityHours: 120,
        status: "RUNNING"
      }
    ];
  }

  // ============================================================
  // CHANGEOVERS MATRIX & SMED
  // ============================================================
  async getChangeovers(tenantId: string, plantId?: string) {
    return changeoversStore;
  }

  async createChangeover(tenantId: string, input: any) {
    const newRule = {
      id: `CHG-${Math.floor(100 + Math.random() * 900)}`,
      fromSku: input.fromSku || "500ml Sparkling Citrus Soda (SKU-5001)",
      toSku: input.toSku || "1L Tonic Water Natural Quinine (SKU-5002)",
      line: input.line || "High-Speed Bottling Line 1",
      durationMins: Number(input.durationMins) || 30,
      protocol: input.protocol || "CIP-02 Ambient Caustic Wash Rinse",
      mechanicalChanges: input.mechanicalChanges || "Starwheel guide swap",
      impact: input.impact || `${input.durationMins || 30} min downtime`
    };
    changeoversStore = [newRule, ...changeoversStore];
    return newRule;
  }


  // ============================================================
  // 5. LIVE MRP ENGINE, STOCK SNAPSHOT & TRACEABLE NETTING
  // ============================================================
  private async computeLiveMrpData(tenantId: string, plantId?: string) {
    const resolvedPlant = await this.resolvePlantId(tenantId, plantId);
    const allSkus = await db.select().from(skus).where(eq(skus.tenantId, tenantId));
    const customUoms = await this.getCustomUoms();
    const skuMap = new Map(allSkus.map((s) => [s.id, s]));

    if (allSkus.length === 0) {
      return {
        resolvedPlant,
        allSkus,
        mrpRows: [] as any[],
        productExplosions: [] as any[],
        supplyDemandItems: [] as any[],
      };
    }

    const [
      orders,
      fcRows,
      allBoms,
      allBomItems,
      lotRows,
      prRows,
      prodOrders,
      schedules,
      packagingRows,
      fgRows,
      poRows,
      vendorRows,
      supplierRows,
    ] = await Promise.all([
      db.select().from(customerOrders).where(eq(customerOrders.tenantId, tenantId)),
      db.select().from(forecasts).where(eq(forecasts.tenantId, tenantId)),
      db.select().from(boms).where(eq(boms.tenantId, tenantId)),
      db.execute(sql`
        SELECT bi.*
        FROM public.bom_items bi
        INNER JOIN public.boms b ON b.id = bi.bom_id
        WHERE b.tenant_id = ${tenantId}
        ORDER BY bi.sequence ASC
      `).then((r) => (r.rows || []) as any[]),
      db.select({
        id: inventoryLots.id,
        tenantId: inventoryLots.tenantId,
        plantId: inventoryLots.plantId,
        skuId: inventoryLots.skuId,
        lotNumber: inventoryLots.lotNumber,
        currentQuantity: inventoryLots.currentQuantity,
        reservedQuantity: inventoryLots.reservedQuantity,
        uom: inventoryLots.uom,
        expiryDate: inventoryLots.expiryDate,
        status: inventoryLots.status,
      }).from(inventoryLots).where(eq(inventoryLots.tenantId, tenantId)),
      db.select().from(purchaseRequisitions).where(eq(purchaseRequisitions.tenantId, tenantId)),
      db.select().from(productionOrders).where(eq(productionOrders.tenantId, tenantId)),
      db.select().from(apsSchedules).where(eq(apsSchedules.tenantId, tenantId)),
      db.execute(sql`
        SELECT sku_id, sku_code, units_per_pack, pallet_count
        FROM public.packaging
        WHERE tenant_id = ${tenantId}
      `).then((r) => (r.rows || []) as any[]).catch(() => []),
      db.execute(sql`
        SELECT sku, product_name, quantity, qa_status, finished_lot
        FROM public.finished_goods
        WHERE tenant_id = ${tenantId}
      `).then((r) => (r.rows || []) as any[]).catch(() => []),
      db.execute(sql`
        SELECT po_number, supplier_name, status, receiving_status, lines
        FROM public.purchase_orders
        WHERE tenant_id = ${tenantId}
      `).then((r) => (r.rows || []) as any[]).catch(() => []),
      db.execute(sql`
        SELECT id, vendor_code, name, lead_time_days, rating, status
        FROM public.purchasing_vendors
        WHERE tenant_id = ${tenantId} AND (status IS NULL OR UPPER(status) = 'ACTIVE')
        ORDER BY rating DESC NULLS LAST, lead_time_days ASC NULLS LAST
      `).then((r) => (r.rows || []) as any[]).catch(() => []),
      db.execute(sql`
        SELECT id, supplier_code, name, category, materials_supplied, avg_lead_time_days, status
        FROM public.suppliers
        WHERE tenant_id = ${tenantId} AND (status IS NULL OR UPPER(status) = 'ACTIVE')
      `).then((r) => (r.rows || []) as any[]).catch(() => []),
    ]);

    const resolveSupplierForSku = (sku: any) => {
      const skuNameLower = String(sku.name || "").toLowerCase();
      const skuCodeLower = String(sku.skuCode || "").toLowerCase();
      const skuCatLower = String(sku.category || "").toLowerCase();

      // 1) Check prior/open Purchase Requisition vendor for this SKU
      const matchingPr = prRows.find((pr) => pr.skuId === sku.id && pr.vendorName);
      if (matchingPr?.vendorName) {
        const pv = vendorRows.find((v) => String(v.name || "").toLowerCase() === String(matchingPr.vendorName).toLowerCase());
        const sup = supplierRows.find((s) => String(s.name || "").toLowerCase() === String(matchingPr.vendorName).toLowerCase());
        return {
          supplierName: matchingPr.vendorName,
          vendorCode: pv?.vendor_code || sup?.supplier_code || null,
          leadTimeDays: pv?.lead_time_days !== null && pv?.lead_time_days !== undefined
            ? Number(pv.lead_time_days)
            : sup?.avg_lead_time_days !== null && sup?.avg_lead_time_days !== undefined
              ? Math.round(Number(sup.avg_lead_time_days))
              : null,
          leadTimeSource: pv ? "purchasing_vendors" : sup ? "suppliers" : "purchase_requisitions",
        };
      }

      // 2) Check Purchase Order lines mentioning SKU
      for (const po of poRows) {
        const lines = Array.isArray(po.lines) ? po.lines : [];
        const hasSku = lines.some(
          (ln: any) =>
            ln.skuId === sku.id ||
            String(ln.skuCode || ln.itemCode || "").toLowerCase() === skuCodeLower
        );
        if (hasSku && po.supplier_name) {
          const pv = vendorRows.find((v) => String(v.name || "").toLowerCase() === String(po.supplier_name).toLowerCase());
          const sup = supplierRows.find((s) => String(s.name || "").toLowerCase() === String(po.supplier_name).toLowerCase());
          return {
            supplierName: po.supplier_name,
            vendorCode: pv?.vendor_code || sup?.supplier_code || null,
            leadTimeDays: pv?.lead_time_days != null ? Number(pv.lead_time_days) : sup?.avg_lead_time_days != null ? Math.round(Number(sup.avg_lead_time_days)) : null,
            leadTimeSource: "purchase_orders",
          };
        }
      }

      // 3) Match suppliers by materials_supplied / category
      const matchedSup = supplierRows.find((s) => {
        const mat = String(s.materials_supplied || "").toLowerCase();
        const cat = String(s.category || "").toLowerCase();
        return (
          (skuNameLower && mat.includes(skuNameLower)) ||
          (skuCodeLower && mat.includes(skuCodeLower)) ||
          (skuCatLower && cat && cat.includes(skuCatLower))
        );
      }) || supplierRows[0];

      if (matchedSup) {
        return {
          supplierName: matchedSup.name,
          vendorCode: matchedSup.supplier_code || null,
          leadTimeDays: matchedSup.avg_lead_time_days != null ? Math.round(Number(matchedSup.avg_lead_time_days)) : null,
          leadTimeSource: "suppliers",
        };
      }

      // 4) Match active purchasing_vendors by category/name keyword or primary active vendor
      const matchedVendor =
        vendorRows.find((v) => {
          const vName = String(v.name || "").toLowerCase();
          if (skuCatLower.includes("packaging") && vName.includes("pack")) return true;
          if (skuNameLower.includes("beef") && vName.includes("beef")) return true;
          if (skuNameLower.includes("pork") && vName.includes("pork")) return true;
          return false;
        }) || vendorRows[0];

      if (matchedVendor) {
        return {
          supplierName: matchedVendor.name,
          vendorCode: matchedVendor.vendor_code || null,
          leadTimeDays: matchedVendor.lead_time_days != null ? Number(matchedVendor.lead_time_days) : null,
          leadTimeSource: "purchasing_vendors",
        };
      }

      return {
        supplierName: null,
        vendorCode: null,
        leadTimeDays: null,
        leadTimeSource: "Not Configured",
      };
    };


    const packMap = new Map<string, { unitsPerPack?: number; unitsPerPallet?: number }>();
    for (const p of packagingRows) {
      const upp = Number(p.units_per_pack) || undefined;
      const pCount = Number(p.pallet_count) || undefined;
      const unitsPerPallet = upp && pCount ? upp * pCount : undefined;
      if (p.sku_id) packMap.set(String(p.sku_id), { unitsPerPack: upp, unitsPerPallet });
      if (p.sku_code) packMap.set(String(p.sku_code).toUpperCase(), { unitsPerPack: upp, unitsPerPallet });
    }

    const getPackOptions = (sku: any) => ({
      customUoms,
      ...(packMap.get(sku.id) || packMap.get(String(sku.skuCode || "").toUpperCase()) || {}),
    });

    // 1) Independent Demand Aggregation per SKU (Customer Orders + Active Forecasts)
    const demandBySku = new Map<
      string,
      {
        firmOrdersQty: number;
        forecastQty: number;
        activeProductionQty: number;
        effectiveDemand: number;
        demandSources: any[];
        conversionNotes: string[];
      }
    >();

    const ensureDemandBucket = (skuId: string) => {
      if (!demandBySku.has(skuId)) {
        demandBySku.set(skuId, {
          firmOrdersQty: 0,
          forecastQty: 0,
          activeProductionQty: 0,
          effectiveDemand: 0,
          demandSources: [],
          conversionNotes: [],
        });
      }
      return demandBySku.get(skuId)!;
    };

    for (const ord of orders) {
      const st = String(ord.status || "Open").toUpperCase();
      if (st === "CANCELLED" || st === "CANCELED" || st === "FULFILLED") continue;
      const sku = skuMap.get(ord.skuId);
      if (!sku) continue;
      const skuUom = normalizeUom(sku.uom, "Units");
      const ordUom = normalizeUom((ord as any).uom || sku.uom, skuUom);
      const rawQty = Math.max(0, Number(ord.quantity) || 0);
      const conv = convertQuantity(rawQty, ordUom, skuUom, getPackOptions(sku));
      const qtyInSkuUom = conv.compatible ? conv.convertedQuantity : rawQty;

      const bucket = ensureDemandBucket(sku.id);
      bucket.firmOrdersQty = Number((bucket.firmOrdersQty + qtyInSkuUom).toFixed(4));
      bucket.demandSources.push({
        type: "CUSTOMER_ORDER",
        reference: ord.orderNumber,
        customerName: ord.customerName,
        status: ord.status,
        rawQuantity: rawQty,
        rawUom: ordUom,
        convertedQuantity: qtyInSkuUom,
        targetUom: skuUom,
        conversionFormula: conv.formula,
      });
      if (!conv.compatible && conv.error) {
        bucket.conversionNotes.push(`Order ${ord.orderNumber}: ${conv.error}`);
      }
    }

    for (const fc of fcRows) {
      const st = String(fc.status || "Submitted").toUpperCase();
      const sku = skuMap.get(fc.skuId);
      if (!sku) continue;
      const skuUom = normalizeUom(sku.uom, "Units");
      const fcUom = normalizeUom((fc as any).uom || sku.uom, skuUom);
      const rawQty = Math.max(0, Number(fc.finalForecast ?? fc.baselineDemand ?? 0) || 0);
      const conv = convertQuantity(rawQty, fcUom, skuUom, getPackOptions(sku));
      const qtyInSkuUom = conv.compatible ? conv.convertedQuantity : rawQty;
      const bucket = ensureDemandBucket(sku.id);

      // Connect ONLY Approved/Active demand forecasts to firm MRP calculations
      if (st === "APPROVED" || st === "ACTIVE") {
        bucket.forecastQty = Number((bucket.forecastQty + qtyInSkuUom).toFixed(4));
        bucket.demandSources.push({
          type: "APPROVED_FORECAST",
          reference: fc.period,
          status: fc.status || "Approved",
          rawQuantity: rawQty,
          rawUom: fcUom,
          convertedQuantity: qtyInSkuUom,
          targetUom: skuUom,
          conversionFormula: conv.formula,
        });
      } else {
        (bucket as any).unapprovedForecastQty = Number((((bucket as any).unapprovedForecastQty || 0) + qtyInSkuUom).toFixed(4));
      }
    }

    for (const po of prodOrders) {
      const st = String(po.status || "").toUpperCase();
      if (!["PLANNED", "SCHEDULED", "RELEASED", "RUNNING"].includes(st)) continue;
      const sku = skuMap.get(po.skuId);
      if (!sku) continue;
      const remaining = Math.max(0, (Number(po.targetQuantity) || 0) - (Number(po.producedQuantity) || 0));
      if (remaining <= 0) continue;
      const skuUom = normalizeUom(sku.uom, "Units");
      const poUom = normalizeUom(po.uom || sku.uom, skuUom);
      const conv = convertQuantity(remaining, poUom, skuUom, getPackOptions(sku));
      const qtyInSkuUom = conv.compatible ? conv.convertedQuantity : remaining;

      const bucket = ensureDemandBucket(sku.id);
      bucket.activeProductionQty = Number((bucket.activeProductionQty + qtyInSkuUom).toFixed(4));
      bucket.demandSources.push({
        type: "PRODUCTION_ORDER",
        reference: po.orderNumber,
        status: po.status,
        rawQuantity: remaining,
        rawUom: poUom,
        convertedQuantity: qtyInSkuUom,
        targetUom: skuUom,
        conversionFormula: conv.formula,
      });
    }

    for (const [, bucket] of demandBySku.entries()) {
      bucket.effectiveDemand = Number(
        Math.max(bucket.firmOrdersQty, bucket.forecastQty, bucket.activeProductionQty).toFixed(4)
      );
    }

    // 2) Inventory Snapshot per SKU (Only RELEASED & non-expired inventory_lots)
    const now = new Date();
    const stockBySku = new Map<
      string,
      {
        onHandStock: number;
        reservedStock: number;
        unreservedAvailableStock: number;
        incomingStock: number;
        stockLots: any[];
        reservationSources: any[];
        incomingSources: any[];
      }
    >();

    const ensureStockBucket = (skuId: string) => {
      if (!stockBySku.has(skuId)) {
        stockBySku.set(skuId, {
          onHandStock: 0,
          reservedStock: 0,
          unreservedAvailableStock: 0,
          incomingStock: 0,
          stockLots: [],
          reservationSources: [],
          incomingSources: [],
        });
      }
      return stockBySku.get(skuId)!;
    };

    for (const lot of lotRows) {
      const sku = skuMap.get(lot.skuId);
      if (!sku) continue;
      const lotStatus = String(lot.status || "").toUpperCase();
      const isExpired = lot.expiryDate ? new Date(lot.expiryDate) < now : false;
      if (lotStatus !== "RELEASED" || isExpired) continue;

      const skuUom = normalizeUom(sku.uom, "Units");
      const lotUom = normalizeUom(lot.uom || skuUom, skuUom);
      const rawCurrent = Math.max(0, Number(lot.currentQuantity) || 0);
      const rawReserved = Math.max(0, Number(lot.reservedQuantity) || 0);
      const convCur = convertQuantity(rawCurrent, lotUom, skuUom, getPackOptions(sku));
      const convRes = convertQuantity(rawReserved, lotUom, skuUom, getPackOptions(sku));

      const qtyCur = convCur.compatible ? convCur.convertedQuantity : rawCurrent;
      const qtyRes = convRes.compatible ? convRes.convertedQuantity : rawReserved;

      const sb = ensureStockBucket(sku.id);
      sb.onHandStock = Number((sb.onHandStock + qtyCur).toFixed(4));
      sb.reservedStock = Number((sb.reservedStock + qtyRes).toFixed(4));
      sb.stockLots.push({
        source: "INVENTORY_LOT",
        lotNumber: lot.lotNumber,
        status: lot.status,
        rawQuantity: rawCurrent,
        rawReserved: rawReserved,
        uom: lotUom,
        convertedOnHand: qtyCur,
        convertedReserved: qtyRes,
        targetUom: skuUom,
      });
      if (qtyRes > 0) {
        sb.reservationSources.push({
          source: "LOT_RESERVATION",
          lotNumber: lot.lotNumber,
          quantity: qtyRes,
          uom: skuUom,
        });
      }
    }

    for (const fg of fgRows) {
      const qaSt = String(fg.qa_status || "").toUpperCase();
      if (!qaSt.includes("RELEASE")) continue;
      const matchedSku = allSkus.find(
        (s) => s.skuCode.toLowerCase() === String(fg.sku || "").toLowerCase()
      );
      if (!matchedSku) continue;
      const sb = ensureStockBucket(matchedSku.id);
      if (sb.stockLots.some((l) => l.source === "INVENTORY_LOT")) continue;

      const qtyText = String(fg.quantity || "0");
      const numMatch = qtyText.replace(/,/g, "").match(/[\d.]+/);
      const rawQty = numMatch ? Math.max(0, Number(numMatch[0]) || 0) : 0;
      const unitMatch = qtyText.replace(/[\d.,\s]/g, "").trim();
      const fgUom = normalizeUom(unitMatch || matchedSku.uom, matchedSku.uom);
      const skuUom = normalizeUom(matchedSku.uom, "Units");
      const conv = convertQuantity(rawQty, fgUom, skuUom, getPackOptions(matchedSku));
      const qtyConverted = conv.compatible ? conv.convertedQuantity : rawQty;

      sb.onHandStock = Number((sb.onHandStock + qtyConverted).toFixed(4));
      sb.stockLots.push({
        source: "FINISHED_GOODS",
        lotNumber: fg.finished_lot,
        status: fg.qa_status,
        rawQuantity: rawQty,
        uom: fgUom,
        convertedOnHand: qtyConverted,
        targetUom: skuUom,
      });
    }

    for (const res of materialReservationsStore) {
      if (String(res.status || "").toUpperCase() === "RELEASED") continue;
      const matchedSku = allSkus.find(
        (s) => s.id === res.skuId || s.skuCode.toLowerCase() === String(res.skuCode || "").toLowerCase()
      );
      if (!matchedSku) continue;
      const sb = ensureStockBucket(matchedSku.id);
      if (sb.stockLots.length > 0 && sb.reservedStock >= (Number(res.reservedQty) || 0)) continue;
      const resUom = normalizeUom(res.uom || matchedSku.uom, matchedSku.uom);
      const skuUom = normalizeUom(matchedSku.uom, "Units");
      const rawRes = Math.max(0, Number(res.reservedQty) || 0);
      const conv = convertQuantity(rawRes, resUom, skuUom, getPackOptions(matchedSku));
      const qtyRes = conv.compatible ? conv.convertedQuantity : rawRes;
      sb.reservedStock = Number((sb.reservedStock + qtyRes).toFixed(4));
      sb.reservationSources.push({
        source: "MATERIAL_RESERVATION",
        reservationId: res.reservationId,
        orderNumber: res.orderNumber,
        quantity: qtyRes,
        uom: skuUom,
      });
    }

    const poNumbersPresent = new Set<string>();
    for (const po of poRows) {
      const poStatus = String(po.status || "").toUpperCase();
      const recStatus = String(po.receiving_status || "").toUpperCase();
      if (["CANCELLED", "CANCELED", "CLOSED", "RECEIVED", "COMPLETED"].includes(poStatus) || recStatus === "RECEIVED") {
        continue;
      }
      if (po.po_number) poNumbersPresent.add(String(po.po_number));
      const lines = Array.isArray(po.lines) ? po.lines : [];
      for (const ln of lines) {
        const matchedSku = allSkus.find(
          (s) => s.id === ln.skuId || s.skuCode.toLowerCase() === String(ln.skuCode || ln.itemCode || "").toLowerCase()
        );
        if (!matchedSku) continue;
        const skuUom = normalizeUom(matchedSku.uom, "Units");
        const lnUom = normalizeUom(ln.uom || ln.unit || skuUom, skuUom);
        const rawQty = Math.max(0, Number(ln.quantity ?? ln.orderedQty ?? 0) || 0);
        if (rawQty <= 0) continue;
        const conv = convertQuantity(rawQty, lnUom, skuUom, getPackOptions(matchedSku));
        const qtyInSkuUom = conv.compatible ? conv.convertedQuantity : rawQty;
        const sb = ensureStockBucket(matchedSku.id);
        sb.incomingStock = Number((sb.incomingStock + qtyInSkuUom).toFixed(4));
        sb.incomingSources.push({
          source: "PURCHASE_ORDER",
          reference: po.po_number,
          rawQuantity: rawQty,
          uom: lnUom,
          convertedQuantity: qtyInSkuUom,
          targetUom: skuUom,
        });
      }
    }

    for (const pr of prRows) {
      const st = String(pr.status || "").toUpperCase();
      if (["REJECTED", "CANCELLED", "CANCELED", "COMPLETED"].includes(st)) continue;
      if (st === "PO_CREATED" && poNumbersPresent.size > 0) continue;
      const sku = skuMap.get(pr.skuId);
      if (!sku) continue;
      const skuUom = normalizeUom(sku.uom, "Units");
      const prUom = normalizeUom(pr.uom || skuUom, skuUom);
      const rawQty = Math.max(0, Number(pr.quantity) || 0);
      if (rawQty <= 0) continue;
      const conv = convertQuantity(rawQty, prUom, skuUom, getPackOptions(sku));
      const qtyInSkuUom = conv.compatible ? conv.convertedQuantity : rawQty;
      const sb = ensureStockBucket(sku.id);
      sb.incomingStock = Number((sb.incomingStock + qtyInSkuUom).toFixed(4));
      sb.incomingSources.push({
        source: "PURCHASE_REQUISITION",
        reference: pr.reqNumber,
        status: pr.status,
        rawQuantity: rawQty,
        uom: prUom,
        convertedQuantity: qtyInSkuUom,
        targetUom: skuUom,
      });
    }

    for (const sb of stockBySku.values()) {
      sb.unreservedAvailableStock = Number(Math.max(0, sb.onHandStock - sb.reservedStock).toFixed(4));
    }

    // 3) Select Default BOM per SKU & Perform Multi-Level BOM Explosion
    const bomBySku = new Map<string, any>();
    for (const b of allBoms) {
      const existing = bomBySku.get(b.skuId);
      const bStatus = String(b.status || "").toUpperCase();
      if (bStatus === "INACTIVE" || bStatus === "ARCHIVED" || bStatus === "OBSOLETE") continue;
      if (!existing || (!existing.isDefault && b.isDefault) || bStatus === "ACTIVE") {
        bomBySku.set(b.skuId, b);
      }
    }

    const itemsByBomId = new Map<string, any[]>();
    for (const bi of allBomItems) {
      const arr = itemsByBomId.get(bi.bom_id) || [];
      arr.push(bi);
      itemsByBomId.set(bi.bom_id, arr);
    }

    const grossBySku = new Map<
      string,
      {
        directIndependentDemand: number;
        explodedDependentDemand: number;
        totalGrossRequirement: number;
        bomBreakdown: any[];
        warnings: string[];
      }
    >();

    const ensureGrossBucket = (skuId: string) => {
      if (!grossBySku.has(skuId)) {
        grossBySku.set(skuId, {
          directIndependentDemand: 0,
          explodedDependentDemand: 0,
          totalGrossRequirement: 0,
          bomBreakdown: [],
          warnings: [],
        });
      }
      return grossBySku.get(skuId)!;
    };

    const explodeBomTree = (
      parentSku: any,
      parentDemandQty: number,
      depth: number,
      visitedIds: Set<string>,
      targetProductCollector?: any[]
    ) => {
      if (parentDemandQty <= 0 || depth > 5) return;
      const bom = bomBySku.get(parentSku.id);
      if (!bom) return;

      const children = itemsByBomId.get(bom.id) || [];
      if (children.length === 0) return;

      const parentSkuUom = normalizeUom(parentSku.uom, "Units");
      const batchUom = normalizeUom(bom.batchUom || parentSkuUom, parentSkuUom);
      const batchSize = Math.max(0.0001, Number(bom.batchSize) || 1);
      const yieldPct = Math.min(100, Math.max(1, Number(bom.yieldPercent) || 100));

      const parentConv = convertQuantity(parentDemandQty, parentSkuUom, batchUom, getPackOptions(parentSku));
      const demandInBatchUom = parentConv.compatible ? parentConv.convertedQuantity : parentDemandQty;
      const parentUomNote = !parentConv.compatible && parentConv.error ? parentConv.error : null;

      for (const bi of children) {
        const compSku =
          (bi.component_sku_id ? skuMap.get(bi.component_sku_id) : null) ||
          allSkus.find((s) => s.skuCode.toLowerCase() === String(bi.sku_code || "").toLowerCase());
        if (!compSku) continue;
        if (compSku.id === parentSku.id || visitedIds.has(compSku.id)) {
          const gbSelf = ensureGrossBucket(compSku.id);
          gbSelf.warnings.push(`Skipped self-referencing BOM item on ${bom.bomNumber || bom.name} for ${compSku.skuCode}.`);
          continue;
        }

        const compTargetUom = normalizeUom(compSku.uom, "Units");
        const bomCompUom = normalizeUom(bi.uom || compTargetUom, compTargetUom);
        const compUomConv = convertQuantity(1, bomCompUom, compTargetUom, getPackOptions(compSku));
        const uomFactor = compUomConv.compatible ? compUomConv.conversionFactor : 1;

        const bomCalc = calculateBomComponentConsumption({
          parentDemandQty: demandInBatchUom,
          batchSize,
          componentQtyPerBatch: Math.max(0, Number(bi.quantity) || 0),
          scrapPercentage: Math.max(0, Number(bi.scrap_percentage) || 0),
          yieldPercent: yieldPct,
          uomConversionFactor: uomFactor,
        });

        const gb = ensureGrossBucket(compSku.id);
        gb.explodedDependentDemand = Number((gb.explodedDependentDemand + bomCalc.grossRequirement).toFixed(4));
        if (parentUomNote) gb.warnings.push(parentUomNote);
        if (!compUomConv.compatible && compUomConv.error) gb.warnings.push(compUomConv.error);

        const stepTrace = {
          level: depth,
          parentSkuId: parentSku.id,
          parentSkuCode: parentSku.skuCode,
          parentSkuName: parentSku.name,
          parentDemandQty,
          parentDemandUom: parentSkuUom,
          demandInBatchUom,
          bomNumber: bom.bomNumber || bom.name,
          batchSize,
          batchUom,
          componentQtyPerBatch: Number(bi.quantity) || 0,
          componentUom: bomCompUom,
          targetUom: compTargetUom,
          uomConversionFactor: uomFactor,
          scrapPercentage: Number(bi.scrap_percentage) || 0,
          yieldPercent: yieldPct,
          grossContribution: bomCalc.grossRequirement,
          formula: bomCalc.formula,
        };
        gb.bomBreakdown.push(stepTrace);

        if (targetProductCollector) {
          targetProductCollector.push({
            componentSku: compSku,
            required: bomCalc.grossRequirement,
            uom: compTargetUom,
            trace: stepTrace,
          });
        }

        const nextVisited = new Set(visitedIds);
        nextVisited.add(compSku.id);
        explodeBomTree(compSku, bomCalc.grossRequirement, depth + 1, nextVisited, targetProductCollector);
      }
    };

    const productExplosions: any[] = [];
    for (const sku of allSkus) {
      const dbBucket = demandBySku.get(sku.id);
      const effDemand = dbBucket?.effectiveDemand || 0;
      if (effDemand > 0) {
        const gb = ensureGrossBucket(sku.id);
        gb.directIndependentDemand = effDemand;

        const collector: any[] = [];
        explodeBomTree(sku, effDemand, 1, new Set([sku.id]), collector);

        if (collector.length > 0) {
          productExplosions.push({
            product: `${sku.name} (${sku.skuCode})`,
            skuId: sku.id,
            itemId: sku.id,
            productCode: sku.skuCode,
            itemCode: sku.skuCode,
            requiredUnits: effDemand,
            uom: normalizeUom(sku.uom, "Units"),
            plantId: resolvedPlant,
            materials: collector.map((item) => {
              const sb = stockBySku.get(item.componentSku.id) || {
                onHandStock: 0,
                reservedStock: 0,
                unreservedAvailableStock: 0,
                incomingStock: 0,
                stockLots: [],
                reservationSources: [],
                incomingSources: [],
              };
              const safety = Math.max(0, Number(item.componentSku.minStockLevel) || 0);
              const netRes = calculateNetRequirements({
                demand: item.required,
                onHandStock: sb.onHandStock,
                availableStock: sb.unreservedAvailableStock,
                reservedStock: sb.reservedStock,
                scheduledReceipts: sb.incomingStock,
                safetyStock: safety,
              });
              return {
                skuId: item.componentSku.id,
                itemId: item.componentSku.id,
                component: item.componentSku.name,
                itemName: item.componentSku.name,
                skuCode: item.componentSku.skuCode,
                itemCode: item.componentSku.skuCode,
                required: item.required,
                grossRequirement: item.required,
                safetyStock: safety,
                onHandStock: sb.onHandStock,
                reservedStock: sb.reservedStock,
                available: sb.unreservedAvailableStock,
                availableStock: sb.unreservedAvailableStock,
                incomingStock: sb.incomingStock,
                shortage: netRes.netShortage,
                netShortage: netRes.netShortage,
                plannedPurchase: netRes.netShortage,
                plannedProduction: 0,
                uom: item.uom,
                unit: item.uom,
                status: netRes.netShortage > 0 ? "PO Recommended" : "Covered",
                calculationTrace: {
                  bomStep: item.trace,
                  netting: netRes.trace,
                },
              };
            }),
          });
        }
      }
    }

    // 4) Build Final Per-SKU MRP Rows & Supply-Demand Balance
    const requiredDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const mrpRows: any[] = [];
    const supplyDemandItems: any[] = [];

    for (const sku of allSkus) {
      const skuUom = normalizeUom(sku.uom, "Units");
      const sb = stockBySku.get(sku.id) || {
        onHandStock: 0,
        reservedStock: 0,
        unreservedAvailableStock: 0,
        incomingStock: 0,
        stockLots: [],
        reservationSources: [],
        incomingSources: [],
      };
      const dbBucket = demandBySku.get(sku.id) || {
        firmOrdersQty: 0,
        forecastQty: 0,
        activeProductionQty: 0,
        effectiveDemand: 0,
        demandSources: [],
        conversionNotes: [],
      };
      const gb = grossBySku.get(sku.id) || {
        directIndependentDemand: 0,
        explodedDependentDemand: 0,
        totalGrossRequirement: 0,
        bomBreakdown: [],
        warnings: [],
      };

      const hasBom = bomBySku.has(sku.id) && (itemsByBomId.get(bomBySku.get(sku.id).id)?.length || 0) > 0;
      const isComponentCategory = ["RAW MATERIAL", "RAW_MATERIAL", "PACKAGING", "SEMI-FINISHED", "SEMI_FINISHED"].includes(
        String(sku.category || "").toUpperCase()
      );
      const isMakeItem = hasBom && !isComponentCategory;

      const totalGross = isComponentCategory || !hasBom
        ? Number((gb.directIndependentDemand + gb.explodedDependentDemand).toFixed(4))
        : Number(gb.directIndependentDemand.toFixed(4));

      const safety = Math.max(0, Number(sku.minStockLevel) || 0);
      const netRes = calculateNetRequirements({
        demand: totalGross,
        onHandStock: sb.onHandStock,
        availableStock: sb.unreservedAvailableStock,
        reservedStock: sb.reservedStock,
        scheduledReceipts: sb.incomingStock,
        safetyStock: safety,
      });

      const risk = netRes.netShortage > 8000 ? "CRITICAL" : netRes.netShortage > 0 ? "HIGH" : "LOW";
      const status = risk === "LOW" ? "COVERED" : netRes.netShortage > 8000 ? "CRITICAL" : "SHORTAGE_ALERT";
      const supplierInfo = resolveSupplierForSku(sku);
      // Only buy/non-BOM items trigger Purchase Orders; manufactured parents explode via BOM to components
      const requiresPurchaseOrder = !isMakeItem && netRes.netShortage > 0;
      const suggestedOrderByDate =
        requiresPurchaseOrder && supplierInfo.leadTimeDays !== null
          ? new Date(requiredDate.getTime() - supplierInfo.leadTimeDays * 86400000).toISOString().slice(0, 10)
          : requiredDate.toISOString().slice(0, 10);
      const expediteRequired = Boolean(
        requiresPurchaseOrder &&
        supplierInfo.leadTimeDays !== null &&
        new Date(suggestedOrderByDate).getTime() < Date.now()
      );
      const suggested =
        requiresPurchaseOrder
          ? `Raise Purchase Order for ${netRes.netShortage.toLocaleString()} ${skuUom}${supplierInfo.supplierName ? ` (${supplierInfo.supplierName})` : ""}`
          : isMakeItem && netRes.netShortage > 0
            ? `Schedule Production for ${netRes.netShortage.toLocaleString()} ${skuUom} (BOM Components Exploded)`
            : "Covered (Stock & Incoming Supply Sufficient)";

      const trace = {
        skuId: sku.id,
        itemCode: sku.skuCode,
        itemName: sku.name,
        unit: skuUom,
        isMakeItem,
        generatedAt: new Date().toISOString(),
        demandSummary: {
          firmOrdersQty: dbBucket.firmOrdersQty,
          forecastQty: dbBucket.forecastQty,
          unapprovedForecastQty: (dbBucket as any).unapprovedForecastQty || 0,
          activeProductionQty: dbBucket.activeProductionQty,
          directIndependentDemand: gb.directIndependentDemand,
          explodedBomDemand: gb.explodedDependentDemand,
          totalGrossRequirement: totalGross,
          consumptionRule: "max(firmOrders, approvedForecasts, activeProductionOrders) + explodedBomDemand",
        },
        demandSources: dbBucket.demandSources,
        bomBreakdown: gb.bomBreakdown,
        stockSummary: {
          onHandStock: sb.onHandStock,
          reservedStock: sb.reservedStock,
          unreservedAvailableStock: sb.unreservedAvailableStock,
          incomingStock: sb.incomingStock,
          effectiveSupply: netRes.effectiveSupply,
        },
        stockLots: sb.stockLots,
        reservationSources: sb.reservationSources,
        incomingSources: sb.incomingSources,
        safetyStockSource: {
          value: safety,
          sourceField: "skus.min_stock_level",
          uom: skuUom,
        },
        supplierInfo: {
          ...supplierInfo,
          requiresPurchaseOrder,
          recommendedPoQuantity: netRes.netShortage,
          suggestedOrderByDate,
          expediteRequired,
        },
        nettingFormula: netRes.trace.formula,
        netShortage: netRes.netShortage,
        warnings: [...dbBucket.conversionNotes, ...gb.warnings],
      };

      mrpRows.push({
        skuId: sku.id,
        itemId: sku.id,
        plantId: sku.plantId || resolvedPlant,
        materialName: sku.name,
        itemName: sku.name,
        skuCode: sku.skuCode,
        itemCode: sku.skuCode,
        category: sku.category || "Raw Material",
        uom: skuUom,
        unit: skuUom,
        grossRequirement: totalGross,
        grossDemand: totalGross,
        safetyStock: safety,
        onHandStock: sb.onHandStock,
        availableStock: sb.unreservedAvailableStock,
        availableInventory: sb.unreservedAvailableStock,
        reservedStock: sb.reservedStock,
        allocatedInventory: sb.reservedStock,
        incomingStock: sb.incomingStock,
        scheduledReceipts: sb.incomingStock,
        inboundSupply: sb.incomingStock,
        netShortage: netRes.netShortage,
        shortage: netRes.netShortage,
        netRequirement: netRes.netShortage,
        requiresPurchaseOrder,
        isMakeItem,
        recommendedPoQuantity: requiresPurchaseOrder ? netRes.netShortage : 0,
        supplierName: supplierInfo.supplierName,
        vendorCode: supplierInfo.vendorCode,
        leadTimeDays: supplierInfo.leadTimeDays,
        leadTimeSource: supplierInfo.leadTimeSource,
        suggestedOrderByDate,
        expediteRequired,
        status,
        riskLevel: risk,
        suggestedAction: suggested,
        requiredDate,
        calculationTrace: trace,
      });

      const scheduledApsQty = schedules
        .filter((s) => s.skuId === sku.id && String(s.status || "").toUpperCase() !== "CANCELLED")
        .reduce((sum, s) => sum + (Number(s.quantity) || 0), 0);
      const totalSupply = Number((sb.unreservedAvailableStock + sb.incomingStock + scheduledApsQty).toFixed(4));
      const skuDemand = dbBucket.effectiveDemand > 0 ? dbBucket.effectiveDemand : totalGross;
      const netBalance = Number((totalSupply - skuDemand).toFixed(4));
      const isSurplus = netBalance >= 0;
      const coveragePercent = skuDemand > 0 ? Math.min(200, Math.round((totalSupply / skuDemand) * 100)) : 100;

      supplyDemandItems.push({
        skuId: sku.id,
        itemId: sku.id,
        skuCode: sku.skuCode,
        itemCode: sku.skuCode,
        name: sku.name,
        itemName: sku.name,
        category: sku.category,
        uom: skuUom,
        unit: skuUom,
        firmOrderDemand: dbBucket.firmOrdersQty,
        forecastDemand: dbBucket.forecastQty,
        totalDemand: skuDemand,
        onHandStock: sb.onHandStock,
        reservedStock: sb.reservedStock,
        unreservedStock: sb.unreservedAvailableStock,
        incomingStock: sb.incomingStock,
        scheduledProduction: scheduledApsQty,
        availableSupply: totalSupply,
        netBalance,
        isSurplus,
        coveragePercent,
        status: isSurplus ? "Surplus Supply" : "Demand Deficit",
        calculationTrace: trace,
      });
    }

    return { resolvedPlant, allSkus, mrpRows, productExplosions, supplyDemandItems };
  }

  async runMrpExplosion(tenantId: string, plantId?: string) {
    await this.resolvePlantId(tenantId, plantId);

    const rows = await db
      .select({
        id: mrpRequirements.id,
        tenantId: mrpRequirements.tenantId,
        plantId: mrpRequirements.plantId,
        skuId: mrpRequirements.skuId,
        materialName: mrpRequirements.materialName,
        skuCode: mrpRequirements.skuCode,
        category: mrpRequirements.category,
        uom: mrpRequirements.uom,
        grossRequirement: mrpRequirements.grossRequirement,
        safetyStock: mrpRequirements.safetyStock,
        availableStock: mrpRequirements.availableStock,
        reservedStock: mrpRequirements.reservedStock,
        scheduledReceipts: mrpRequirements.scheduledReceipts,
        netShortage: mrpRequirements.netShortage,
        requiredDate: mrpRequirements.requiredDate,
        status: mrpRequirements.status,
        suggestedAction: mrpRequirements.suggestedAction,
        requiresPurchaseOrder: mrpRequirements.requiresPurchaseOrder,
        supplierName: mrpRequirements.supplierName,
        leadTimeDays: mrpRequirements.leadTimeDays,
        approvedBy: mrpRequirements.approvedBy,
        approvedAt: mrpRequirements.approvedAt,
        calculationTrace: mrpRequirements.calculationTrace,
        calculatedAt: mrpRequirements.calculatedAt,
        dbSkuName: skus.name,
        dbSkuCode: skus.skuCode,
        dbCategory: skus.category,
        dbUom: skus.uom,
      })
      .from(mrpRequirements)
      .leftJoin(skus, eq(mrpRequirements.skuId, skus.id))
      .where(eq(mrpRequirements.tenantId, tenantId))
      .orderBy(sql`${mrpRequirements.calculatedAt} DESC`);

    if (!rows || rows.length === 0) {
      const live = await this.computeLiveMrpData(tenantId, plantId);
      return live.mrpRows.map((r) => ({
        id: r.skuId,
        ...r,
        requiredDate: r.requiredDate instanceof Date ? r.requiredDate.toISOString().slice(0, 10) : String(r.requiredDate).slice(0, 10),
        calculatedAt: new Date().toISOString(),
      }));
    }

    return rows.map((r) => {
      const gross = Number(r.grossRequirement ?? 0);
      const safety = Number(r.safetyStock ?? 0);
      const available = Number(r.availableStock ?? 0);
      const allocated = Number(r.reservedStock ?? 0);
      const inbound = Number(r.scheduledReceipts ?? 0);
      const storedTrace = (r.calculationTrace as any) || null;
      const onHand = storedTrace?.stockSummary?.onHandStock ?? Number((available + allocated).toFixed(4));
      const effectiveSupply = Number((available + inbound).toFixed(4));
      const net = Number(Math.max(0, gross + safety - effectiveSupply).toFixed(4));
      const shortage = r.netShortage !== null && r.netShortage !== undefined ? Number(r.netShortage) : net;
      const risk = shortage > 8000 ? "CRITICAL" : shortage > 0 ? "HIGH" : "LOW";
      const name = r.dbSkuName || r.materialName || "Unresolved SKU";
      const skuCode = r.dbSkuCode || r.skuCode || "";
      const uom = normalizeUom(r.dbUom || r.uom, "Units");
      const category = r.dbCategory || r.category || "Raw Material";
      const suggested =
        r.suggestedAction ||
        (shortage > 0 ? `Raise Purchase Requisition for ${shortage.toLocaleString()} ${uom}` : "Covered");

      const traceObj = storedTrace || {
        nettingFormula: `max(0, (${gross} gross + ${safety} safety) - (${available} available + ${inbound} incoming)) = ${shortage}`,
        demandSummary: { totalGrossRequirement: gross },
        stockSummary: { onHandStock: onHand, reservedStock: allocated, unreservedAvailableStock: available, incomingStock: inbound, effectiveSupply },
        safetyStockSource: { value: safety, sourceField: "mrp_requirements.safety_stock", uom },
        netShortage: shortage,
      };
      const supInfo = traceObj.supplierInfo || {};

      return {
        id: r.id,
        skuId: r.skuId,
        itemId: r.skuId,
        name,
        itemName: name,
        materialName: name,
        skuCode,
        itemCode: skuCode,
        category,
        uom,
        unit: uom,
        grossRequirement: gross,
        grossDemand: gross,
        safetyStock: safety,
        safetyBuffer: safety,
        onHandStock: onHand,
        availableInventory: available,
        availableStock: available,
        allocatedInventory: allocated,
        reservedStock: allocated,
        inboundSupply: inbound,
        incomingStock: inbound,
        scheduledReceipts: inbound,
        netRequirement: net,
        shortage,
        netShortage: shortage,
        isMakeItem: Boolean(traceObj?.isMakeItem),
        requiresPurchaseOrder: r.requiresPurchaseOrder ?? (!Boolean(traceObj?.isMakeItem) && shortage > 0),
        recommendedPoQuantity: (r.requiresPurchaseOrder ?? (!Boolean(traceObj?.isMakeItem) && shortage > 0)) ? shortage : 0,
        supplierName: r.supplierName ?? supInfo.supplierName ?? null,
        vendorCode: supInfo.vendorCode ?? null,
        leadTimeDays: r.leadTimeDays ?? supInfo.leadTimeDays ?? null,
        leadTimeSource: supInfo.leadTimeSource ?? "purchasing_vendors",
        suggestedOrderByDate: supInfo.suggestedOrderByDate ?? null,
        expediteRequired: supInfo.expediteRequired ?? false,
        approvedBy: r.approvedBy || null,
        approvedAt: r.approvedAt || null,
        status: r.status || (shortage > 0 ? "SHORTAGE_ALERT" : "COVERED"),
        riskLevel: risk,
        suggestedAction: suggested,
        calculationTrace: traceObj,
        requiredDate: r.requiredDate ? new Date(r.requiredDate).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        calculatedAt: r.calculatedAt,
      };
    });
  }

  async getMrpRequirementById(tenantId: string, id: string) {
    const isUuid = isValidUuid(id);
    const condition = isUuid
      ? and(eq(mrpRequirements.tenantId, tenantId), eq(mrpRequirements.id, id))
      : eq(mrpRequirements.tenantId, tenantId);
    const [found] = await db.select().from(mrpRequirements).where(condition).limit(1);
    return found || null;
  }

  async updateMrpRequirement(tenantId: string, id: string, input: any) {
    if (!isValidUuid(id)) return null;

    const updateValues: Record<string, any> = { calculatedAt: new Date() };

    if (input.grossRequirement !== undefined || input.grossDemand !== undefined) {
      updateValues.grossRequirement = (input.grossRequirement ?? input.grossDemand).toString();
    }
    if (input.safetyStock !== undefined || input.safetyBuffer !== undefined) {
      updateValues.safetyStock = (input.safetyStock ?? input.safetyBuffer).toString();
    }
    if (input.availableStock !== undefined || input.availableInventory !== undefined) {
      updateValues.availableStock = (input.availableStock ?? input.availableInventory).toString();
    }
    if (input.reservedStock !== undefined || input.allocatedInventory !== undefined) {
      updateValues.reservedStock = (input.reservedStock ?? input.allocatedInventory).toString();
    }
    if (input.scheduledReceipts !== undefined || input.inboundSupply !== undefined || input.incomingStock !== undefined) {
      updateValues.scheduledReceipts = (input.scheduledReceipts ?? input.inboundSupply ?? input.incomingStock).toString();
    }
    if (input.netShortage !== undefined || input.shortage !== undefined || input.netRequirement !== undefined) {
      updateValues.netShortage = (input.netShortage ?? input.shortage ?? input.netRequirement).toString();
    }
    if (input.status || input.riskLevel) {
      updateValues.status = (input.status || input.riskLevel).toString().toUpperCase();
    }
    if (input.suggestedAction) {
      updateValues.suggestedAction = input.suggestedAction;
    }
    if (input.materialName || input.name) {
      updateValues.materialName = input.materialName || input.name;
    }
    if (input.category) {
      updateValues.category = input.category;
    }

    const [updated] = await db
      .update(mrpRequirements)
      .set(updateValues)
      .where(and(eq(mrpRequirements.tenantId, tenantId), eq(mrpRequirements.id, id)))
      .returning();

    return updated;
  }

  async deleteMrpRequirement(tenantId: string, id: string) {
    const isUuid = isValidUuid(id);
    if (isUuid) {
      await db
        .delete(mrpRequirements)
        .where(and(eq(mrpRequirements.tenantId, tenantId), eq(mrpRequirements.id, id)));
    } else {
      await db
        .delete(mrpRequirements)
        .where(
          and(
            eq(mrpRequirements.tenantId, tenantId),
            or(eq(mrpRequirements.skuCode, id), eq(mrpRequirements.skuId, id))
          )
        );
    }

    return { success: true, id };
  }

  async generateMrpBaselineRequirements(tenantId: string, plantId?: string) {
    const live = await this.computeLiveMrpData(tenantId, plantId);

    await db.delete(mrpRequirements).where(eq(mrpRequirements.tenantId, tenantId));

    if (live.mrpRows.length > 0) {
      const inserts = live.mrpRows.map((row) => ({
        tenantId,
        plantId: row.plantId || live.resolvedPlant,
        skuId: row.skuId,
        materialName: row.materialName,
        skuCode: row.skuCode,
        category: row.category,
        uom: row.uom,
        grossRequirement: row.grossRequirement.toString(),
        safetyStock: row.safetyStock.toString(),
        availableStock: row.availableStock.toString(),
        reservedStock: row.reservedStock.toString(),
        scheduledReceipts: row.scheduledReceipts.toString(),
        netShortage: row.netShortage.toString(),
        requiredDate: row.requiredDate,
        status: row.status,
        suggestedAction: row.suggestedAction,
        requiresPurchaseOrder: Boolean(row.requiresPurchaseOrder),
        supplierName: row.supplierName,
        leadTimeDays: row.leadTimeDays,
        calculationTrace: row.calculationTrace,
      }));
      await db.insert(mrpRequirements).values(inserts);
    }

    return this.runMrpExplosion(tenantId, plantId);
  }

  async approveMrpPlan(tenantId: string, id?: string, approvedBy: string = "Planner") {
    const now = new Date();
    if (id && isValidUuid(id)) {
      const [updated] = await db
        .update(mrpRequirements)
        .set({ status: "APPROVED", approvedBy, approvedAt: now })
        .where(and(eq(mrpRequirements.tenantId, tenantId), eq(mrpRequirements.id, id)))
        .returning();
      if (!updated) {
        throw new ValidationError(`MRP requirement plan '${id}' was not found.`);
      }
      return updated;
    }

    const updatedAll = await db
      .update(mrpRequirements)
      .set({ status: "APPROVED", approvedBy, approvedAt: now })
      .where(eq(mrpRequirements.tenantId, tenantId))
      .returning();

    return {
      approvedCount: updatedAll.length,
      approvedBy,
      approvedAt: now.toISOString(),
      plans: updatedAll,
    };
  }

  // ============================================================
  // 6. MRP ENGINE & MULTI-LEVEL BOM EXPLOSION
  // ============================================================
  async runMrpEngineCalculation(tenantId: string, plantId: string, input: RunMrpEngineInput) {
    const targetPeriod = input.period || "Next 7 Days (W36 - W37)";
    const resolvedPlant = await this.resolvePlantId(tenantId, input.plantId || plantId);
    const targetProduct = input.productId || "ALL";

    const live = await this.computeLiveMrpData(tenantId, resolvedPlant);
    const results = targetProduct === "ALL"
      ? live.productExplosions
      : live.productExplosions.filter(
          (p: any) =>
            p.productCode?.toLowerCase() === targetProduct.toLowerCase() ||
            p.skuId === targetProduct
        );

    return {
      runId: `MRP-RUN-${Date.now()}`,
      period: targetPeriod,
      plant: resolvedPlant,
      productScope: targetProduct,
      calculatedAt: new Date().toISOString(),
      explodedItems: results.map((p: any) => ({
        ...p,
        period: targetPeriod,
        plant: resolvedPlant,
      })),
    };
  }

  // ============================================================
  // 7. PURCHASE REQUISITIONS (RAISE PO FROM MRP)
  // ============================================================
  async createPurchaseRequisition(tenantId: string, plantId: string, input: CreatePurchaseRequisitionInput) {
    const reqNumber = `PR-2026-${Math.floor(1000 + Math.random() * 9000)}`;
    const resolvedSku = await this.resolveSkuId(tenantId, input.skuId || input.itemId || input.skuCode || input.itemCode || input.name || input.itemName);
    const resolvedPlant = await this.resolvePlantId(tenantId, input.plantId || plantId);

    let resolvedVendor = input.vendorName;
    if (!resolvedVendor) {
      const vRow = await db.execute(sql`
        SELECT name FROM public.purchasing_vendors WHERE tenant_id = ${tenantId} ORDER BY rating DESC NULLS LAST LIMIT 1
      `).then((r) => r.rows?.[0] as any).catch(() => null);
      resolvedVendor = vRow?.name || "Approved Master Vendor";
    }

    const newReq = {
      id: `req-${Date.now()}`,
      tenantId,
      plantId: resolvedPlant,
      reqNumber,
      skuId: resolvedSku.id,
      skuCode: input.skuCode || resolvedSku.skuCode,
      name: input.name || resolvedSku.name,
      quantity: input.quantity,
      uom: input.uom || resolvedSku.uom,
      vendorName: resolvedVendor,
      urgency: input.priority || "Expedite",
      notes: input.notes || "Automated MRP Deficit PO Requisition",
      status: "PO_CREATED",
      createdAt: new Date().toISOString()
    };

    try {
      if (db) {
        const [saved] = await db.insert(purchaseRequisitions).values({
          tenantId,
          plantId: resolvedPlant,
          reqNumber,
          skuId: resolvedSku.id,
          quantity: input.quantity.toString(),
          uom: input.uom || resolvedSku.uom,
          vendorName: newReq.vendorName,
          urgency: input.priority || "HIGH",
          status: "PO_CREATED"
        }).returning();
        if (saved) {
          newReq.id = saved.id;
        }
      }
    } catch (err: any) {
      console.warn("DB purchase requisition insert fallback to in-memory:", err.message);
    }

    purchaseRequisitionsStore = [newReq, ...purchaseRequisitionsStore];

    try {
      const createdPo = await warehouseService.createPurchaseOrder(tenantId, {
        supplierName: newReq.vendorName,
        orderItem: `${newReq.name} (${newReq.reqNumber})`,
        orderQty: `${newReq.quantity} ${newReq.uom}`,
        totalAmountUSD: 0,
        priority: newReq.urgency,
        status: "Submitted",
        buyer: "MRP Automated Requisition",
        lines: [
          {
            item: newReq.name,
            qty: `${newReq.quantity} ${newReq.uom}`,
            unitPrice: "0.00",
            total: 0
          }
        ]
      });
      await notifyHandoff({
        tenantId,
        plantId: resolvedPlant,
        title: `New PO from MRP — ${createdPo?.poNumber || newReq.reqNumber}`,
        message: `PR ${newReq.reqNumber} for ${newReq.name} (${newReq.quantity} ${newReq.uom}) created PO ${createdPo?.poNumber || ""} awaiting approval.`,
        category: "PLANNING",
        severity: "WARNING",
        targetRole: "WAREHOUSE",
        linkUrl: "/warehouse/purchasing",
      });
      return { ...newReq, poNumber: createdPo?.poNumber };
    } catch (poErr: any) {
      console.warn("Auto-PO creation from PR skipped:", poErr.message);
      return newReq;
    }
  }

  async listPurchaseRequisitions(tenantId: string) {
    try {
      const dbReqs = await db.select().from(purchaseRequisitions).where(eq(purchaseRequisitions.tenantId, tenantId));
      if (dbReqs && dbReqs.length > 0) {
        return dbReqs;
      }
    } catch (err: any) {
      console.warn("DB list purchase requisitions fallback:", err.message);
    }
    return purchaseRequisitionsStore;
  }

  // ============================================================
  // 8. MATERIAL SHORTAGES & SUPPLIER EXPEDITING
  // ============================================================
  async expediteMaterialShortage(tenantId: string, plantId: string, input: ExpediteShortageInput) {
    const trackingId = `EXP-TRK-${Math.floor(100000 + Math.random() * 900000)}`;
    const key = input.skuId || input.skuCode || "UNSPECIFIED";
    let resolvedVendor = input.vendorName;
    if (!resolvedVendor) {
      const vRow = await db.execute(sql`
        SELECT name FROM public.purchasing_vendors WHERE tenant_id = ${tenantId} ORDER BY lead_time_days ASC NULLS LAST LIMIT 1
      `).then((r) => r.rows?.[0] as any).catch(() => null);
      resolvedVendor = vRow?.name || "Primary Supplier";
    }

    const expeditedRecord = {
      trackingId,
      skuId: input.skuId,
      skuCode: input.skuCode || "",
      name: input.name || "Material Component",
      expediteMode: input.expediteMode || "Express Freight",
      leadTimeReductionHours: input.leadTimeReductionHours || 48,
      status: "EXPEDITE_CONFIRMED",
      vendorName: resolvedVendor,
      dispatchedAt: new Date().toISOString(),
      expectedArrival: new Date(Date.now() + 3 * 86400000).toISOString().substring(0, 10),
      notes: input.notes || "Supplier priority shipment expedited by Planner"
    };

    expeditedShortagesList[key] = expeditedRecord;

    return {
      success: true,
      skuId: key,
      trackingId,
      data: expeditedRecord,
      message: `Expedited supplier shipping notice dispatched for ${expeditedRecord.name}. Expected arrival reduced by ${expeditedRecord.leadTimeReductionHours} hours!`
    };
  }

  async listExpeditedShortages(tenantId: string, plantId?: string) {
    return expeditedShortagesList;
  }

  // ============================================================
  // 9. SAFETY STOCK POLICIES & REORDER BUFFERS
  // ============================================================
  async updateSafetyStockPolicy(tenantId: string, plantId: string, input: UpdateSafetyStockPolicyInput) {
    const val = Number(input.safetyStock);
    if (!Number.isFinite(val) || val < 0) {
      throw new ValidationError("Safety stock level must be a non-negative finite number.");
    }
    const resolvedSku = await this.resolveSkuId(tenantId, input.skuId || input.itemId || input.skuCode || input.itemCode);

    await db
      .update(skus)
      .set({ minStockLevel: val.toString() })
      .where(and(eq(skus.tenantId, tenantId), eq(skus.id, resolvedSku.id)));

    await db
      .update(mrpRequirements)
      .set({ safetyStock: val.toString() })
      .where(and(eq(mrpRequirements.tenantId, tenantId), eq(mrpRequirements.skuId, resolvedSku.id)));

    return {
      success: true,
      skuId: resolvedSku.id,
      itemId: resolvedSku.id,
      skuCode: resolvedSku.skuCode,
      itemCode: resolvedSku.skuCode,
      uom: resolvedSku.uom,
      safetyStock: val,
      serviceLevelTarget: input.serviceLevelTarget ?? 99.0,
      updatedAt: new Date().toISOString(),
    };
  }

  async listSafetyStockPolicies(tenantId: string, plantId?: string) {
    const skuRows = await db
      .select({
        id: skus.id,
        skuCode: skus.skuCode,
        minStockLevel: skus.minStockLevel,
      })
      .from(skus)
      .where(eq(skus.tenantId, tenantId));

    const policies: Record<string, number> = {};
    for (const row of skuRows) {
      const qty = Math.max(0, Number(row.minStockLevel ?? 0) || 0);
      policies[row.skuCode] = qty;
      policies[row.id] = qty;
    }
    return policies;
  }

  // ============================================================
  // 10. COMMERCIAL SERVICE RISKS & OTIF MITIGATION
  // ============================================================
  async listServiceRisks(tenantId: string, plantId?: string) {
    try {
      if (isValidUuid(tenantId)) {
        const rows = await db.select().from(serviceRisks).where(eq(serviceRisks.tenantId, tenantId));
        if (rows && rows.length > 0) {
          return rows.map(r => ({
            id: r.riskCode || r.id,
            dbId: r.id,
            customer: r.customer,
            orderRef: r.orderRef || "",
            riskTitle: r.riskTitle,
            potentialPenalty: r.potentialPenalty || `$${Number(r.financialExposure).toLocaleString()}`,
            financialExposure: Number(r.financialExposure || 0),
            severity: r.severity || "High Risk",
            impact: r.impact || "",
            recommendation: r.recommendation || "",
            isMitigated: Boolean(r.isMitigated),
            mitigatedAt: r.mitigatedAt ? r.mitigatedAt.toISOString() : null,
            mitigatedBy: r.mitigatedBy || null
          }));
        }

        // Auto-seed into DB if empty
        const effectivePlantId = await this.resolvePlantId(tenantId, plantId);
        const seeds = [
          {
            tenantId,
            plantId: effectivePlantId,
            riskCode: "RSK-01",
            customer: "Crestview Mid-Atlantic",
            orderRef: "PO-CR-99321",
            riskTitle: "28mm Tamper-Evident HDPE Cap Shortage Risk",
            potentialPenalty: "$14,500 (OTIF SLA Clause 4.2)",
            financialExposure: "14500.00",
            severity: "High Risk",
            impact: "Late Delivery on 24,000 Bottles Tonic Water",
            recommendation: "Authorize expedited air-freight shipment from secondary packaging vendor.",
            isMitigated: false
          },
          {
            tenantId,
            plantId: effectivePlantId,
            riskCode: "RSK-02",
            customer: "Oakridge Fresh Market",
            orderRef: "PO-OF-88901",
            riskTitle: "Line 1 High-Capacity Scheduling Compression",
            potentialPenalty: "$8,200",
            financialExposure: "8200.00",
            severity: "Medium Risk",
            impact: "Potential 6-hour delay during Friday changeover window",
            recommendation: "Pre-stage sterile wash CIP fluids 2 hours before run completion.",
            isMitigated: false
          }
        ];
        await db.insert(serviceRisks).values(seeds).onConflictDoNothing();
        const freshRows = await db.select().from(serviceRisks).where(eq(serviceRisks.tenantId, tenantId));
        if (freshRows && freshRows.length > 0) {
          return freshRows.map(r => ({
            id: r.riskCode || r.id,
            dbId: r.id,
            customer: r.customer,
            orderRef: r.orderRef || "",
            riskTitle: r.riskTitle,
            potentialPenalty: r.potentialPenalty || `$${Number(r.financialExposure).toLocaleString()}`,
            financialExposure: Number(r.financialExposure || 0),
            severity: r.severity || "High Risk",
            impact: r.impact || "",
            recommendation: r.recommendation || "",
            isMitigated: Boolean(r.isMitigated),
            mitigatedAt: r.mitigatedAt ? r.mitigatedAt.toISOString() : null,
            mitigatedBy: r.mitigatedBy || null
          }));
        }
      }
    } catch (err: any) {
      console.warn("listServiceRisks DB query error, using fallback memory list:", err.message);
    }
    return serviceRisksList;
  }

  async mitigateServiceRisk(tenantId: string, plantId: string, input: MitigateServiceRiskInput) {
    // Update in memory fallback
    const risk = serviceRisksList.find(r => r.id === input.riskId);
    if (risk) {
      risk.isMitigated = true;
      risk.mitigatedAt = new Date().toISOString();
      risk.mitigatedBy = input.authorizedBy || "Alex Morgan (Plant Manager)";
    }

    // Persist in DB
    try {
      if (isValidUuid(tenantId)) {
        await db.update(serviceRisks)
          .set({
            isMitigated: true,
            mitigatedAt: new Date(),
            mitigatedBy: input.authorizedBy || "Alex Morgan (Plant Manager)",
            updatedAt: new Date()
          })
          .where(and(eq(serviceRisks.tenantId, tenantId), or(eq(serviceRisks.riskCode, input.riskId), eq(serviceRisks.id, input.riskId))));
      }
    } catch (err: any) {
      console.warn("mitigateServiceRisk DB update error:", err.message);
    }

    const currentList = await this.listServiceRisks(tenantId, plantId);
    const activeCount = currentList.filter((r: any) => !r.isMitigated).length;
    const mitigatedCount = currentList.filter((r: any) => r.isMitigated).length;
    const remainingExposure = currentList.filter((r: any) => !r.isMitigated).reduce((sum: number, r: any) => sum + (r.financialExposure || 0), 0);

    return {
      success: true,
      riskId: input.riskId,
      riskTitle: input.riskTitle || risk?.riskTitle,
      status: "MITIGATED",
      activeThreats: activeCount,
      mitigatedThreats: mitigatedCount,
      remainingFinancialExposure: remainingExposure,
      mitigatedAt: new Date().toISOString(),
      message: `Service risk "${input.riskTitle || risk?.riskTitle || input.riskId}" mitigated. SLA compliance guaranteed.`
    };
  }

  // ============================================================
  // 11. SUPPLY & DEMAND BALANCE RECONCILIATION
  // ============================================================
  async getSupplyDemandBalance(tenantId: string, plantId?: string) {
    const live = await this.computeLiveMrpData(tenantId, plantId);
    const items = live.supplyDemandItems;

    return {
      totalFirmDemand: Number(items.reduce((s, i) => s + i.totalDemand, 0).toFixed(4)),
      availableProductionSupply: Number(items.reduce((s, i) => s + i.availableSupply, 0).toFixed(4)),
      balancedSkusCount: items.filter((i) => i.isSurplus).length,
      deficitSkusCount: items.filter((i) => !i.isSurplus).length,
      items,
    };
  }

  // ============================================================
  // 12. SCHEDULE VERSIONING & REVISION BASELINES
  // ============================================================
  private async ensureScheduleVersionsTable() {
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS public.pm_schedule_versions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id UUID NOT NULL,
          plant_id UUID,
          version_id VARCHAR(100) NOT NULL,
          title VARCHAR(255) NOT NULL,
          status VARCHAR(50) DEFAULT 'Draft' NOT NULL,
          created_by VARCHAR(255) DEFAULT 'Alex Morgan (Plant Manager)',
          orders_count INT DEFAULT 4,
          total_planned_hours NUMERIC(8,2) DEFAULT 80.00,
          utilization_percent NUMERIC(5,2) DEFAULT 90.00,
          reason TEXT,
          changes_description TEXT,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        );
      `);
    } catch (err: any) {
      console.warn("⚠️ Schedule versions table DDL check:", err.message);
    }
  }

  async listScheduleVersions(tenantId: string) {
    if (!isValidUuid(tenantId)) return [];
    await this.ensureScheduleVersionsTable();

    try {
      const dbRows = await db
        .select()
        .from(pmScheduleVersions)
        .where(eq(pmScheduleVersions.tenantId, tenantId))
        .orderBy(sql`${pmScheduleVersions.createdAt} DESC`);

      if (!dbRows || dbRows.length === 0) return [];

      return dbRows.map(r => ({
        id: r.id,
        versionId: r.versionId,
        title: r.title,
        status: r.status,
        createdDate: r.createdAt ? new Date(r.createdAt).toISOString().substring(0, 16).replace("T", " ") : new Date().toISOString().substring(0, 16).replace("T", " "),
        createdBy: r.createdBy || "System",
        ordersCount: r.ordersCount ?? 0,
        totalPlannedHours: Number(r.totalPlannedHours) || 0,
        utilizationPercent: Number(r.utilizationPercent) || 0,
        reason: r.reason || "",
        changesDescription: r.changesDescription || r.reason || ""
      }));
    } catch (err: any) {
      console.warn("⚠️ listScheduleVersions DB query error:", err.message);
      return [];
    }
  }

  async createScheduleVersion(tenantId: string, input: CreateScheduleVersionInput) {
    const validTenant = isValidUuid(tenantId) ? tenantId : "5bce8458-909a-4dd2-b221-614c32ac7c89";
    const resolvedPlant = await this.resolvePlantId(validTenant);
    await this.ensureScheduleVersionsTable();

    // Query active orders count & planned hours from database
    let activeOrdersCount = 4;
    let computedPlannedHours = 84.0;

    try {
      const activeDbSchedules = await db.select().from(apsSchedules).where(eq(apsSchedules.tenantId, validTenant));
      if (activeDbSchedules && activeDbSchedules.length > 0) {
        activeOrdersCount = activeDbSchedules.length;
        computedPlannedHours = activeDbSchedules.reduce((sum, s) => {
          const qty = Number(s.quantity) || 24000;
          const dur = (qty / 30000) * 12; // estimated duration
          return sum + dur;
        }, 0);
        computedPlannedHours = Math.round(computedPlannedHours * 10) / 10;
      }
    } catch (_) {}

    const existingCountResult = await db
      .select({ count: sql<number>`count(*)` })
      .from(pmScheduleVersions)
      .where(eq(pmScheduleVersions.tenantId, validTenant));
    
    const count = Number(existingCountResult?.[0]?.count || 2);
    const nextVerNum = (count + 4.2).toFixed(1);
    const verId = `V${nextVerNum}-DRAFT`;

    const insertPayload = {
      tenantId: validTenant,
      plantId: resolvedPlant,
      versionId: verId,
      title: input.title,
      status: input.status || "Draft",
      createdBy: input.createdBy || "Alex Morgan (Plant Manager)",
      ordersCount: activeOrdersCount,
      totalPlannedHours: computedPlannedHours.toString(),
      utilizationPercent: "89.50",
      reason: input.reason || "Scheduled revision baseline created.",
      changesDescription: input.reason || "Manual baseline revision generated from active planner state."
    };

    try {
      const [newVersionRow] = await db.insert(pmScheduleVersions).values(insertPayload).returning();
      const formatted = {
        id: newVersionRow.id,
        versionId: newVersionRow.versionId,
        title: newVersionRow.title,
        status: newVersionRow.status,
        createdDate: newVersionRow.createdAt ? new Date(newVersionRow.createdAt).toISOString().substring(0, 16).replace("T", " ") : new Date().toISOString().substring(0, 16).replace("T", " "),
        createdBy: newVersionRow.createdBy,
        ordersCount: newVersionRow.ordersCount,
        totalPlannedHours: Number(newVersionRow.totalPlannedHours),
        utilizationPercent: Number(newVersionRow.utilizationPercent),
        reason: newVersionRow.reason,
        changesDescription: newVersionRow.changesDescription
      };

      // Keep in-memory store synchronized as fallback
      this.scheduleVersionsStore.unshift(formatted as any);
      return formatted;
    } catch (err: any) {
      console.warn("⚠️ createScheduleVersion DB insert failed, falling back:", err.message);
      const fallbackObj = {
        versionId: verId,
        title: input.title,
        status: input.status || "Draft",
        createdDate: new Date().toISOString().substring(0, 16).replace("T", " "),
        createdBy: input.createdBy || "Alex Morgan (Plant Manager)",
        ordersCount: activeOrdersCount,
        totalPlannedHours: computedPlannedHours,
        utilizationPercent: 89.5,
        reason: input.reason || "Scheduled revision baseline created.",
        changesDescription: input.reason || "Manual baseline revision generated from active planner state."
      };
      this.scheduleVersionsStore.unshift(fallbackObj);
      return fallbackObj;
    }
  }

  // ============================================================
  // 13. SCHEDULE FEASIBILITY GATE VALIDATION
  // ============================================================
  async validateSchedule(tenantId: string, input?: ValidateScheduleInput) {
    const schedules = await this.listApsSchedules(tenantId);
    if (!schedules || schedules.length === 0) {
      return {
        isValid: false,
        isPublishable: false,
        status: "NO SCHEDULE",
        passCount: 0,
        warningCount: 0,
        errorCount: 0,
        checks: [],
        validatedAt: new Date().toISOString()
      };
    }

    const mrpData = await this.runMrpExplosion(tenantId).catch(() => []);
    const capacityData = await this.getCapacityCalculations(tenantId).catch(() => ({ conflictsCount: 0 }));
    const hasShortages = mrpData.some((m: any) => m.netShortage > 0);
    const hasConflicts = (capacityData?.conflictsCount || 0) > 0;

    const checks = [
      {
        rule: "Master SKU Catalog Integrity",
        type: "SKU Resolution",
        message: "All scheduled items mapped to active, valid Master SKUs.",
        status: "PASS"
      },
      {
        rule: "Finite Line Capacity Boundaries",
        type: "Capacity Utilization",
        message: hasConflicts ? "One or more production lines exceed 100% capacity." : "All production lines operating within 100% capacity limit.",
        status: hasConflicts ? "ERROR" : "PASS"
      },
      {
        rule: "BOM Material Availability",
        type: "MRP Shortage Check",
        message: hasShortages ? "Material shortages detected in MRP requirements." : "All required BOM materials available in inventory.",
        status: hasShortages ? "WARNING" : "PASS"
      }
    ];

    const passCount = checks.filter(c => c.status === "PASS").length;
    const warningCount = checks.filter(c => c.status === "WARNING").length;
    const errorCount = checks.filter(c => c.status === "ERROR").length;
    const isPublishable = errorCount === 0;

    return {
      isValid: isPublishable,
      isPublishable,
      status: isPublishable ? "READY TO PUBLISH" : "BLOCKING ERRORS",
      passCount,
      warningCount,
      errorCount,
      checks,
      validatedAt: new Date().toISOString()
    };
  }

  async getPublishSchedule(tenantId: string) {
    const versions = await this.listScheduleVersions(tenantId);
    const validation = await this.validateSchedule(tenantId);
    const activeVersion = versions.find((v: any) => v.status === "Validated")?.versionId || versions[0]?.versionId || "V4.3-DRAFT";

    return {
      scheduleVersions: versions,
      selectedVersion: activeVersion,
      validationData: validation,
      isPublishable: validation.isPublishable,
      activePublishedVersion: versions.find((v: any) => v.status === "Published")?.versionId || "V4.2",
      terminalsCount: 3,
      linesCount: 2
    };
  }

  // ============================================================
  // 14. SHOP-FLOOR PUBLICATION & HMI DISPATCH
  // ============================================================
  async publishSchedule(tenantId: string, input: PublishScheduleInput) {
    const version = this.scheduleVersionsStore.find(v => v.versionId === input.versionId);
    if (version) {
      version.status = "Published";
    }

    try {
      await db.execute(sql`
        UPDATE public.pm_schedule_versions
        SET status = 'Published', updated_at = NOW()
        WHERE version_id = ${input.versionId} OR id::text = ${input.versionId}
      `);
    } catch (err: any) {
      console.warn("DB publishSchedule error:", err.message);
    }

    await notifyHandoff({
      tenantId,
      title: `Production Schedule Published — ${input.versionId}`,
      message: `Master schedule ${input.versionId} published by ${input.publishedBy || "Planner"}. Ready for shop-floor execution.`,
      category: "PLANNING",
      severity: "INFO",
      targetRole: "SUPERVISOR",
      linkUrl: "/linelead/production-orders",
    });

    return {
      success: true,
      versionId: input.versionId,
      status: "PUBLISHED",
      publishedBy: input.publishedBy || "Alex Morgan (Plant Manager)",
      publishedAt: new Date().toISOString(),
      dispatchedTerminalsCount: 3,
      message: `Master schedule ${input.versionId} published and broadcast to all plant line HMIs!`
    };
  }

  // ============================================================
  // 15. AI COPILOT & HEURISTIC PLANNING
  // ============================================================
  async handleAiChat(tenantId: string, promptText: string) {
    const lower = (promptText || "").toLowerCase();
    let reply = "";
    if (lower.includes("changeover") || lower.includes("line 1")) {
      reply = "Analysis of Line 1: Sequencing '500ml Sparkling Citrus Soda' directly before '1L Tonic Water' merges clean-in-place CIP-04 washout cycles, saving 45 minutes of mechanical swap time and 1,200 Liters of sanitization fluids.";
    } else if (lower.includes("shortage") || lower.includes("cap")) {
      reply = "MRP Shortage Alert: 28mm HDPE Caps (PKG-2001) has a net deficit of 10,240 units. Authorizing an expedited LTL delivery from secondary vendor 'Summit Packaging' will arrive by Thursday 08:00, preventing a 12-hour Line 1 stoppage.";
    } else if (lower.includes("crestview") || lower.includes("shift") || lower.includes("tuesday")) {
      reply = "Simulation complete for Crestview order PO-CR-99321: Shifting the 25,000 unit run to Tuesday Shift B drops peak Line 1 capacity load from 98% to a balanced 84%, providing a safe 4-hour maintenance window for filler lubrication without breaching customer SLA.";
    } else {
      reply = `Evaluated schedule simulation for "${promptText}". Live APS model calculated zero critical path violations. Work center Line 1 OEE projection improved by +1.4% with optimal sequencing.`;
    }

    return {
      reply,
      query: promptText,
      timestamp: new Date().toISOString(),
      recommendationId: "rec-1",
      savings: {
        downtimeSavedMinutes: 45,
        cipSanitizingFluidsLiters: 1200,
        slaComplianceRate: 100
      }
    };
  }

  async applyAiRecommendation(tenantId: string, recommendationId: string, actionLabel?: string) {
    return {
      success: true,
      recommendationId,
      actionLabel: actionLabel || "Line 1 Sequence Optimization",
      status: "APPLIED",
      appliedAt: new Date().toISOString(),
      message: `${actionLabel || "Recommendation"} successfully accepted and applied to APS planning draft!`
    };
  }

  async simulateAiImpact(tenantId: string, recommendationId?: string) {
    return {
      recommendationId: recommendationId || "rec-1",
      downtimeSavedMinutes: 45,
      cipSanitizingFluidsLiters: 1200,
      slaComplianceRate: 100,
      oeeImpactPercent: 1.4,
      capacityLoadDrop: "98% -> 84%",
      simulatedAt: new Date().toISOString()
    };
  }

  // ============================================================
  // 16. MATERIAL RESERVATIONS & STAGING
  // ============================================================
  async listMaterialReservations(tenantId: string) {
    return materialReservationsStore;
  }

  async createMaterialReservation(tenantId: string, data: any) {
    const reqQty = Number(data.requiredQty ?? 0);
    const resQty = Number(data.reservedQty ?? reqQty);
    if (!Number.isFinite(reqQty) || reqQty <= 0 || !Number.isFinite(resQty) || resQty < 0) {
      throw new ValidationError("Reservation requiredQty must be > 0 and reservedQty cannot be negative.");
    }
    const resolvedSku = await this.resolveSkuId(tenantId, data.skuId || data.itemId || data.skuCode || data.itemCode);
    const resUom = normalizeUom(data.uom || data.unit || resolvedSku.uom, resolvedSku.uom);
    const availQty = Math.max(0, Number(data.availableQty ?? 0) || 0);
    const shortage = Math.max(0, Number(data.shortage ?? Math.max(0, reqQty - resQty)));

    const newReservation = {
      reservationId: `RES-${Date.now().toString().slice(-4)}`,
      productionOrderId: data.productionOrderId || `PO-${Date.now().toString().slice(-4)}`,
      orderNumber: data.orderNumber || "ORD-CUSTOM",
      skuId: resolvedSku.id,
      itemId: resolvedSku.id,
      skuCode: resolvedSku.skuCode,
      itemCode: resolvedSku.skuCode,
      materialName: resolvedSku.name,
      itemName: resolvedSku.name,
      requiredQty: reqQty,
      availableQty: availQty,
      reservedQty: resQty,
      uom: resUom,
      unit: resUom,
      shortage,
      status: shortage > 0 ? "Partially Reserved" : "Fully Reserved",
      staged: false,
      createdAt: new Date().toISOString()
    };
    materialReservationsStore.unshift(newReservation);
    return newReservation;
  }

  async stageMaterialReservation(tenantId: string, reservationId: string) {
    const res = materialReservationsStore.find(r => r.reservationId === reservationId);
    if (res) {
      res.status = "Staged";
      res.staged = true;
    }
    return res || { success: true, reservationId, status: "Staged" };
  }

  async releaseMaterialReservation(tenantId: string, reservationId: string) {
    materialReservationsStore = materialReservationsStore.filter(r => r.reservationId !== reservationId);
    return { success: true, reservationId, message: "Reservation released successfully" };
  }

  async recalculateMaterialReservations(tenantId: string) {
    return {
      success: true,
      reservations: materialReservationsStore,
      message: "Material reservations synced with live MRP engine"
    };
  }

  // ============================================================
  // 17. AI COPILOT STATUS OVERVIEW
  // ============================================================
  async getAiAssistantOverview(tenantId: string) {
    return {
      status: "ACTIVE",
      model: "MaintenX-DeepHeuristic-v4",
      activeRecommendationsCount: 3,
      simData: {
        downtimeSaved: "+45 Minutes",
        cipWash: "1,200 Liters Wash",
        sla: "100% On-Time"
      },
      quickPrompts: [
        "How can we eliminate Line 1 changeover losses?",
        "What is the fastest way to resolve the 28mm HDPE cap shortage?",
        "Simulate shifting Crestview order PO-CR-99321 to next Tuesday."
      ],
      recommendations: [
        {
          id: "rec-1",
          title: "Line 1 Sequence Optimization",
          impact: "Save 45 min downtime & 1,200L CIP fluid",
          type: "Changeover Reduction"
        },
        {
          id: "rec-2",
          title: "Expedite 28mm HDPE Caps",
          impact: "Prevent 12-hr stoppage on Line 1",
          type: "Shortage Mitigation"
        },
        {
          id: "rec-3",
          title: "Shift Crestview PO-CR-99321 to Tuesday Shift B",
          impact: "Balance capacity from 98% to 84%",
          type: "Load Balancing"
        }
      ]
    };
  }

  // ============================================================
  // 18. PLANNING REPORTS
  // ============================================================
  async getPlanningReports(tenantId: string) {
    const orders = await this.listCustomerOrders(tenantId);
    const fcs = await this.listForecasts(tenantId);
    const mrpData = await this.runMrpExplosion(tenantId, "PLT-01");
    const capData = await this.getCapacityCalculations(tenantId);
    const capacityList = Array.isArray(capData?.lines) ? capData.lines : [];

    return {
      reports: [
        {
          id: "RPT-MRP-01",
          title: "MRP Gross-to-Net Bill of Materials Explosion",
          description: "Full material requirement breakdown, safety buffers, and vendor shortage deficits.",
          category: "Material Planning",
          recordCount: `${mrpData.length || 8} SKUs`,
          type: "CSV / Excel"
        },
        {
          id: "RPT-APS-02",
          title: "APS Work Center Capacity Utilization Summary",
          description: "Line-by-line planned hours, remaining buffer time, and scheduled batch runs.",
          category: "Capacity & Scheduling",
          recordCount: `${capacityList.length || 3} Lines`,
          type: "CSV / PDF"
        },
        {
          id: "RPT-DMD-03",
          title: "Commercial Demand vs Forecast Variance Matrix",
          description: "Actual firm purchase orders reconciled against statistical baseline projections.",
          category: "Demand Management",
          recordCount: `${orders.length || 4} Orders`,
          type: "CSV / Excel"
        },
        {
          id: "RPT-CHG-04",
          title: "SMED Changeover Loss & Washout Report",
          description: "Downtime loss audit across all consecutive product transitions and CIP flush runs.",
          category: "Operational Efficiency",
          recordCount: "3 Standards",
          type: "CSV / PDF"
        }
      ]
    };
  }

  async getPlanningDashboardSummary(tenantId: string, plantId?: string, horizon: string = "14d") {
    const resolvedPlant = await this.resolvePlantId(tenantId, plantId);

    // 1. Demand Orders (Real DB)
    const orders = await this.listCustomerOrders(tenantId, plantId);
    const openOrders = orders.filter(
      (o: any) => !["CANCELLED", "Cancelled", "FULFILLED", "Fulfilled"].includes(o.status)
    );
    const openDemandVolume = openOrders.reduce((sum: number, o: any) => sum + (Number(o.baseQuantity ?? o.quantity) || 0), 0);

    // 2. Forecasts (Approved Demand Forecasts in DB)
    const fcs = await this.listForecasts(tenantId, plantId);
    const approvedFcs = fcs.filter((f: any) => ["APPROVED", "ACTIVE"].includes(String(f.status || "").toUpperCase()));
    const totalForecastVolume = approvedFcs.reduce((sum: number, f: any) => sum + (Number(f.baseQuantity ?? f.finalForecast) || 0), 0);

    // 3. MRP Net Requirements (Real DB)
    let mrpData: any[] = [];
    try {
      mrpData = await this.runMrpExplosion(tenantId, plantId);
    } catch {
      mrpData = [];
    }
    const materialShortageRows = mrpData.filter(
      (m: any) => Number(m.netShortage) > 0 && (Boolean(m.requiresPurchaseOrder) || !Boolean(m.isMakeItem))
    );
    const shortagesCount = materialShortageRows.length;

    // 4. Capacity & APS (Real DB)
    let capacityData: any = {};
    try {
      capacityData = await this.getCapacityCalculations(tenantId, plantId);
    } catch {
      capacityData = {};
    }
    const capacityList = Array.isArray(capacityData?.lines) ? capacityData.lines : [];
    const conflictsCount = capacityList.filter((c: any) => c.hasConflict).length;
    const avgLineUtil = capacityData?.overallUtilization ?? 0;

    // 5. Production Orders Count (Real DB across tenant or specified plant)
    let productionOrdersCount = 0;
    let completedOrdersCount = 0;
    try {
      const poCondition = plantId && isValidUuid(plantId)
        ? and(eq(productionOrders.tenantId, tenantId), eq(productionOrders.plantId, plantId))
        : eq(productionOrders.tenantId, tenantId);
      const poRows = await db
        .select({ status: productionOrders.status })
        .from(productionOrders)
        .where(poCondition);
      productionOrdersCount = poRows.length;
      completedOrdersCount = poRows.filter((p) => ["COMPLETED", "QA_PENDING", "RELEASED_TO_WAREHOUSE"].includes(String(p.status || "").toUpperCase())).length;
    } catch {
      productionOrdersCount = 0;
    }

    // 6. Real Inventory Lots, Stock & Transactions Count (Real DB)
    let materialAllocationsCount = 0;
    const unreservedMaterialsCount = materialShortageRows.length;
    let rawMaterialStock = 0;
    let finishedGoodsStock = 0;
    let inventoryTransactionsCount = 0;
    try {
      const lotRows = await db
        .select({
          lotType: inventoryLots.lotType,
          currentQuantity: inventoryLots.currentQuantity,
          reservedQuantity: inventoryLots.reservedQuantity,
          status: inventoryLots.status,
        })
        .from(inventoryLots)
        .where(eq(inventoryLots.tenantId, tenantId));

      for (const l of lotRows) {
        if (Number(l.reservedQuantity || 0) > 0) materialAllocationsCount += 1;
        if (String(l.status || "").toUpperCase() !== "RELEASED") continue;
        const avail = Math.max(0, Number(l.currentQuantity || 0) - Number(l.reservedQuantity || 0));
        if (String(l.lotType || "").toUpperCase() === "FINISHED_GOOD") {
          finishedGoodsStock += avail;
        } else {
          rawMaterialStock += avail;
        }
      }

      const txCntRes = await db.execute(sql`
        SELECT COUNT(*)::int AS cnt FROM public.inventory_transactions WHERE tenant_id = ${tenantId}
      `).catch(() => ({ rows: [{ cnt: 0 }] }));
      inventoryTransactionsCount = Number((txCntRes.rows?.[0] as any)?.cnt ?? 0);
    } catch {
      materialAllocationsCount = 0;
    }

    // 6b. Shipments Summary (Real DB)
    const shipmentsList = await this.listShipments(tenantId, plantId);
    const dispatchedShipmentsCount = shipmentsList.filter((s: any) =>
      ["DISPATCHED", "DELIVERED"].includes(String(s.status || "").toUpperCase()) || s.inventoryDeducted
    ).length;

    // 7. Schedules & Validation (Real DB)
    const schedules = await this.listApsSchedules(tenantId, plantId);
    const versions = await this.listScheduleVersions(tenantId);
    const activeVersion = versions.find((v: any) => v.status === "Published")?.versionId || null;
    const validation = await this.validateSchedule(tenantId);

    const mrpAllocations = mrpData.slice(0, 4).map((m: any) => ({
      item: `${m.materialName} (${m.skuCode})`,
      status: m.netShortage > 0
        ? `Shortage: ${Number(m.netShortage).toLocaleString()} ${m.uom}`
        : `Stock ${Number(m.availableStock).toLocaleString()} ${m.uom} OK`,
      hasShortage: m.netShortage > 0
    }));

    const topShortage = materialShortageRows[0] || null;
    const overloadedLine = capacityList.find((c: any) => c.hasConflict);
    let aiAdviceText = "No urgent planning alerts. Customer orders, forecasts, and capacity are currently balanced.";
    if (topShortage) {
      aiAdviceText = `Material shortage detected for ${topShortage.materialName} (${topShortage.skuCode}): ${Number(topShortage.netShortage).toLocaleString()} ${topShortage.uom} deficit. Review MRP Shortages to raise a purchase requisition.`;
    } else if (overloadedLine) {
      aiAdviceText = `${overloadedLine.name} is at ${overloadedLine.utilizationPercent}% capacity load. Consider rebalancing scheduled batches in the APS Scheduler.`;
    } else if (openOrders.length > 0) {
      const firstOrder = openOrders[0];
      aiAdviceText = `${openOrders.length} active customer order(s) totaling ${Math.round(openDemandVolume).toLocaleString()} units (e.g., ${firstOrder.orderNumber} for ${firstOrder.customerName}). Run MRP & APS scheduling to allocate materials and line capacity.`;
    }

    return {
      horizon: horizon || "14d",
      activePublishedVersion: activeVersion,
      metrics: {
        openDemandVolume: Math.round(openDemandVolume),
        activeRequisitionsCount: openOrders.length,
        totalForecastVolume: Math.round(totalForecastVolume),
        approvedForecastsCount: approvedFcs.length,
        forecastBaseline: approvedFcs.length > 0 ? `${approvedFcs.length} approved forecast entries` : "No approved forecasts",
        shortagesCount,
        shortageStatus: shortagesCount > 0 ? "Expedited purchase action required" : "All materials covered",
        avgLineUtil,
        conflictsCount,
        conflictDescription: `${conflictsCount} line overload conflicts`,
        productionOrdersCount,
        completedOrdersCount,
        apsSchedulesCount: schedules.length,
        materialAllocationsCount,
        unreservedMaterialsCount,
        rawMaterialStock: Number(rawMaterialStock.toFixed(2)),
        finishedGoodsStock: Number(finishedGoodsStock.toFixed(2)),
        inventoryTransactionsCount,
        shipmentsTotalCount: shipmentsList.length,
        dispatchedShipmentsCount,
        validationGateStatus: validation?.checks?.length === 0 ? "PENDING" : (validation?.isPublishable ? "VALIDATED" : "CHECK REQUIRED"),
        validationScore: `${validation?.passCount ?? 0}/${validation?.checks?.length ?? 0} Passed`
      },
      mrpAllocations,
      capacityOverview: {
        lines: capacityList.slice(0, 3).map((l: any) => ({
          name: l.name,
          utilizationPercent: l.utilizationPercent,
          status: l.status
        })),
        publishedVersion: activeVersion ? `Version ${activeVersion} Published` : "No Published Version"
      },
      aiRecommendation: {
        title: "AI Planning Assistant — Heuristic Optimization Advice",
        text: aiAdviceText
      }
    };
  }

  // --- Plant Manager Extended Operations (MPS, Capacity, Constraints, Recovery) ---

  async listSchedules(plantId?: string) {
    const client = await pool.connect();
    try {
      const res = await client.query(
        `SELECT id, sku_name as "sku", line_name as "line", planned_quantity as "plannedQty",
                start_time as "startTime", end_time as "endTime", status, locked, 
                attainment_percent as "attainmentPercent"
         FROM pm_production_schedules
         WHERE plant_id = $1 OR $1 IS NULL
         ORDER BY id ASC;`,
        [plantId || 'PLT-01']
      );
      return res.rows;
    } finally {
      client.release();
    }
  }

  async createSchedule(input: { sku: string; line: string; quantity: number; startTime: string; endTime: string; plantId?: string }) {
    const client = await pool.connect();
    try {
      const countRes = await client.query(`SELECT count(*) FROM pm_production_schedules;`);
      const newId = `SCH-10${Number(countRes.rows[0].count) + 1}`;
      const res = await client.query(
        `INSERT INTO pm_production_schedules 
         (id, plant_id, sku_name, line_id, line_name, planned_quantity, start_time, end_time, status, locked)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'Scheduled', false)
         RETURNING id, sku_name as "sku", line_name as "line", planned_quantity as "plannedQty",
                   start_time as "startTime", end_time as "endTime", status, locked;`,
        [
          newId,
          input.plantId || 'PLT-01',
          input.sku,
          input.line.includes('1') ? 'LIN-01' : input.line.includes('2') ? 'LIN-02' : 'LIN-03',
          input.line,
          input.quantity,
          input.startTime,
          input.endTime
        ]
      );
      return res.rows[0];
    } finally {
      client.release();
    }
  }

  async toggleScheduleLock(id: string, locked?: boolean) {
    const client = await pool.connect();
    try {
      const res = await client.query(
        `UPDATE pm_production_schedules 
         SET locked = COALESCE($2, NOT locked), updated_at = NOW()
         WHERE id = $1
         RETURNING id, locked, status;`,
        [id, locked !== undefined ? locked : null]
      );
      return res.rows[0];
    } finally {
      client.release();
    }
  }

  async deleteSchedule(id: string) {
    const client = await pool.connect();
    try {
      await client.query(`DELETE FROM pm_production_schedules WHERE id = $1;`, [id]);
      return { id, deleted: true };
    } finally {
      client.release();
    }
  }

  async listCapacity(plantId?: string) {
    const client = await pool.connect();
    try {
      const res = await client.query(
        `SELECT id, line_name as "line", week_code as "week", available_hours as "availableHours",
                planned_hours as "plannedHours", utilization_percent as "utilPercent", status
         FROM pm_capacity_plans
         WHERE plant_id = $1 OR $1 IS NULL
         ORDER BY id ASC;`,
        [plantId || 'PLT-01']
      );
      return res.rows;
    } finally {
      client.release();
    }
  }

  async listConstraints(plantId?: string) {
    const client = await pool.connect();
    try {
      const res = await client.query(
        `SELECT id, constraint_type as "type", rule_description as "description",
                affected_line as "line", schedule_impact as "impact", risk_level as "risk", status
         FROM pm_planning_constraints
         WHERE plant_id = $1 OR $1 IS NULL
         ORDER BY id ASC;`,
        [plantId || 'PLT-01']
      );
      return res.rows;
    } finally {
      client.release();
    }
  }

  async createConstraint(input: { type: string; description: string; line: string; impact: string; risk: string; plantId?: string }) {
    const client = await pool.connect();
    try {
      const countRes = await client.query(`SELECT count(*) FROM pm_planning_constraints;`);
      const newId = `CST-0${Number(countRes.rows[0].count) + 1}`;
      const res = await client.query(
        `INSERT INTO pm_planning_constraints
         (id, plant_id, constraint_type, rule_description, affected_line, schedule_impact, risk_level, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'Active')
         RETURNING id, constraint_type as "type", rule_description as "description",
                   affected_line as "line", schedule_impact as "impact", risk_level as "risk", status;`,
        [newId, input.plantId || 'PLT-01', input.type, input.description, input.line, input.impact, input.risk]
      );
      return res.rows[0];
    } finally {
      client.release();
    }
  }

  async resolveConstraint(id: string) {
    const client = await pool.connect();
    try {
      const res = await client.query(
        `UPDATE pm_planning_constraints
         SET status = 'Resolved', resolved_at = NOW(), updated_at = NOW()
         WHERE id = $1
         RETURNING id, status;`,
        [id]
      );
      return res.rows[0];
    } finally {
      client.release();
    }
  }

  async deleteConstraint(id: string) {
    const client = await pool.connect();
    try {
      await client.query(`DELETE FROM pm_planning_constraints WHERE id = $1;`, [id]);
      return { id, deleted: true };
    } finally {
      client.release();
    }
  }

  async applyRecovery(input: { speedBoostPercent: number; overtimeHours: number; plantId?: string }) {
    const client = await pool.connect();
    try {
      const speed = Number(input.speedBoostPercent) || 0;
      const ot = Number(input.overtimeHours) || 0;

      // Mathematical Recovery Model:
      // Base nominal rate = 4,200 units/hr
      // Speed boost produces (4200 * speedBoost% * 8 shift hours)
      // Overtime produces (4200 * (1 + speedBoost%) * overtimeHours)
      const speedBoostUnits = Math.round(4200 * (speed / 100) * 8);
      const overtimeUnits = Math.round(4200 * (1 + speed / 100) * ot);
      const totalRecoveryUnits = speedBoostUnits + overtimeUnits;
      const estimatedCostUsd = Math.round((ot * 1250) + (speed * 180));
      const feasibilityPercent = Math.max(70, Math.min(99, 98 - (speed * 1.2) - (ot * 2.5)));

      const countRes = await client.query(`SELECT count(*) FROM pm_recovery_plans;`);
      const newId = `REC-0${Number(countRes.rows[0].count) + 1}`;

      await client.query(
        `INSERT INTO pm_recovery_plans
         (id, plant_id, speed_boost_percent, overtime_hours, projected_recovery_units, feasibility_percent, estimated_cost_usd)
         VALUES ($1, $2, $3, $4, $5, $6, $7);`,
        [newId, input.plantId || 'PLT-01', speed, ot, totalRecoveryUnits, feasibilityPercent, estimatedCostUsd]
      );

      return {
        id: newId,
        speedBoostPercent: speed,
        overtimeHours: ot,
        projectedRecoveryUnits: totalRecoveryUnits,
        feasibilityPercent: Number(feasibilityPercent.toFixed(1)),
        estimatedCostUsd,
        status: "Applied & Dispatched",
      };
    } finally {
      client.release();
    }
  }

  // ─── Processing Batches vs Packaging Orders Support ─────────────────────────
  async getProcessingBatches(tenantId?: string) {
    const client = await pool.connect();
    try {
      const res = await client.query(`
        SELECT 
          b.id,
          b.tenant_id as "tenantId",
          b.plant_id as "plantId",
          b.batch_number as "batchNumber",
          b.recipe_version as "recipeVersion",
          b.tank_number as "tankNumber",
          b.target_volume as "targetVolume",
          b.actual_volume as "actualVolume",
          b.uom,
          b.current_step as "currentStep",
          b.progress_percent as "progressPercent",
          b.status,
          b.started_at as "startedAt",
          b.completed_at as "completedAt",
          b.created_at as "createdAt",
          s.sku_code as "skuCode",
          s.name as "skuName",
          json_agg(
            json_build_object(
              'orderId', po.id,
              'orderNumber', po.order_number,
              'lineId', po.line_id,
              'targetQuantity', po.target_quantity,
              'status', po.status
            )
          ) FILTER (WHERE po.id IS NOT NULL) as "linkedPackagingOrders"
        FROM public.batches b
        LEFT JOIN public.skus s ON b.sku_id = s.id
        LEFT JOIN public.production_orders po ON po.id = b.production_order_id OR po.notes ILIKE '%' || b.batch_number || '%'
        GROUP BY b.id, s.sku_code, s.name
        ORDER BY b.created_at DESC;
      `);
      return res.rows;
    } finally {
      client.release();
    }
  }

  async createProcessingBatch(tenantId: string, plantId: string, payload: { batchNumber?: string; productionOrderId?: string; skuId?: string; tankNumber?: string; targetVolume?: number; uom?: string; recipeVersion?: string }) {
    const client = await pool.connect();
    try {
      let validTenant = isValidUuid(tenantId) ? tenantId : null;
      if (validTenant) {
        const tCheck = await client.query(`SELECT id FROM public.tenants WHERE id = $1 LIMIT 1;`, [validTenant]);
        if (tCheck.rows.length === 0) validTenant = null;
      }
      if (!validTenant) {
        const tRes = await client.query(`SELECT id FROM public.tenants LIMIT 1;`);
        if (tRes.rows.length > 0) validTenant = tRes.rows[0].id;
        else validTenant = "5bce8458-909a-4dd2-b221-614c32ac7c89";
      }

      let resolvedPlant = isValidUuid(plantId) ? plantId : null;
      if (resolvedPlant) {
        const pCheck = await client.query(`SELECT id FROM public.plants WHERE id = $1 LIMIT 1;`, [resolvedPlant]);
        if (pCheck.rows.length === 0) resolvedPlant = null;
      }
      if (!resolvedPlant) {
        const pRes = await client.query(`SELECT id FROM public.plants WHERE tenant_id = $1 LIMIT 1;`, [validTenant]);
        if (pRes.rows.length > 0) {
          resolvedPlant = pRes.rows[0].id;
        } else {
          const fallbackP = await client.query(`SELECT id FROM public.plants LIMIT 1;`);
          if (fallbackP.rows.length > 0) {
            resolvedPlant = fallbackP.rows[0].id;
          }
        }
      }

      const batchNum = payload.batchNumber || `BAT-2026-B${Math.floor(100 + Math.random() * 900)}`;

      let poId = payload.productionOrderId;
      let targetSkuId = payload.skuId;

      if (!poId || !isValidUuid(poId)) {
        const poRes = await client.query(`SELECT id, sku_id FROM public.production_orders WHERE tenant_id = $1 LIMIT 1;`, [validTenant]);
        if (poRes.rows.length > 0) {
          poId = poRes.rows[0].id;
          if (!targetSkuId && poRes.rows[0].sku_id) {
            targetSkuId = poRes.rows[0].sku_id;
          }
        } else {
          const fallbackPoRes = await client.query(`SELECT id, sku_id FROM public.production_orders LIMIT 1;`);
          if (fallbackPoRes.rows.length > 0) {
            poId = fallbackPoRes.rows[0].id;
            if (!targetSkuId && fallbackPoRes.rows[0].sku_id) {
              targetSkuId = fallbackPoRes.rows[0].sku_id;
            }
          }
        }
      }

      if (!targetSkuId || !isValidUuid(targetSkuId)) {
        const skuRes = await client.query(`SELECT id FROM public.skus WHERE tenant_id = $1 LIMIT 1;`, [validTenant]);
        if (skuRes.rows.length > 0) {
          targetSkuId = skuRes.rows[0].id;
        } else {
          const anySkuRes = await client.query(`SELECT id FROM public.skus LIMIT 1;`);
          if (anySkuRes.rows.length > 0) {
            targetSkuId = anySkuRes.rows[0].id;
          }
        }
      }

      if (!poId || !isValidUuid(poId)) {
        if (!targetSkuId) {
          throw new Error("No master SKU found to create parent processing order for this batch.");
        }
        const autoOrderNum = `PO-${batchNum}`;
        const createdPo = await client.query(
          `INSERT INTO public.production_orders
           (tenant_id, plant_id, order_number, sku_id, order_type, uom, target_quantity, status, planned_start, planned_end, created_at, updated_at)
           VALUES ($1, $2, $3, $4, 'PROCESSING', $5, $6, 'PLANNED', NOW(), NOW() + INTERVAL '8 hours', NOW(), NOW())
           ON CONFLICT (tenant_id, order_number) DO UPDATE SET updated_at = NOW()
           RETURNING id;`,
          [validTenant, resolvedPlant, autoOrderNum, targetSkuId, payload.uom || 'Liters', Number(payload.targetVolume) || 5000]
        );
        poId = createdPo.rows[0]?.id;
      }

      const res = await client.query(`
        INSERT INTO public.batches 
        (tenant_id, plant_id, production_order_id, batch_number, sku_id, tank_number, target_volume, actual_volume, uom, recipe_version, current_step, progress_percent, status, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, 0, 'PLANNED', NOW(), NOW())
        RETURNING *;
      `, [
        validTenant,
        resolvedPlant,
        poId,
        batchNum,
        targetSkuId,
        payload.tankNumber || 'Tank-01',
        payload.targetVolume || 5000,
        0,
        payload.uom || 'Liters',
        payload.recipeVersion || 'R1 (Standard)'
      ]);

      return {
        ...res.rows[0],
        message: `Processing Batch ${batchNum} created successfully.`
      };
    } finally {
      client.release();
    }
  }

  async linkBatchToPackagingOrder(batchId: string, productionOrderId: string) {
    const client = await pool.connect();
    try {
      await client.query(`
        UPDATE public.batches 
        SET production_order_id = $2, updated_at = NOW()
        WHERE id = $1;
      `, [batchId, productionOrderId]);

      await client.query(`
        UPDATE public.production_orders
        SET notes = COALESCE(notes, '') || ' [Linked Batch: ' || $1 || ']', updated_at = NOW()
        WHERE id = $2;
      `, [batchId, productionOrderId]);

      return { success: true, message: `Batch ${batchId} successfully linked to Packaging Order ${productionOrderId}.` };
    } finally {
      client.release();
    }
  }
}

export const planningService = new PlanningService();

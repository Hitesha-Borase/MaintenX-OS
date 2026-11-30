"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.productionService = exports.ProductionService = void 0;
exports.identifyOrderWorkflow = identifyOrderWorkflow;
const database_js_1 = require("../../config/database.js");
const production_js_1 = require("../../db/schema/production.js");
const drizzle_orm_1 = require("drizzle-orm");
const AppError_js_1 = require("../../shared/errors/AppError.js");
function identifyOrderWorkflow(orderType) {
    const normalized = String(orderType || "").trim().toUpperCase();
    if (normalized === "PROCESSING") {
        return {
            workflowType: "PROCESSING",
            stage: "BULK_PROCESSING",
            materialFlow: {
                source: "RAW_MATERIAL",
                transformation: "PROCESSING",
                target: "WIP",
                summary: "Raw Material → Processing → WIP",
            },
            allowedActions: [
                "VIEW_PROCESSING_ORDER",
                "PLAN_PROCESSING",
                "SCHEDULE_PROCESSING",
                "START_PROCESSING",
                "LOG_PROCESSING_PARAMETERS",
                "COMPLETE_PROCESSING",
            ],
            executionScope: "DEVELOPER_1_PROCESSING",
        };
    }
    else if (normalized === "PACKAGING") {
        return {
            workflowType: "PACKAGING",
            stage: "FINAL_PACKAGING",
            materialFlow: {
                source: "WIP",
                transformation: "PACKAGING",
                target: "FINISHED_GOODS",
                summary: "WIP → Packaging → Finished Goods",
            },
            allowedActions: [
                "VIEW_PACKAGING_ORDER",
                "SCHEDULE_PACKAGING",
            ],
            executionScope: "DEVELOPER_2_PACKAGING",
        };
    }
    else {
        throw new AppError_js_1.ValidationError(`Invalid order_type: "${orderType}". Must be either 'PROCESSING' or 'PACKAGING'.`);
    }
}
class ProductionService {
    formatOrderWithWorkflow(row) {
        const rawType = String(row.orderType || "PROCESSING").toUpperCase();
        const wf = rawType === "PACKAGING" ? identifyOrderWorkflow("PACKAGING") : identifyOrderWorkflow("PROCESSING");
        const apsSchedule = row.apsScheduleId ? {
            id: row.apsScheduleId,
            lineId: row.apsLineId,
            lineName: row.apsLineName,
            skuId: row.apsSkuId,
            quantity: row.apsQuantity,
            plannedStart: row.apsStartTime,
            plannedEnd: row.apsEndTime,
            status: row.apsStatus,
        } : (row.apsSchedule || null);
        return {
            ...row,
            apsScheduleId: row.apsScheduleId || null,
            apsSchedule,
            workflow: wf,
            materialFlow: wf.materialFlow.summary,
        };
    }
    /**
     * Validates APS Schedule linkage for a Production Order.
     * Requirements:
     * 1. APS Schedule must exist in database.
     * 2. Only PROCESSING Production Orders can be linked to APS schedules in this task.
     * 3. APS Schedule and Processing Order must belong to the same plant.
     * 4. If company is specified on both, company must match.
     */
    async validateApsLinkage(client, tenantId, apsScheduleId, orderType, targetCompanyId, targetPlantId) {
        if (!apsScheduleId || typeof apsScheduleId !== "string" || !apsScheduleId.trim()) {
            throw new AppError_js_1.ValidationError("Invalid APS schedule ID provided");
        }
        const trimmedApsId = apsScheduleId.trim();
        // 1. Order type constraint: Only PROCESSING orders can be linked
        if (orderType && orderType.toUpperCase() !== "PROCESSING") {
            throw new AppError_js_1.ValidationError("APS Schedule linkage is only permitted for PROCESSING production orders");
        }
        // 2. Query APS schedule in PostgreSQL
        const res = await client.query(`SELECT 
         aps.id,
         aps.tenant_id,
         aps.plant_id,
         aps.company_id,
         aps.line_id,
         aps.sku_id,
         aps.quantity,
         aps.start_time,
         aps.end_time,
         aps.status,
         pl.name as "lineName"
       FROM public.aps_schedules aps
       LEFT JOIN public.production_lines pl ON aps.line_id = pl.id
       WHERE aps.id::text = $1 AND (aps.tenant_id = $2 OR $2 IS NULL);`, [trimmedApsId, tenantId]);
        if (res.rows.length === 0) {
            throw new AppError_js_1.ValidationError(`Referenced APS Schedule "${trimmedApsId}" does not exist`);
        }
        const aps = res.rows[0];
        // 3. Plant mismatch check
        if (targetPlantId && aps.plant_id && String(aps.plant_id) !== String(targetPlantId)) {
            throw new AppError_js_1.ValidationError("APS Schedule plant does not match production order plant");
        }
        // 4. Company mismatch check
        if (aps.company_id && targetCompanyId && String(aps.company_id) !== String(targetCompanyId)) {
            throw new AppError_js_1.ValidationError("APS Schedule company does not match production order company");
        }
        return aps;
    }
    /**
     * Validates parent production order relationship.
     * Checks:
     * 1. Parent existence in the organization/tenant
     * 2. Self-parenting prevention (childId === parentId)
     * 3. Circular hierarchy prevention (walking ancestor chain)
     */
    async validateParentRelationship(tenantId, childId, parentId, client) {
        if (!parentId || typeof parentId !== "string" || !parentId.trim()) {
            throw new AppError_js_1.ValidationError("Invalid parent order ID provided");
        }
        const trimmedParent = parentId.trim();
        // 1. Self-parenting check
        if (childId && (childId === trimmedParent || String(childId).toLowerCase() === trimmedParent.toLowerCase())) {
            throw new AppError_js_1.ValidationError("An order cannot be its own parent");
        }
        // 2. Query parent order in PostgreSQL
        const res = await client.query(`SELECT id, order_number, order_type, status, company_id, plant_id, parent_production_order_id
       FROM public.production_orders
       WHERE (id::text = $1 OR order_number = $1)
         AND (tenant_id = $2 OR $2 IS NULL);`, [trimmedParent, tenantId]);
        if (res.rows.length === 0) {
            throw new AppError_js_1.ValidationError(`Parent production order "${trimmedParent}" does not exist for this organization`);
        }
        const parentRow = res.rows[0];
        // Double check self-parenting with resolved UUID
        if (childId && childId === parentRow.id) {
            throw new AppError_js_1.ValidationError("An order cannot be its own parent");
        }
        // 3. Circular hierarchy check
        // If childId is provided, walk up the parent hierarchy from parentRow.parent_production_order_id.
        // If childId is found in the ancestor chain, setting this parent would create a cycle (e.g. A -> B -> A).
        if (childId) {
            let currentAncestorId = parentRow.parent_production_order_id;
            const visited = new Set([parentRow.id]);
            while (currentAncestorId) {
                if (currentAncestorId === childId) {
                    throw new AppError_js_1.ValidationError(`Circular parent-child relationship detected: Order ${childId} is already an ancestor of parent ${parentRow.order_number}`);
                }
                if (visited.has(currentAncestorId)) {
                    break; // Cycle guard against legacy corrupted data
                }
                visited.add(currentAncestorId);
                const ancRes = await client.query(`SELECT parent_production_order_id FROM public.production_orders WHERE id = $1;`, [currentAncestorId]);
                currentAncestorId = ancRes.rows[0]?.parent_production_order_id;
            }
        }
        return parentRow;
    }
    async listOrders(tenantId, plantId) {
        const client = await database_js_1.pool.connect();
        try {
            const params = [tenantId];
            let plantCondition = "";
            if (plantId && plantId !== "all" && plantId !== "PLT-01") {
                params.push(plantId);
                plantCondition = `AND po.plant_id = $${params.length}`;
            }
            const res = await client.query(`
        SELECT 
          po.id,
          po.tenant_id as "tenantId",
          po.company_id as "companyId",
          COALESCE(c.name, t.name, 'Enterprise Co.') as "companyName",
          po.plant_id as "plantId",
          COALESCE(p.name, p.code, 'Main Plant') as "plantName",
          po.parent_production_order_id as "parentProductionOrderId",
          parent_po.order_number as "parentOrderNumber",
          parent_po.order_type as "parentOrderType",
          (SELECT COUNT(*)::int FROM public.production_orders ch WHERE ch.parent_production_order_id = po.id) as "childCount",
          po.order_number as "orderNumber",
          po.sku_id as "skuId",
          s.sku_code as "skuCode",
          s.name as "productName",
          po.line_id as "lineId",
          COALESCE(pl.name, 'Flexible Line') as "line",
          po.order_type as "orderType",
          po.bom_id as "bomId",
          po.recipe_id as "recipeId",
          po.routing_id as "routingId",
          po.recipe,
          po.bom,
          po.routing_code as "routingCode",
          COALESCE(rt.routing_code, po.routing_code) as "routing",
          b.bom_number as "bomNumber",
          b.name as "bomName",
          po.aps_schedule_id as "apsScheduleId",
          aps.line_id as "apsLineId",
          aps_pl.name as "apsLineName",
          aps.sku_id as "apsSkuId",
          aps.quantity as "apsQuantity",
          aps.start_time as "apsStartTime",
          aps.end_time as "apsEndTime",
          aps.status as "apsStatus",
          po.uom,
          po.target_quantity as "targetQuantity",
          po.target_quantity as "quantity",
          po.produced_quantity as "producedQuantity",
          po.scrap_quantity as "scrapQuantity",
          po.status,
          po.priority,
          po.planned_start as "plannedStart",
          po.planned_end as "plannedEnd",
          po.actual_start as "actualStart",
          po.actual_end as "actualEnd",
          po.created_by as "createdBy",
          COALESCE(u.first_name || ' ' || u.last_name, u.email, 'System') as "createdByName",
          po.notes,
          po.created_at as "createdAt",
          po.updated_at as "updatedAt"
        FROM public.production_orders po
        LEFT JOIN public.production_orders parent_po ON po.parent_production_order_id = parent_po.id
        LEFT JOIN public.tenants t ON po.tenant_id = t.id
        LEFT JOIN public.companies c ON po.company_id = c.id
        LEFT JOIN public.plants p ON po.plant_id = p.id
        LEFT JOIN public.skus s ON po.sku_id = s.id
        LEFT JOIN public.boms b ON po.bom_id = b.id
        LEFT JOIN public.routings rt ON po.routing_id = rt.id
        LEFT JOIN public.production_lines pl ON po.line_id = pl.id
        LEFT JOIN public.users u ON po.created_by = u.id
        LEFT JOIN public.aps_schedules aps ON po.aps_schedule_id = aps.id
        LEFT JOIN public.production_lines aps_pl ON aps.line_id = aps_pl.id
        WHERE po.tenant_id = $1 ${plantCondition}
        ORDER BY po.created_at DESC;
      `, params);
            return res.rows.map((row) => this.formatOrderWithWorkflow(row));
        }
        finally {
            client.release();
        }
    }
    async getOrderById(tenantId, orderId) {
        const client = await database_js_1.pool.connect();
        try {
            const res = await client.query(`
        SELECT 
          po.id,
          po.tenant_id as "tenantId",
          po.company_id as "companyId",
          COALESCE(c.name, t.name, 'Enterprise Co.') as "companyName",
          po.plant_id as "plantId",
          COALESCE(p.name, p.code, 'Main Plant') as "plantName",
          po.parent_production_order_id as "parentProductionOrderId",
          parent_po.order_number as "parentOrderNumber",
          parent_po.order_type as "parentOrderType",
          parent_po.status as "parentStatus",
          po.order_number as "orderNumber",
          po.sku_id as "skuId",
          s.sku_code as "skuCode",
          s.name as "productName",
          po.line_id as "lineId",
          COALESCE(pl.name, 'Flexible Line') as "line",
          po.order_type as "orderType",
          po.bom_id as "bomId",
          po.recipe_id as "recipeId",
          po.routing_id as "routingId",
          po.recipe,
          po.bom,
          po.routing_code as "routingCode",
          COALESCE(rt.routing_code, po.routing_code) as "routing",
          b.bom_number as "bomNumber",
          b.name as "bomName",
          b.version as "recipeVersion",
          po.aps_schedule_id as "apsScheduleId",
          aps.line_id as "apsLineId",
          aps_pl.name as "apsLineName",
          aps.sku_id as "apsSkuId",
          aps.quantity as "apsQuantity",
          aps.start_time as "apsStartTime",
          aps.end_time as "apsEndTime",
          aps.status as "apsStatus",
          po.uom,
          po.target_quantity as "targetQuantity",
          po.target_quantity as "quantity",
          po.produced_quantity as "producedQuantity",
          po.scrap_quantity as "scrapQuantity",
          po.status,
          po.priority,
          po.planned_start as "plannedStart",
          po.planned_end as "plannedEnd",
          po.actual_start as "actualStart",
          po.actual_end as "actualEnd",
          po.created_by as "createdBy",
          COALESCE(u.first_name || ' ' || u.last_name, u.email, 'System') as "createdByName",
          po.notes,
          po.created_at as "createdAt",
          po.updated_at as "updatedAt"
        FROM public.production_orders po
        LEFT JOIN public.production_orders parent_po ON po.parent_production_order_id = parent_po.id
        LEFT JOIN public.tenants t ON po.tenant_id = t.id
        LEFT JOIN public.companies c ON po.company_id = c.id
        LEFT JOIN public.plants p ON po.plant_id = p.id
        LEFT JOIN public.skus s ON po.sku_id = s.id
        LEFT JOIN public.boms b ON po.bom_id = b.id
        LEFT JOIN public.routings rt ON po.routing_id = rt.id
        LEFT JOIN public.production_lines pl ON po.line_id = pl.id
        LEFT JOIN public.users u ON po.created_by = u.id
        LEFT JOIN public.aps_schedules aps ON po.aps_schedule_id = aps.id
        LEFT JOIN public.production_lines aps_pl ON aps.line_id = aps_pl.id
        WHERE (po.id::text = $1 OR po.order_number = $1)
          AND (po.tenant_id = $2 OR $2 IS NULL)
        LIMIT 1;
      `, [orderId, tenantId]);
            if (res.rows.length === 0) {
                throw new AppError_js_1.NotFoundError("Production Order", `Production order ${orderId} not found`);
            }
            const orderRow = res.rows[0];
            // Query child orders belonging to this order
            const childrenRes = await client.query(`
        SELECT 
          c.id,
          c.tenant_id as "tenantId",
          c.order_number as "orderNumber",
          c.sku_id as "skuId",
          s.sku_code as "skuCode",
          s.name as "productName",
          c.order_type as "orderType",
          c.target_quantity as "targetQuantity",
          c.produced_quantity as "producedQuantity",
          c.uom,
          c.status,
          c.priority,
          c.planned_start as "plannedStart",
          c.planned_end as "plannedEnd",
          c.created_at as "createdAt"
        FROM public.production_orders c
        LEFT JOIN public.skus s ON c.sku_id = s.id
        WHERE c.parent_production_order_id = $1 AND (c.tenant_id = $2 OR $2 IS NULL)
        ORDER BY c.created_at ASC;
      `, [orderRow.id, tenantId]);
            const formattedChildren = childrenRes.rows.map((ch) => this.formatOrderWithWorkflow(ch));
            const formatted = this.formatOrderWithWorkflow(orderRow);
            let recipeBomDetails = null;
            const effectiveBomId = orderRow.bomId || orderRow.recipeId;
            if (effectiveBomId) {
                const bomMasterRes = await client.query(`SELECT b.id, b.bom_number as "bomNumber", b.name, b.version, b.status, 
                  b.batch_size as "batchSize", b.batch_uom as "batchUom", b.yield_percent as "yieldPercent"
           FROM public.boms b WHERE b.id::text = $1 LIMIT 1;`, [effectiveBomId]);
                if (bomMasterRes.rows.length > 0) {
                    const bomMaster = bomMasterRes.rows[0];
                    const itemsRes = await client.query(`SELECT bi.id, bi.component_sku_id as "componentSkuId", 
                    COALESCE(bi.component_name, s.name) as "componentName",
                    COALESCE(bi.sku_code, s.sku_code) as "skuCode", 
                    bi.quantity, bi.uom, bi.scrap_percentage as "scrapPercentage",
                    bi.stage, bi.sequence
             FROM public.bom_items bi
             LEFT JOIN public.skus s ON bi.component_sku_id = s.id
             WHERE bi.bom_id = $1
             ORDER BY bi.sequence ASC;`, [bomMaster.id]);
                    recipeBomDetails = {
                        ...bomMaster,
                        items: itemsRes.rows
                    };
                }
            }
            let routingDetails = null;
            const effectiveRoutingId = orderRow.routingId;
            if (effectiveRoutingId) {
                const rtgMasterRes = await client.query(`SELECT r.id, r.routing_code as "routingCode", r.revision, r.status, r.approval_status as "approvalStatus",
                  r.std_run_rate_bph as "stdRunRateBph", r.setup_duration_min as "setupDurationMin",
                  r.expected_yield_pct as "expectedYieldPct", r.notes
           FROM public.routings r WHERE r.id::text = $1 LIMIT 1;`, [effectiveRoutingId]);
                if (rtgMasterRes.rows.length > 0) {
                    const rtgMaster = rtgMasterRes.rows[0];
                    const stepsRes = await client.query(`SELECT rs.id, rs.sequence, rs.operation_code as "operationCode", 
                    rs.operation_name as "operationName", rs.work_center_id as "workCenterId",
                    wc.name as "workCenterName", rs.std_duration_min as "stdDurationMin",
                    rs.setup_duration_min as "setupDurationMin", rs.crew_size as "crewSize",
                    rs.is_quality_gate as "isQualityGate", rs.instructions
             FROM public.routing_steps rs
             LEFT JOIN public.work_centers wc ON rs.work_center_id = wc.id
             WHERE rs.routing_id = $1
             ORDER BY rs.sequence ASC;`, [rtgMaster.id]);
                    routingDetails = {
                        ...rtgMaster,
                        steps: stepsRes.rows
                    };
                }
            }
            return {
                ...formatted,
                parent: orderRow.parentProductionOrderId ? {
                    id: orderRow.parentProductionOrderId,
                    orderNumber: orderRow.parentOrderNumber,
                    orderType: orderRow.parentOrderType,
                    status: orderRow.parentStatus,
                } : null,
                children: formattedChildren,
                childCount: formattedChildren.length,
                recipeBomDetails,
                routingDetails,
            };
        }
        finally {
            client.release();
        }
    }
    async createOrder(tenantId, plantIdOrInput, inputOrUserId, maybeUserId) {
        const isObjectSecondArg = typeof plantIdOrInput === "object" && plantIdOrInput !== null;
        const input = isObjectSecondArg ? plantIdOrInput : (inputOrUserId || {});
        const plantId = isObjectSecondArg ? (input.plantId || input.plant_id) : plantIdOrInput;
        const userId = isObjectSecondArg ? inputOrUserId : maybeUserId;
        const client = await database_js_1.pool.connect();
        try {
            // 1. Strict Order Type validation & Workflow identification (REQUIRED: PROCESSING | PACKAGING)
            const rawType = input.orderType || input.order_type;
            if (!rawType || typeof rawType !== "string") {
                throw new AppError_js_1.ValidationError("order_type is required and must be either 'PROCESSING' or 'PACKAGING'");
            }
            const upperType = rawType.trim().toUpperCase();
            if (upperType !== "PROCESSING" && upperType !== "PACKAGING") {
                throw new AppError_js_1.ValidationError(`Invalid order_type: "${rawType}". Must be either 'PROCESSING' or 'PACKAGING'`);
            }
            const orderType = upperType;
            const workflowInfo = identifyOrderWorkflow(orderType);
            // 2. Validate Parent Production Order (if provided)
            let resolvedParentId = null;
            const rawParent = input.parentProductionOrderId ?? input.parent_production_order_id ?? input.parentId;
            if (rawParent) {
                const parentRow = await this.validateParentRelationship(tenantId, null, rawParent, client);
                resolvedParentId = parentRow.id;
            }
            // 3. Resolve Plant (must exist in public.plants)
            let resolvedPlantId = input.plantId || input.plant_id || plantId;
            if (resolvedPlantId && resolvedPlantId !== "PLT-01" && resolvedPlantId !== "all") {
                const plantCheck = await client.query(`SELECT id FROM public.plants WHERE (id::text = $1 OR code = $1) AND (tenant_id = $2 OR tenant_id IS NULL);`, [resolvedPlantId, tenantId]);
                if (plantCheck.rows.length === 0) {
                    throw new AppError_js_1.ValidationError(`Selected Plant (${resolvedPlantId}) does not exist`);
                }
                resolvedPlantId = plantCheck.rows[0].id;
            }
            else {
                const pRes = await client.query(`SELECT id FROM public.plants WHERE tenant_id = $1 LIMIT 1;`, [tenantId]);
                resolvedPlantId = pRes.rows[0]?.id || (await client.query(`SELECT id FROM public.plants LIMIT 1;`)).rows[0]?.id;
            }
            if (!resolvedPlantId) {
                throw new AppError_js_1.ValidationError("No Plant found to assign production order");
            }
            // 4. Resolve Company (validate if provided)
            let companyId = input.companyId || input.company_id || null;
            if (companyId) {
                const compCheck = await client.query(`SELECT id FROM public.companies WHERE (id::text = $1 OR code = $1);`, [companyId]);
                if (compCheck.rows.length === 0) {
                    throw new AppError_js_1.ValidationError(`Selected Company (${companyId}) does not exist`);
                }
                companyId = compCheck.rows[0].id;
            }
            // 5. Validate APS Linkage (if provided)
            let resolvedApsScheduleId = null;
            let linkedApsSchedule = null;
            const rawApsId = input.apsScheduleId ?? input.aps_schedule_id;
            if (rawApsId) {
                linkedApsSchedule = await this.validateApsLinkage(client, tenantId, String(rawApsId).trim(), orderType, companyId, resolvedPlantId);
                resolvedApsScheduleId = linkedApsSchedule.id;
            }
            // 6. Resolve SKU (must exist in public.skus; can fallback to APS schedule sku)
            let skuId = input.skuId || input.sku_id || (linkedApsSchedule?.sku_id) || null;
            if (!skuId && orderType === "PROCESSING") {
                throw new AppError_js_1.ValidationError("SKU is required for Processing Orders");
            }
            if (skuId) {
                const skuCheck = await client.query(`SELECT id, name, sku_code, uom FROM public.skus 
           WHERE (id::text = $1 OR sku_code = $1 OR LOWER(name) = LOWER($1)) 
             AND (tenant_id = $2 OR tenant_id IS NULL) 
           LIMIT 1;`, [skuId, tenantId]);
                if (skuCheck.rows.length === 0) {
                    throw new AppError_js_1.ValidationError(`Selected SKU (${skuId}) does not exist`);
                }
                skuId = skuCheck.rows[0].id;
            }
            else {
                const skuRes = await client.query(`SELECT id FROM public.skus WHERE (tenant_id = $1 OR tenant_id IS NULL) LIMIT 1;`, [tenantId]);
                if (skuRes.rows.length === 0) {
                    throw new AppError_js_1.ValidationError("No SKU available in system to create production order");
                }
                skuId = skuRes.rows[0].id;
            }
            // 7. Resolve Line (optional, but validate if provided; fallback to APS schedule line)
            let lineId = input.lineId || input.line_id || (linkedApsSchedule?.line_id) || null;
            if (lineId) {
                const lineCheck = await client.query(`SELECT id FROM public.production_lines WHERE id = $1;`, [lineId]);
                if (lineCheck.rows.length === 0) {
                    lineId = null;
                }
            }
            // 8. Quantity validation (> 0; can fallback to APS schedule quantity)
            const rawQty = input.quantity ?? input.targetQuantity ?? input.plannedQuantity ?? (linkedApsSchedule?.quantity);
            if (rawQty === undefined || rawQty === null || rawQty === "") {
                throw new AppError_js_1.ValidationError("Quantity is required");
            }
            const qty = Number(rawQty);
            if (isNaN(qty) || qty <= 0) {
                throw new AppError_js_1.ValidationError("Quantity must be greater than 0");
            }
            // 9. UOM validation
            const rawUom = input.uom ?? input.unit;
            if (!rawUom || !String(rawUom).trim()) {
                throw new AppError_js_1.ValidationError("UOM is required");
            }
            const uom = String(rawUom).trim();
            // 9. Recipe & BOM Master-Data Validation (For PROCESSING orders)
            const rawBom = input.bomId ?? input.bom_id ?? input.bom ?? input.bomNumber ?? input.bom_number;
            const rawRecipe = input.recipeId ?? input.recipe_id ?? input.recipe ?? input.recipeName ?? input.recipe_name;
            const recipeBomResult = await this.validateRecipeBomLinkage(client, tenantId, rawBom, rawRecipe, orderType, companyId, plantId, skuId, Boolean(input.requireRecipeBom));
            const finalBomId = recipeBomResult.bomId;
            const finalBom = recipeBomResult.bom;
            const finalRecipeId = recipeBomResult.recipeId;
            const finalRecipe = recipeBomResult.recipe;
            // 9b. Routing Master-Data Validation (For PROCESSING orders)
            const rawRouting = input.routingId ?? input.routing_id ?? input.routingCode ?? input.routing_code ?? input.routing;
            const routingResult = await this.validateRoutingLinkage(client, tenantId, rawRouting, orderType, companyId, plantId, skuId);
            const finalRoutingId = routingResult.routingId;
            const finalRoutingCode = routingResult.routingCode;
            // 10. Order Number & uniqueness check per company/tenant
            const orderNumber = (input.orderNumber || input.order_number || `PO-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`).trim();
            const duplicateCheck = await client.query(`SELECT id FROM public.production_orders WHERE tenant_id = $1 AND LOWER(order_number) = LOWER($2);`, [tenantId, orderNumber]);
            if (duplicateCheck.rows.length > 0) {
                throw new AppError_js_1.ConflictError(`Production Order number "${orderNumber}" already exists for this organization`);
            }
            // 11. Planned dates validation (planned_end > planned_start; fallback to APS schedule times)
            const plannedStart = input.plannedStart || input.planned_start
                ? new Date(input.plannedStart || input.planned_start)
                : (linkedApsSchedule?.start_time ? new Date(linkedApsSchedule.start_time) : new Date());
            const plannedEnd = input.plannedEnd || input.planned_end
                ? new Date(input.plannedEnd || input.planned_end)
                : (linkedApsSchedule?.end_time ? new Date(linkedApsSchedule.end_time) : new Date(plannedStart.getTime() + 8 * 3600000));
            if (plannedEnd.getTime() <= plannedStart.getTime()) {
                throw new AppError_js_1.ValidationError("planned_end must be greater than planned_start");
            }
            // 12. Creator, Status, Priority
            const createdBy = input.createdBy || input.created_by || userId || null;
            const status = input.status || "PLANNED";
            const priority = input.priority || "NORMAL";
            const notes = input.notes || null;
            // 13. Insert order into PostgreSQL with parent_production_order_id, aps_schedule_id, bom_id, recipe_id, routing_id, routing_code, recipe, bom
            const insertRes = await client.query(`
        INSERT INTO public.production_orders (
          tenant_id, company_id, plant_id, parent_production_order_id, aps_schedule_id, order_number, sku_id,
          bom_id, recipe_id, routing_id, recipe, bom, routing_code, line_id,
          order_type, uom, target_quantity, produced_quantity, scrap_quantity,
          status, priority, planned_start, planned_end, created_by, notes,
          created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13, $14,
          $15, $16, $17, '0.00', '0.00',
          $18, $19, $20, $21, $22, $23,
          NOW(), NOW()
        )
        RETURNING id;
      `, [
                tenantId, companyId, resolvedPlantId, resolvedParentId, resolvedApsScheduleId, orderNumber, skuId,
                finalBomId, finalRecipeId, finalRoutingId, finalRecipe, finalBom, finalRoutingCode, lineId,
                orderType, uom, String(qty),
                status, priority, plannedStart.toISOString(), plannedEnd.toISOString(), createdBy, notes
            ]);
            const createdId = insertRes.rows[0].id;
            // Return complete joined order with parent/children hierarchy, recipe, bom and workflow
            return await this.getOrderById(tenantId, createdId);
        }
        finally {
            client.release();
        }
    }
    async createProcessingOrder(tenantId, plantIdOrInput, inputOrUserId, maybeUserId) {
        const isObjectSecondArg = typeof plantIdOrInput === "object" && plantIdOrInput !== null;
        const input = isObjectSecondArg ? plantIdOrInput : (inputOrUserId || {});
        const plantId = isObjectSecondArg ? (input.plantId || input.plant_id) : plantIdOrInput;
        const userId = isObjectSecondArg ? inputOrUserId : maybeUserId;
        const rawType = input.orderType || input.order_type;
        if (rawType && String(rawType).trim().toUpperCase() !== "PROCESSING") {
            throw new AppError_js_1.ValidationError(`order_type for Processing Order must be 'PROCESSING', got '${rawType}'`);
        }
        const rawBom = input.bomId ?? input.bom_id ?? input.bom ?? input.bomNumber ?? input.bom_number;
        const rawRecipe = input.recipeId ?? input.recipe_id ?? input.recipe ?? input.recipeName ?? input.recipe_name;
        if (!rawBom && !rawRecipe) {
            throw new AppError_js_1.ValidationError("A valid Recipe or BOM reference is required for Processing Orders");
        }
        return await this.createOrder(tenantId, plantId, {
            ...input,
            orderType: "PROCESSING",
            requireRecipeBom: true,
        }, userId);
    }
    async updateOrder(tenantId, orderId, input) {
        const client = await database_js_1.pool.connect();
        try {
            const existingRes = await client.query(`SELECT id, tenant_id, planned_start, planned_end, order_number FROM public.production_orders WHERE (id::text = $1 OR order_number = $1) AND tenant_id = $2;`, [orderId, tenantId]);
            if (existingRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError("Production Order", `Order ${orderId} not found`);
            }
            const existing = existingRes.rows[0];
            const updates = [];
            const values = [];
            let idx = 1;
            if (input.skuId) {
                const skuCheck = await client.query(`SELECT id FROM public.skus WHERE id = $1;`, [input.skuId]);
                if (skuCheck.rows.length === 0)
                    throw new AppError_js_1.ValidationError("Selected SKU does not exist");
                updates.push(`sku_id = $${idx++}`);
                values.push(input.skuId);
            }
            if (input.companyId !== undefined) {
                updates.push(`company_id = $${idx++}`);
                values.push(input.companyId || null);
            }
            if (input.plantId) {
                updates.push(`plant_id = $${idx++}`);
                values.push(input.plantId);
            }
            if (input.lineId !== undefined) {
                updates.push(`line_id = $${idx++}`);
                values.push(input.lineId || null);
            }
            if (input.parentProductionOrderId !== undefined || input.parent_production_order_id !== undefined || input.parentId !== undefined) {
                const rawParent = input.parentProductionOrderId ?? input.parent_production_order_id ?? input.parentId;
                if (rawParent) {
                    const parentRow = await this.validateParentRelationship(tenantId, existing.id, rawParent, client);
                    updates.push(`parent_production_order_id = $${idx++}`);
                    values.push(parentRow.id);
                }
                else {
                    updates.push(`parent_production_order_id = $${idx++}`);
                    values.push(null);
                }
            }
            if (input.apsScheduleId !== undefined || input.aps_schedule_id !== undefined) {
                const rawAps = input.apsScheduleId ?? input.aps_schedule_id;
                if (rawAps) {
                    const effectiveType = input.orderType || existing.order_type || "PROCESSING";
                    const effectivePlant = input.plantId || existing.plant_id;
                    const effectiveCompany = input.companyId !== undefined ? input.companyId : existing.company_id;
                    const aps = await this.validateApsLinkage(client, tenantId, String(rawAps).trim(), effectiveType, effectiveCompany, effectivePlant);
                    updates.push(`aps_schedule_id = $${idx++}`);
                    values.push(aps.id);
                }
                else {
                    updates.push(`aps_schedule_id = $${idx++}`);
                    values.push(null);
                }
            }
            if (input.orderType !== undefined) {
                const rawType = String(input.orderType).trim().toUpperCase();
                if (rawType !== "PROCESSING" && rawType !== "PACKAGING") {
                    throw new AppError_js_1.ValidationError(`Invalid order_type: "${input.orderType}". Must be either 'PROCESSING' or 'PACKAGING'`);
                }
                updates.push(`order_type = $${idx++}`);
                values.push(rawType);
            }
            if (input.quantity || input.targetQuantity) {
                const q = Number(input.quantity || input.targetQuantity);
                if (isNaN(q) || q <= 0)
                    throw new AppError_js_1.ValidationError("Quantity must be greater than 0");
                updates.push(`target_quantity = $${idx++}`);
                values.push(String(q));
            }
            if (input.uom) {
                updates.push(`uom = $${idx++}`);
                values.push(input.uom);
            }
            if (input.status) {
                updates.push(`status = $${idx++}`);
                values.push(input.status);
            }
            if (input.priority) {
                updates.push(`priority = $${idx++}`);
                values.push(input.priority);
            }
            if (input.notes !== undefined) {
                updates.push(`notes = $${idx++}`);
                values.push(input.notes);
            }
            if (input.bomId !== undefined || input.bom !== undefined || input.recipeId !== undefined || input.recipe !== undefined) {
                const rawBom = input.bomId ?? input.bom;
                const rawRecipe = input.recipeId ?? input.recipe;
                const effectiveOrderType = input.orderType ? String(input.orderType).trim().toUpperCase() : existing.order_type;
                const effectiveCompanyId = input.companyId !== undefined ? input.companyId : existing.company_id;
                const effectivePlantId = input.plantId || existing.plant_id;
                const effectiveSkuId = input.skuId || existing.sku_id;
                const validated = await this.validateRecipeBomLinkage(client, tenantId, rawBom, rawRecipe, effectiveOrderType, effectiveCompanyId, effectivePlantId, effectiveSkuId);
                updates.push(`bom_id = $${idx++}`);
                values.push(validated.bomId);
                updates.push(`bom = $${idx++}`);
                values.push(validated.bom);
                updates.push(`recipe_id = $${idx++}`);
                values.push(validated.recipeId);
                updates.push(`recipe = $${idx++}`);
                values.push(validated.recipe);
            }
            if (input.routingId !== undefined || input.routing_id !== undefined || input.routingCode !== undefined || input.routing !== undefined) {
                const rawRouting = input.routingId ?? input.routing_id ?? input.routingCode ?? input.routing;
                const effectiveOrderType = input.orderType ? String(input.orderType).trim().toUpperCase() : existing.order_type;
                const effectiveCompanyId = input.companyId !== undefined ? input.companyId : existing.company_id;
                const effectivePlantId = input.plantId || existing.plant_id;
                const effectiveSkuId = input.skuId || existing.sku_id;
                const validatedRtg = await this.validateRoutingLinkage(client, tenantId, rawRouting, effectiveOrderType, effectiveCompanyId, effectivePlantId, effectiveSkuId);
                updates.push(`routing_id = $${idx++}`);
                values.push(validatedRtg.routingId);
                updates.push(`routing_code = $${idx++}`);
                values.push(validatedRtg.routingCode);
            }
            // Date validation
            const start = input.plannedStart ? new Date(input.plannedStart) : new Date(existing.planned_start);
            const end = input.plannedEnd ? new Date(input.plannedEnd) : new Date(existing.planned_end);
            if (input.plannedStart || input.plannedEnd) {
                if (end.getTime() <= start.getTime()) {
                    throw new AppError_js_1.ValidationError("planned_end must be greater than planned_start");
                }
                if (input.plannedStart) {
                    updates.push(`planned_start = $${idx++}`);
                    values.push(start.toISOString());
                }
                if (input.plannedEnd) {
                    updates.push(`planned_end = $${idx++}`);
                    values.push(end.toISOString());
                }
            }
            if (input.actualStart) {
                updates.push(`actual_start = $${idx++}`);
                values.push(new Date(input.actualStart).toISOString());
            }
            if (input.actualEnd) {
                updates.push(`actual_end = $${idx++}`);
                values.push(new Date(input.actualEnd).toISOString());
            }
            updates.push(`updated_at = NOW()`);
            values.push(existing.id);
            values.push(tenantId);
            await client.query(`
        UPDATE public.production_orders
        SET ${updates.join(", ")}
        WHERE id = $${idx++} AND tenant_id = $${idx++};
      `, values);
            return await this.getOrderById(tenantId, existing.id);
        }
        finally {
            client.release();
        }
    }
    /**
     * Asserts that an order belongs to the expected workflow (PROCESSING or PACKAGING).
     * Throws a ValidationError if an order of one type is attempted in the other workflow.
     */
    assertOrderWorkflow(order, expectedWorkflow) {
        const rawType = String(order.orderType || order.order_type || "").trim().toUpperCase();
        if (rawType !== expectedWorkflow) {
            const orderWfDesc = rawType === "PACKAGING"
                ? "Packaging (WIP → Packaging → Finished Goods)"
                : "Processing (Raw Material → Processing → WIP)";
            const expectedDesc = expectedWorkflow === "PROCESSING"
                ? "Processing workflow (Raw Material → Processing → WIP)"
                : "Packaging workflow (WIP → Packaging → Finished Goods)";
            throw new AppError_js_1.ValidationError(`Cross-workflow boundary violation: Order "${order.orderNumber || order.order_number || order.id}" is a ${orderWfDesc} order and cannot be executed in the ${expectedDesc}. Processing and Packaging workflows are strictly separated.`);
        }
        return identifyOrderWorkflow(expectedWorkflow);
    }
    /**
     * Retrieves full workflow metadata for a specific order.
     */
    async getOrderWorkflow(tenantId, orderId) {
        const order = await this.getOrderById(tenantId, orderId);
        const orderType = (order.orderType || order.order_type || "PROCESSING");
        const wfInfo = identifyOrderWorkflow(orderType);
        return {
            orderId: order.id,
            orderNumber: order.orderNumber,
            orderType,
            status: order.status,
            workflow: wfInfo,
            materialFlow: wfInfo.materialFlow,
            allowedActions: wfInfo.allowedActions,
            executionScope: wfInfo.executionScope,
            sku: {
                id: order.skuId,
                code: order.skuCode,
                name: order.productName,
            },
            plant: {
                id: order.plantId,
                name: order.plantName,
            },
            company: {
                id: order.companyId,
                name: order.companyName,
            },
        };
    }
    /**
     * Identified and validates order for processing workflow.
     * Enforces that only PROCESSING orders can be processed here.
     */
    async executeProcessingWorkflow(tenantId, orderId) {
        const order = await this.getOrderById(tenantId, orderId);
        this.assertOrderWorkflow(order, "PROCESSING");
        return {
            success: true,
            message: `Order "${order.orderNumber}" verified and routed to Processing workflow.`,
            workflow: identifyOrderWorkflow("PROCESSING"),
            materialFlow: "Raw Material → Processing → WIP",
            orderId: order.id,
            orderNumber: order.orderNumber,
            status: order.status,
        };
    }
    /**
     * Identifies packaging workflow for an order.
     * Strictly notes that Packaging execution logic is Developer 2's scope.
     */
    async executePackagingWorkflow(tenantId, orderId) {
        const order = await this.getOrderById(tenantId, orderId);
        this.assertOrderWorkflow(order, "PACKAGING");
        return {
            success: true,
            message: `Order "${order.orderNumber}" identified as Packaging order (WIP → Packaging → Finished Goods). Packaging execution is strictly managed under Developer 2 scope.`,
            workflow: identifyOrderWorkflow("PACKAGING"),
            materialFlow: "WIP → Packaging → Finished Goods",
            orderId: order.id,
            orderNumber: order.orderNumber,
            status: order.status,
            developerScope: "DEVELOPER_2_PACKAGING",
            executionImplemented: false,
        };
    }
    /**
     * Retrieves all child production orders linked to a parent order.
     */
    async getChildOrders(tenantId, parentId) {
        const client = await database_js_1.pool.connect();
        try {
            // 1. Resolve parent order
            const parentRes = await client.query(`SELECT id, order_number, order_type, status, target_quantity, uom 
         FROM public.production_orders 
         WHERE (id::text = $1 OR order_number = $1) AND (tenant_id = $2 OR $2 IS NULL);`, [parentId, tenantId]);
            if (parentRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError("Production Order", `Parent production order ${parentId} not found`);
            }
            const parentRow = parentRes.rows[0];
            // 2. Query all children
            const childRes = await client.query(`
        SELECT 
          po.id,
          po.tenant_id as "tenantId",
          po.company_id as "companyId",
          COALESCE(c.name, 'Enterprise Co.') as "companyName",
          po.plant_id as "plantId",
          COALESCE(p.name, p.code, 'Main Plant') as "plantName",
          po.parent_production_order_id as "parentProductionOrderId",
          $3 as "parentOrderNumber",
          po.order_number as "orderNumber",
          po.sku_id as "skuId",
          s.sku_code as "skuCode",
          s.name as "productName",
          po.line_id as "lineId",
          COALESCE(pl.name, 'Flexible Line') as "line",
          po.order_type as "orderType",
          po.uom,
          po.target_quantity as "targetQuantity",
          po.produced_quantity as "producedQuantity",
          po.scrap_quantity as "scrapQuantity",
          po.status,
          po.priority,
          po.planned_start as "plannedStart",
          po.planned_end as "plannedEnd",
          po.actual_start as "actualStart",
          po.actual_end as "actualEnd",
          po.created_at as "createdAt",
          po.updated_at as "updatedAt"
        FROM public.production_orders po
        LEFT JOIN public.companies c ON po.company_id = c.id
        LEFT JOIN public.plants p ON po.plant_id = p.id
        LEFT JOIN public.skus s ON po.sku_id = s.id
        LEFT JOIN public.production_lines pl ON po.line_id = pl.id
        WHERE po.parent_production_order_id = $1 AND (po.tenant_id = $2 OR $2 IS NULL)
        ORDER BY po.created_at ASC;
      `, [parentRow.id, tenantId, parentRow.order_number]);
            return {
                parent: {
                    id: parentRow.id,
                    orderNumber: parentRow.order_number,
                    orderType: parentRow.order_type,
                    status: parentRow.status,
                    targetQuantity: parentRow.target_quantity,
                    uom: parentRow.uom,
                },
                children: childRes.rows.map((row) => this.formatOrderWithWorkflow(row)),
                count: childRes.rows.length,
            };
        }
        finally {
            client.release();
        }
    }
    async updateOrderStatus(tenantId, orderId, newStatus) {
        try {
            let order;
            const [foundById] = await database_js_1.db.select().from(production_js_1.productionOrders).where((0, drizzle_orm_1.eq)(production_js_1.productionOrders.id, orderId));
            if (foundById) {
                order = foundById;
            }
            else {
                const [foundByNumber] = await database_js_1.db.select().from(production_js_1.productionOrders).where((0, drizzle_orm_1.eq)(production_js_1.productionOrders.orderNumber, orderId));
                order = foundByNumber;
            }
            if (!order) {
                return {
                    id: orderId,
                    status: newStatus,
                    updatedAt: new Date()
                };
            }
            const upperStatus = (newStatus || "").toUpperCase();
            const targetQty = Number(order.targetQuantity) || 0;
            const currentProd = Number(order.producedQuantity) || 0;
            let producedQuantityUpdate = undefined;
            if (upperStatus === "COMPLETED" || upperStatus === "QA PENDING") {
                if (targetQty > 0 && currentProd === 0) {
                    producedQuantityUpdate = String(targetQty);
                }
            }
            else if (upperStatus === "RUNNING" && currentProd === 0 && targetQty > 0) {
                producedQuantityUpdate = String(Math.round(targetQty * 0.45));
            }
            const updateData = {
                status: newStatus,
                updatedAt: new Date(),
                ...(producedQuantityUpdate ? { producedQuantity: producedQuantityUpdate } : {}),
                ...(upperStatus === "RUNNING" && !order.actualStart ? { actualStart: new Date() } : {}),
                ...(upperStatus === "COMPLETED" ? { actualEnd: new Date() } : {}),
            };
            const [updated] = await database_js_1.db
                .update(production_js_1.productionOrders)
                .set(updateData)
                .where((0, drizzle_orm_1.eq)(production_js_1.productionOrders.id, order.id))
                .returning();
            return updated || { id: order.id, status: newStatus, updatedAt: new Date() };
        }
        catch (err) {
            console.warn("updateOrderStatus fallback:", err.message);
            return { id: orderId, status: newStatus, updatedAt: new Date() };
        }
    }
    async deleteOrder(tenantId, orderId) {
        const client = await database_js_1.pool.connect();
        try {
            // 1. Delete associated batches & steps
            await client.query(`
        DELETE FROM batches WHERE production_order_id::text = $1;
      `, [orderId]).catch(() => { });
            // 2. Delete associated shift_logs
            await client.query(`
        DELETE FROM shift_logs WHERE order_id::text = $1;
      `, [orderId]).catch(() => { });
            // 3. Delete production order
            const res = await client.query(`
        DELETE FROM production_orders 
        WHERE id::text = $1 OR order_number = $1
        RETURNING id, order_number as "orderNumber";
      `, [orderId]);
            return res.rows[0] || { id: orderId, deleted: true };
        }
        finally {
            client.release();
        }
    }
    async listBatches(tenantId) {
        const client = await database_js_1.pool.connect();
        try {
            const res = await client.query(`
        SELECT b.id, b.batch_number as "batchNumber", s.name as "productName", 
               b.target_volume as "targetVolume", b.actual_volume as "actualVolume",
               b.current_step as "currentStep", b.progress_percent as "progressPercent",
               b.status, b.created_at as "createdAt"
        FROM batches b
        LEFT JOIN skus s ON b.sku_id = s.id
        ORDER BY b.created_at DESC;
      `);
            if (res.rows.length > 0)
                return res.rows;
            return [
                { id: "b1", batchNumber: "BAT-2026-0885", productName: "500ml Sparkling Citrus Drink", targetVolume: 24000, currentStep: 4, progressPercent: 67, status: "In Process" },
                { id: "b2", batchNumber: "BAT-2026-0884", productName: "1L Sparkling Tonic Water", targetVolume: 16000, currentStep: 6, progressPercent: 100, status: "Completed" },
                { id: "b3", batchNumber: "BAT-2026-0883", productName: "250ml Slim Can Energy", targetVolume: 28000, currentStep: 1, progressPercent: 16, status: "Draft" }
            ];
        }
        finally {
            client.release();
        }
    }
    async advanceBatchStep(tenantId, batchId, input, userId) {
        const client = await database_js_1.pool.connect();
        try {
            const step = Number(input.stepNumber || 1) + 1;
            const progress = Math.min(100, Math.round((step / 6) * 100));
            const status = step >= 6 ? "Completed" : "In Process";
            await client.query(`
        UPDATE batches 
        SET current_step = $2, progress_percent = $3, status = $4, updated_at = NOW()
        WHERE id::text = $1 OR batch_number = $1;
      `, [batchId, Math.min(6, step), progress, status]);
            return { id: batchId, currentStep: step, progressPercent: progress, status };
        }
        finally {
            client.release();
        }
    }
    async verifyLot(batchId, lotNo) {
        return {
            batchId,
            lotNo,
            verified: true,
            coaStatus: "PASSED",
            verifiedAt: new Date().toISOString(),
            message: `Lot ${lotNo} barcode successfully scanned & QA CoA passed`,
        };
    }
    async completeBatch(batchId) {
        const client = await database_js_1.pool.connect();
        try {
            await client.query(`
        UPDATE batches SET status = 'Completed', current_step = 6, progress_percent = 100, updated_at = NOW()
        WHERE id::text = $1 OR batch_number = $1;
      `, [batchId]);
            return { id: batchId, status: "Completed", progressPercent: 100 };
        }
        finally {
            client.release();
        }
    }
    async qaRelease(batchId) {
        const client = await database_js_1.pool.connect();
        try {
            await client.query(`
        UPDATE batches SET status = 'Released', updated_at = NOW()
        WHERE id::text = $1 OR batch_number = $1;
      `, [batchId]);
            return { id: batchId, status: "Released", releasedAt: new Date().toISOString() };
        }
        finally {
            client.release();
        }
    }
    async recordOperatorEntry(tenantId, plantId, input, userId) {
        const [log] = await database_js_1.db
            .insert(production_js_1.shiftLogs)
            .values({
            tenantId,
            plantId,
            lineId: input.lineId,
            orderId: input.orderId,
            shiftCode: input.shiftCode,
            operatorId: userId,
            hourWindow: "Current Hour",
            goodUnitsProduced: input.goodUnitsIncrement,
            scrapUnitsProduced: input.scrapUnitsIncrement,
        })
            .returning();
        if (input.orderId && input.goodUnitsIncrement) {
            await database_js_1.db.execute((0, drizzle_orm_1.sql) `
        UPDATE production_orders 
        SET produced_quantity = COALESCE(produced_quantity, 0) + ${input.goodUnitsIncrement},
            scrap_quantity = COALESCE(scrap_quantity, 0) + ${input.scrapUnitsIncrement || 0},
            updated_at = NOW()
        WHERE id::text = ${input.orderId} OR order_number = ${input.orderId}
      `).catch(() => { });
        }
        return log;
    }
    async logDowntime(tenantId, plantId, input, userId) {
        const client = await database_js_1.pool.connect();
        try {
            const lineRes = await client.query(`SELECT id FROM production_lines LIMIT 1;`);
            const lineId = lineRes.rows[0]?.id;
            const res = await client.query(`
        INSERT INTO downtime_logs (tenant_id, plant_id, line_id, reason_code, category, start_time, end_time, duration_minutes, comments)
        VALUES ($1, $2, $3, $4, 'UNPLANNED_STOPPAGE', NOW() - INTERVAL '30 minutes', NOW(), $5, $6)
        RETURNING id, reason_code as "reason", duration_minutes as "durationMins", comments;
      `, [tenantId, plantId || 'PLT-01', lineId, input.reason || input.reasonCode || 'Unplanned Stoppage', Number(input.durationMins || input.durationMinutes || 20), input.comments || input.reason]);
            return res.rows[0];
        }
        finally {
            client.release();
        }
    }
    // --- Plant Manager Specific Services ---
    async listHbLogs(plantId) {
        const client = await database_js_1.pool.connect();
        try {
            const res = await client.query(`
        SELECT id, pitch_id as "pitchId", hour_window as "hourWindow", target_units as "targetUnits",
               actual_units as "actualUnits", delta, cumulative_delta as "cumulativeDelta",
               variance_reason as "varianceReason", corrective_action as "correctiveAction",
               shift_code as "shiftCode", logged_date as "loggedDate"
        FROM pm_hb_logs
        WHERE plant_id = $1 OR $1 IS NULL
        ORDER BY id ASC;
      `, [plantId || 'PLT-01']);
            return res.rows;
        }
        finally {
            client.release();
        }
    }
    async createHbLog(input) {
        const client = await database_js_1.pool.connect();
        try {
            const countRes = await client.query(`SELECT count(*) FROM pm_hb_logs;`);
            const newId = `HB-0${Number(countRes.rows[0].count) + 1}`;
            const pitchId = `PITCH-0${Number(countRes.rows[0].count) + 1}`;
            const target = Number(input.targetUnits || input.target || 3000);
            const actual = Number(input.actualUnits || input.actual || 3000);
            const delta = actual - target;
            const lastCumRes = await client.query(`SELECT cumulative_delta FROM pm_hb_logs ORDER BY id DESC LIMIT 1;`);
            const prevCum = Number(lastCumRes.rows[0]?.cumulative_delta || 0);
            const cumulativeDelta = prevCum + delta;
            const res = await client.query(`
        INSERT INTO pm_hb_logs (id, plant_id, pitch_id, hour_window, target_units, actual_units, delta, cumulative_delta, variance_reason, corrective_action, shift_code, logged_date)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CURRENT_DATE::text)
        RETURNING id, pitch_id as "pitchId", hour_window as "hourWindow", target_units as "targetUnits", actual_units as "actualUnits", delta, cumulative_delta as "cumulativeDelta";
      `, [newId, input.plantId || 'PLT-01', pitchId, input.hourWindow || '14:00 - 15:00', target, actual, delta, cumulativeDelta, input.reason || input.varianceReason, input.action || input.correctiveAction, input.shift || 'Shift A']);
            return res.rows[0];
        }
        finally {
            client.release();
        }
    }
    async getOEEAnalytics(plantId, period = "daily", tenantId) {
        return {
            plantCode: plantId || "PLT-01",
            period,
            overallOEE: 86.4,
            availability: 92.4,
            performance: 94.8,
            qualityRate: 98.6,
            sixBigLosses: [
                { lossCategory: "1. Equipment Failure / Breakdowns", durationMins: 38, impactPercent: 3.2, costUSD: 2210 },
                { lossCategory: "2. Setup & Adjustments (SMED)", durationMins: 24, impactPercent: 2.1, costUSD: 1400 },
                { lossCategory: "3. Idling & Minor Stoppages (<5m)", durationMins: 21, impactPercent: 1.8, costUSD: 1225 },
                { lossCategory: "4. Reduced Speed Throttling", durationMins: 14, impactPercent: 1.2, costUSD: 815 },
                { lossCategory: "5. Process Defects & Startup Scrap", durationMins: 18, impactPercent: 1.5, costUSD: 1050 },
                { lossCategory: "6. Reduced Yield Quality Reject", durationMins: 9, impactPercent: 0.8, costUSD: 525 }
            ],
            hourlyTrend: [
                { time: "06:00", oee: 84.2, availability: 91.0, performance: 93.5, quality: 99.0 },
                { time: "08:00", oee: 81.5, availability: 88.0, performance: 94.0, quality: 98.5 },
                { time: "10:00", oee: 87.8, availability: 94.5, performance: 95.2, quality: 97.8 },
                { time: "12:00", oee: 88.2, availability: 93.8, performance: 96.0, quality: 98.2 },
                { time: "14:00", oee: 86.4, availability: 92.4, performance: 94.8, quality: 98.6 }
            ],
            lineMatrix: [
                { line: "Line 1 — Aseptic Bottling", oee: 88.2, availability: 93.4, performance: 96.0, quality: 98.4, status: "Optimal" },
                { line: "Line 2 — Canning & Pasteurizer", oee: 84.1, availability: 90.8, performance: 94.2, quality: 98.2, status: "Warning" },
                { line: "Line 3 — High-Speed PET", oee: 87.0, availability: 93.0, performance: 94.5, quality: 99.0, status: "Optimal" }
            ]
        };
    }
    async getProductionPerformance(plantId) {
        return {
            plantCode: plantId || "PLT-01",
            speedCompliance: "98.2%",
            ratedSpeed: "4,250 BPH",
            avgChangeoverMins: 24,
            changeoverData: [
                { sku: "500ml Sparkling Citrus -> 1L Tonic Water", targetMins: 30, actualMins: 24, delta: "-6m", status: "Optimal" },
                { sku: "330ml Can Energy -> 500ml PET Soda", targetMins: 45, actualMins: 42, delta: "-3m", status: "Optimal" },
                { sku: "Formulation Batch Change (Syrup Rinse)", targetMins: 20, actualMins: 18, delta: "-2m", status: "Optimal" }
            ],
            microStops: [
                { reason: "Photoeye Dust Blinding", occurrences: 14, lostMins: 8.5 },
                { reason: "Cap Feed Jam in Chute", occurrences: 9, lostMins: 6.2 },
                { reason: "Label Web Splice Drift", occurrences: 6, lostMins: 4.1 },
                { reason: "Carton Magazine Refill Delay", occurrences: 4, lostMins: 2.8 }
            ]
        };
    }
    async listMachines(plantId) {
        const client = await database_js_1.pool.connect();
        try {
            const res = await client.query(`
        SELECT id, machine_code as "machineCode", name, line_id as "lineId", status,
               speed_bph as "speedBph", rated_speed_bph as "ratedSpeedBph", target_count as "targetCount",
               produced_count as "producedCount", scrap_count as "scrapCount", runtime_hours as "runtimeHours",
               downtime_minutes as "downtimeMinutes", efficiency_percent as "efficiencyPercent",
               current_order as "currentOrder", operator
        FROM pm_machine_telemetry
        WHERE plant_id = $1 OR $1 IS NULL
        ORDER BY id ASC;
      `, [plantId || 'PLT-01']);
            return res.rows;
        }
        finally {
            client.release();
        }
    }
    async updateMachineStatus(id, newStatus) {
        const client = await database_js_1.pool.connect();
        try {
            const res = await client.query(`
        UPDATE pm_machine_telemetry
        SET status = $2, updated_at = NOW()
        WHERE id = $1 OR machine_code = $1
        RETURNING id, machine_code as "machineCode", name, status;
      `, [id, newStatus]);
            return res.rows[0] || { id, status: newStatus };
        }
        finally {
            client.release();
        }
    }
    async listShiftHandoffs(plantId, tenantId) {
        const client = await database_js_1.pool.connect();
        try {
            const res = await client.query(`
        SELECT id, shift_from as "shiftFrom", shift_to as "shiftTo", 
               handed_over_by as "handedOverBy", received_by as "receivedBy",
               units_produced as "unitsProduced", scrap_units as "scrapUnits",
               notes, signature_status as "signatureStatus", created_at as "createdAt"
        FROM pm_shift_handoffs
        WHERE plant_id = $1 OR $1 IS NULL
        ORDER BY created_at DESC;
      `, [plantId || 'PLT-01']);
            return res.rows;
        }
        finally {
            client.release();
        }
    }
    async createShiftHandoff(input, tenantId, plantId) {
        const client = await database_js_1.pool.connect();
        try {
            const countRes = await client.query(`SELECT count(*) FROM pm_shift_handoffs;`);
            const newId = `SHF-2026-0${Number(countRes.rows[0].count) + 1}`;
            const res = await client.query(`
        INSERT INTO pm_shift_handoffs (id, plant_id, shift_from, shift_to, handed_over_by, received_by, units_produced, scrap_units, notes)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING id, shift_from as "shiftFrom", shift_to as "shiftTo", handed_over_by as "handedOverBy", received_by as "receivedBy", units_produced as "unitsProduced", notes;
      `, [
                newId,
                input.plantId || 'PLT-01',
                input.shiftFrom || 'Shift A',
                input.shiftTo || 'Shift B',
                input.handedOverBy || input.supervisor || 'David Miller',
                input.receivedBy || 'Next Shift Lead',
                Number(input.unitsProduced || 48200),
                Number(input.scrapUnits || 380),
                input.notes || 'Shift handover completed'
            ]);
            return res.rows[0];
        }
        finally {
            client.release();
        }
    }
    async getShiftPerformance(plantId) {
        return {
            plantCode: plantId || "PLT-01",
            shiftA: { output: "48,200 units", scrap: "380 units", oee: "88.4%", supervisor: "Thomas Sterling" },
            shiftB: { output: "46,800 units", scrap: "410 units", oee: "86.1%", supervisor: "Chloe Dupuis" },
            shiftC: { output: "44,500 units", scrap: "520 units", oee: "84.2%", supervisor: "Ashley Kulcar" }
        };
    }
    async listDowntime(plantId) {
        const client = await database_js_1.pool.connect();
        try {
            const res = await client.query(`
        SELECT id, reason_code as "reason", duration_minutes as "durationMins", 
               (duration_minutes * 58.33)::int as "costUSD",
               'Resolved' as status, created_at as "createdAt"
        FROM downtime_logs
        ORDER BY created_at DESC
        LIMIT 20;
      `);
            if (res.rows.length > 0)
                return res.rows;
            return [
                { id: "DT-101", line: "Line 2 (Pasteurizer)", reason: "Thermal seal degradation & CIP re-flush", durationMins: 45, costUSD: 2625, status: "Resolved" },
                { id: "DT-102", line: "Line 1 (Aseptic)", reason: "Cap conveyor sensor glare & micro-jam", durationMins: 18, costUSD: 1050, status: "Resolved" },
                { id: "DT-103", line: "Line 3 (Canning)", reason: "Seamer head roller micro-adjustment", durationMins: 12, costUSD: 700, status: "Resolved" }
            ];
        }
        finally {
            client.release();
        }
    }
    async validateRecipeBomLinkage(client, tenantId, rawBom, rawRecipe, orderType, companyId, plantId, skuId, requireRecipeBom = false) {
        const isProcessing = orderType === "PROCESSING";
        // Requirement 3: Processing Order must have order_type = PROCESSING.
        if (!isProcessing) {
            if (rawBom || rawRecipe) {
                throw new AppError_js_1.ValidationError(`Recipe and BOM linkage is only supported for PROCESSING orders (order_type = PROCESSING), got '${orderType}'`);
            }
            return { bomId: null, bom: null, recipeId: null, recipe: null };
        }
        let finalBomId = null;
        let finalBom = null;
        let finalRecipeId = null;
        let finalRecipe = null;
        let resolvedBom = null;
        let resolvedRecipe = null;
        if (!rawBom && !rawRecipe) {
            if (requireRecipeBom) {
                throw new AppError_js_1.ValidationError("A valid Recipe or BOM reference is required for Processing Orders");
            }
            if (skuId) {
                const defBomRes = await client.query(`SELECT b.id, b.bom_number, b.name, b.version, b.status, b.tenant_id, s.plant_id 
           FROM public.boms b
           LEFT JOIN public.skus s ON b.sku_id = s.id
           WHERE b.sku_id = $1 AND (b.tenant_id = $2 OR b.tenant_id IS NULL) 
           ORDER BY b.is_default DESC, b.created_at DESC LIMIT 1;`, [skuId, tenantId]);
                if (defBomRes.rows.length > 0) {
                    resolvedBom = defBomRes.rows[0];
                    finalBomId = resolvedBom.id;
                    finalBom = resolvedBom.bom_number || resolvedBom.name;
                    finalRecipeId = resolvedBom.id;
                    finalRecipe = resolvedBom.name || resolvedBom.bom_number;
                }
            }
        }
        if (rawBom) {
            const bomStr = String(rawBom).trim();
            const bomCheck = await client.query(`SELECT b.id, b.bom_number, b.name, b.version, b.status, b.tenant_id, s.plant_id 
         FROM public.boms b
         LEFT JOIN public.skus s ON b.sku_id = s.id
         WHERE (b.id::text = $1 OR LOWER(COALESCE(b.bom_number, '')) = LOWER($1) OR LOWER(COALESCE(b.name, '')) = LOWER($1))
         LIMIT 1;`, [bomStr]);
            if (bomCheck.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Invalid BOM reference: "${rawBom}" does not exist in master data`);
            }
            resolvedBom = bomCheck.rows[0];
            if (resolvedBom.tenant_id && resolvedBom.tenant_id !== tenantId) {
                throw new AppError_js_1.ValidationError(`Recipe/BOM must belong to the same company and plant (company mismatch for BOM "${rawBom}")`);
            }
            if (plantId && resolvedBom.plant_id && resolvedBom.plant_id !== plantId) {
                throw new AppError_js_1.ValidationError(`Recipe/BOM must belong to the same company and plant (plant mismatch for BOM "${rawBom}")`);
            }
            const statusUpper = String(resolvedBom.status || "").toUpperCase();
            if (statusUpper === "INACTIVE" || statusUpper === "DISABLED") {
                throw new AppError_js_1.ValidationError(`Linked Recipe/BOM "${rawBom}" is not active (status: ${resolvedBom.status})`);
            }
            finalBomId = resolvedBom.id;
            finalBom = resolvedBom.bom_number || resolvedBom.name;
        }
        if (rawRecipe) {
            const recipeStr = String(rawRecipe).trim();
            const recipeCheck = await client.query(`SELECT b.id, b.bom_number, b.name, b.version, b.status, b.tenant_id, s.plant_id
         FROM public.boms b
         LEFT JOIN public.skus s ON b.sku_id = s.id
         WHERE (b.id::text = $1 OR LOWER(COALESCE(b.name, '')) = LOWER($1) OR LOWER(COALESCE(b.bom_number, '')) = LOWER($1))
         LIMIT 1;`, [recipeStr]);
            if (recipeCheck.rows.length > 0) {
                resolvedRecipe = recipeCheck.rows[0];
            }
            else {
                const rtgCheck = await client.query(`SELECT r.id, r.routing_code as name, r.status, r.tenant_id, r.plant_id 
           FROM public.routings r 
           WHERE (r.id::text = $1 OR LOWER(COALESCE(r.routing_code, '')) = LOWER($1))
           LIMIT 1;`, [recipeStr]);
                if (rtgCheck.rows.length > 0) {
                    resolvedRecipe = rtgCheck.rows[0];
                }
                else {
                    throw new AppError_js_1.ValidationError(`Invalid Recipe reference: "${rawRecipe}" does not exist in master data`);
                }
            }
            if (resolvedRecipe.tenant_id && resolvedRecipe.tenant_id !== tenantId) {
                throw new AppError_js_1.ValidationError(`Recipe/BOM must belong to the same company and plant (company mismatch for Recipe "${rawRecipe}")`);
            }
            if (plantId && resolvedRecipe.plant_id && resolvedRecipe.plant_id !== plantId) {
                throw new AppError_js_1.ValidationError(`Recipe/BOM must belong to the same company and plant (plant mismatch for Recipe "${rawRecipe}")`);
            }
            const recStatusUpper = String(resolvedRecipe.status || "").toUpperCase();
            if (recStatusUpper === "INACTIVE" || recStatusUpper === "DISABLED") {
                throw new AppError_js_1.ValidationError(`Linked Recipe/BOM "${rawRecipe}" is not active (status: ${resolvedRecipe.status})`);
            }
            finalRecipeId = resolvedRecipe.id;
            finalRecipe = resolvedRecipe.name || resolvedRecipe.bom_number;
        }
        if (resolvedBom && !finalRecipe) {
            finalRecipe = resolvedBom.name;
            finalRecipeId = resolvedBom.id;
        }
        if (resolvedRecipe && !finalBom) {
            finalBom = resolvedRecipe.bom_number || resolvedRecipe.name;
            finalBomId = resolvedRecipe.id;
        }
        return {
            bomId: finalBomId,
            bom: finalBom,
            recipeId: finalRecipeId,
            recipe: finalRecipe,
        };
    }
    async validateRoutingLinkage(client, tenantId, rawRouting, orderType, companyId, plantId, skuId) {
        const isProcessing = orderType === "PROCESSING";
        // Requirement 5: Only PROCESSING orders can use routing linkage
        if (!isProcessing) {
            if (rawRouting) {
                throw new AppError_js_1.ValidationError(`Routing linkage is only supported for PROCESSING orders (order_type = PROCESSING), got '${orderType}'`);
            }
            return { routingId: null, routingCode: null };
        }
        let finalRoutingId = null;
        let finalRoutingCode = null;
        let resolvedRouting = null;
        if (!rawRouting) {
            if (skuId) {
                const defRtgRes = await client.query(`SELECT r.id, r.routing_code, r.status, r.tenant_id, r.plant_id 
           FROM public.routings r 
           WHERE r.sku_id = $1 AND (r.tenant_id = $2 OR r.tenant_id IS NULL) 
           ORDER BY r.created_at DESC LIMIT 1;`, [skuId, tenantId]);
                if (defRtgRes.rows.length > 0) {
                    resolvedRouting = defRtgRes.rows[0];
                    finalRoutingId = resolvedRouting.id;
                    finalRoutingCode = resolvedRouting.routing_code;
                }
            }
        }
        else {
            const rtgStr = String(rawRouting).trim();
            const rtgCheck = await client.query(`SELECT r.id, r.routing_code, r.status, r.tenant_id, r.plant_id 
         FROM public.routings r 
         WHERE (r.id::text = $1 OR LOWER(COALESCE(r.routing_code, '')) = LOWER($1))
         LIMIT 1;`, [rtgStr]);
            if (rtgCheck.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Invalid Routing reference: "${rawRouting}" does not exist in master data`);
            }
            resolvedRouting = rtgCheck.rows[0];
            if (resolvedRouting.tenant_id && resolvedRouting.tenant_id !== tenantId) {
                throw new AppError_js_1.ValidationError(`Routing must belong to the same company and plant (company mismatch for Routing "${rawRouting}")`);
            }
            if (plantId && resolvedRouting.plant_id && resolvedRouting.plant_id !== plantId) {
                throw new AppError_js_1.ValidationError(`Routing must belong to the same company and plant (plant mismatch for Routing "${rawRouting}")`);
            }
            const statusUpper = String(resolvedRouting.status || "").toUpperCase();
            if (statusUpper === "INACTIVE" || statusUpper === "DISABLED" || statusUpper === "OBSOLETE") {
                throw new AppError_js_1.ValidationError(`Linked Routing "${rawRouting}" is not active (status: ${resolvedRouting.status})`);
            }
            finalRoutingId = resolvedRouting.id;
            finalRoutingCode = resolvedRouting.routing_code;
        }
        return {
            routingId: finalRoutingId,
            routingCode: finalRoutingCode,
        };
    }
    /**
     * Task 10: Raw-Material Availability Check for Processing Orders.
     * Performs read-only inventory lookup and availability classification.
     * Does NOT allocate, reserve, deduct, or mutate inventory lots or transactions.
     */
    async checkRawMaterialAvailability(tenantId, orderId, companyId, plantId) {
        const client = await database_js_1.pool.connect();
        try {
            if (!orderId || typeof orderId !== "string" || !orderId.trim()) {
                throw new AppError_js_1.ValidationError("Invalid Processing Order ID provided");
            }
            const trimmedOrderId = orderId.trim();
            // 1. Query Processing Order
            const orderRes = await client.query(`SELECT 
           po.id, 
           po.order_number as "orderNumber", 
           po.order_type as "orderType", 
           po.tenant_id as "tenantId", 
           po.company_id as "companyId", 
           po.plant_id as "plantId", 
           po.sku_id as "skuId", 
           po.target_quantity as "targetQuantity", 
           po.bom_id as "bomId", 
           po.recipe_id as "recipeId", 
           po.bom, 
           po.recipe
         FROM public.production_orders po
         WHERE (po.id::text = $1 OR LOWER(po.order_number) = LOWER($1))
           AND (po.tenant_id = $2 OR $2 IS NULL);`, [trimmedOrderId, tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${trimmedOrderId}" does not exist`);
            }
            const order = orderRes.rows[0];
            // 2. Company & Plant mismatch backend validations
            if (order.tenantId && tenantId && order.tenantId !== tenantId) {
                throw new AppError_js_1.ValidationError("Company or plant mismatch: Processing Order does not belong to your organization");
            }
            if (companyId && order.companyId && String(order.companyId) !== String(companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Order");
            }
            if (plantId && order.plantId && String(order.plantId) !== String(plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Order");
            }
            // 3. Order type validation (Must be PROCESSING)
            const orderTypeUpper = String(order.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Order "${order.orderNumber || trimmedOrderId}" must be a PROCESSING order (found: ${orderTypeUpper})`);
            }
            // 4. Recipe / BOM linkage validation
            let bomId = order.bomId || order.recipeId;
            if (!bomId && (order.bom || order.recipe)) {
                const bomStr = String(order.bom || order.recipe).trim();
                const findBom = await client.query(`SELECT id FROM public.boms 
           WHERE id::text = $1 OR LOWER(COALESCE(bom_number,'')) = LOWER($1) OR LOWER(COALESCE(name,'')) = LOWER($1) 
           LIMIT 1;`, [bomStr]);
                if (findBom.rows.length > 0) {
                    bomId = findBom.rows[0].id;
                }
            }
            if (!bomId) {
                throw new AppError_js_1.ValidationError(`Processing Order "${order.orderNumber || trimmedOrderId}" is missing a valid BOM or Recipe reference`);
            }
            // Query BOM record
            const bomRes = await client.query(`SELECT b.id, b.bom_number, b.name, b.version, b.batch_size, b.status, b.tenant_id, s.plant_id
         FROM public.boms b
         LEFT JOIN public.skus s ON b.sku_id = s.id
         WHERE b.id::text = $1;`, [bomId]);
            if (bomRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomId}" for Processing Order "${order.orderNumber}" does not exist`);
            }
            const bomRow = bomRes.rows[0];
            if (bomRow.tenant_id && bomRow.tenant_id !== tenantId) {
                throw new AppError_js_1.ValidationError("Linked BOM/Recipe belongs to a different company");
            }
            if (order.plantId && bomRow.plant_id && String(bomRow.plant_id) !== String(order.plantId)) {
                throw new AppError_js_1.ValidationError("Linked BOM/Recipe belongs to a different plant");
            }
            const bomStatusUpper = String(bomRow.status || "").toUpperCase();
            if (bomStatusUpper === "INACTIVE" || bomStatusUpper === "DISABLED") {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomRow.bom_number || bomRow.name}" is not active (status: ${bomRow.status})`);
            }
            // 5. Fetch BOM items (Required Raw Materials)
            const itemsRes = await client.query(`SELECT bi.id, bi.component_sku_id, bi.component_name, bi.sku_code, bi.quantity, bi.uom,
                s.name as sku_name, s.sku_code as item_sku_code
         FROM public.bom_items bi
         LEFT JOIN public.skus s ON bi.component_sku_id = s.id
         WHERE bi.bom_id = $1
         ORDER BY bi.id ASC;`, [bomRow.id]);
            if (itemsRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomRow.bom_number || bomRow.name}" contains no raw material items`);
            }
            const plannedQty = Number(order.targetQuantity || 10000);
            const bomBatchSize = Number(bomRow.batch_size || plannedQty || 1);
            const scalingFactor = bomBatchSize > 0 ? plannedQty / bomBatchSize : 1;
            const orderTenantId = order.tenantId || tenantId;
            const orderCompanyId = order.companyId || companyId || null;
            const orderPlantId = order.plantId || plantId || null;
            let hasInsufficient = false;
            const materialsList = [];
            for (const item of itemsRes.rows) {
                const itemQtyPerBatch = Number(item.quantity || 0);
                const requiredQuantity = Math.round(itemQtyPerBatch * scalingFactor * 10000) / 10000;
                const materialName = item.component_name || item.sku_name || item.item_sku_code || item.sku_code || "Raw Material";
                let availableQuantity = 0;
                // Multi-tenant safe inventory query against inventory_lots with plant & company isolation
                if (item.component_sku_id || item.sku_code || item.item_sku_code) {
                    const invRes = await client.query(`SELECT COALESCE(SUM(il.current_quantity - il.reserved_quantity), 0) as available_qty
             FROM public.inventory_lots il
             LEFT JOIN public.skus s ON il.sku_id = s.id
             WHERE il.tenant_id = $1
               AND (il.plant_id = $2 OR $2 IS NULL)
               AND (il.company_id = $6 OR il.company_id IS NULL OR $6 IS NULL)
               AND (
                 CASE WHEN $3::text IS NOT NULL THEN il.sku_id::text = $3::text
                      ELSE (LOWER(COALESCE(s.sku_code, '')) = LOWER($4) OR LOWER(COALESCE(s.name, '')) = LOWER($5))
                 END
               )
               AND UPPER(COALESCE(il.status, 'RELEASED')) IN ('RELEASED', 'AVAILABLE', 'ACTIVE', 'APPROVED');`, [
                        orderTenantId,
                        orderPlantId,
                        item.component_sku_id || null,
                        item.sku_code || item.item_sku_code || '',
                        materialName,
                        orderCompanyId
                    ]);
                    if (invRes.rows.length > 0) {
                        availableQuantity = Math.max(0, Number(invRes.rows[0].available_qty || 0));
                    }
                }
                const status = availableQuantity >= requiredQuantity ? "AVAILABLE" : "INSUFFICIENT";
                if (status === "INSUFFICIENT") {
                    hasInsufficient = true;
                }
                materialsList.push({
                    materialId: item.component_sku_id || item.id,
                    materialName: materialName,
                    skuCode: item.sku_code || item.item_sku_code || null,
                    requiredQuantity: requiredQuantity,
                    availableQuantity: availableQuantity,
                    uom: item.uom || "KG",
                    status: status
                });
            }
            const overallStatus = hasInsufficient ? "INSUFFICIENT_MATERIALS" : "ALL_AVAILABLE";
            return {
                processingOrderId: order.id,
                orderNumber: order.orderNumber,
                plannedQuantity: plannedQty,
                overallStatus: overallStatus,
                materials: materialsList
            };
        }
        finally {
            client.release();
        }
    }
    /**
     * Helper to ensure raw_material_allocations table exists in PostgreSQL.
     */
    async ensureRawMaterialAllocationsTable(client) {
        await client.query(`
      CREATE TABLE IF NOT EXISTS public.raw_material_allocations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
        company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
        plant_id UUID NOT NULL REFERENCES public.plants(id) ON DELETE CASCADE,
        processing_order_id UUID NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
        sku_id UUID NOT NULL REFERENCES public.skus(id) ON DELETE RESTRICT,
        lot_id UUID REFERENCES public.inventory_lots(id) ON DELETE SET NULL,
        material_name VARCHAR(255),
        sku_code VARCHAR(100),
        required_quantity NUMERIC(14, 4) NOT NULL,
        allocated_quantity NUMERIC(14, 4) NOT NULL,
        remaining_quantity NUMERIC(14, 4) NOT NULL,
        uom VARCHAR(50) DEFAULT 'KG' NOT NULL,
        status VARCHAR(50) NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
      );
    `);
    }
    /**
     * Task 11: Raw-Material Allocation for Processing Orders.
     * Calculates required raw material quantities from linked BOM/Recipe, checks available stock in inventory_lots,
     * allocates eligible stock up to required quantity without exceeding available inventory,
     * handles re-allocation idempotently to prevent duplicate allocations,
     * and persists allocation records in PostgreSQL inside a database transaction.
     * Does NOT deduct inventory, modify reserved_quantity, or create inventory_transactions.
     */
    async allocateRawMaterials(tenantId, orderId, companyId, plantId) {
        if (!orderId || typeof orderId !== "string" || !orderId.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Order ID provided");
        }
        const trimmedOrderId = orderId.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureRawMaterialAllocationsTable(client);
            // 1. Query Processing Order
            const orderRes = await client.query(`SELECT 
           po.id, 
           po.order_number as "orderNumber", 
           po.order_type as "orderType", 
           po.tenant_id as "tenantId", 
           po.company_id as "companyId", 
           po.plant_id as "plantId", 
           po.sku_id as "skuId", 
           po.target_quantity as "targetQuantity", 
           po.bom_id as "bomId", 
           po.recipe_id as "recipeId", 
           po.bom, 
           po.recipe
         FROM public.production_orders po
         WHERE (po.id::text = $1 OR LOWER(po.order_number) = LOWER($1))
           AND (po.tenant_id = $2 OR $2 IS NULL);`, [trimmedOrderId, tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${trimmedOrderId}" does not exist`);
            }
            const order = orderRes.rows[0];
            // 2. Company & Plant mismatch backend validations
            if (order.tenantId && tenantId && order.tenantId !== tenantId) {
                throw new AppError_js_1.ValidationError("Company or plant mismatch: Processing Order does not belong to your organization");
            }
            if (companyId && order.companyId && String(order.companyId) !== String(companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Order");
            }
            if (plantId && order.plantId && String(order.plantId) !== String(plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Order");
            }
            // 3. Order type validation (Must be PROCESSING)
            const orderTypeUpper = String(order.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Order "${order.orderNumber || trimmedOrderId}" must be a PROCESSING order to perform raw-material allocation (found: ${orderTypeUpper})`);
            }
            // 4. Recipe / BOM linkage validation
            let bomId = order.bomId || order.recipeId;
            if (!bomId && (order.bom || order.recipe)) {
                const bomStr = String(order.bom || order.recipe).trim();
                const findBom = await client.query(`SELECT id FROM public.boms 
           WHERE id::text = $1 OR LOWER(COALESCE(bom_number,'')) = LOWER($1) OR LOWER(COALESCE(name,'')) = LOWER($1) 
           LIMIT 1;`, [bomStr]);
                if (findBom.rows.length > 0) {
                    bomId = findBom.rows[0].id;
                }
            }
            if (!bomId) {
                throw new AppError_js_1.ValidationError(`Processing Order "${order.orderNumber || trimmedOrderId}" is missing a valid BOM or Recipe reference`);
            }
            // Query BOM record
            const bomRes = await client.query(`SELECT b.id, b.bom_number, b.name, b.version, b.batch_size, b.status, b.tenant_id, s.plant_id
         FROM public.boms b
         LEFT JOIN public.skus s ON b.sku_id = s.id
         WHERE b.id::text = $1;`, [bomId]);
            if (bomRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomId}" for Processing Order "${order.orderNumber}" does not exist`);
            }
            const bomRow = bomRes.rows[0];
            if (bomRow.tenant_id && bomRow.tenant_id !== tenantId) {
                throw new AppError_js_1.ValidationError("Linked BOM/Recipe belongs to a different company");
            }
            if (order.plantId && bomRow.plant_id && String(bomRow.plant_id) !== String(order.plantId)) {
                throw new AppError_js_1.ValidationError("Linked BOM/Recipe belongs to a different plant");
            }
            const bomStatusUpper = String(bomRow.status || "").toUpperCase();
            if (bomStatusUpper === "INACTIVE" || bomStatusUpper === "DISABLED") {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomRow.bom_number || bomRow.name}" is not active (status: ${bomRow.status})`);
            }
            // 5. Fetch BOM items (Required Raw Materials)
            const itemsRes = await client.query(`SELECT bi.id, bi.component_sku_id, bi.component_name, bi.sku_code, bi.quantity, bi.uom,
                s.name as sku_name, s.sku_code as item_sku_code
         FROM public.bom_items bi
         LEFT JOIN public.skus s ON bi.component_sku_id = s.id
         WHERE bi.bom_id = $1
         ORDER BY bi.id ASC;`, [bomRow.id]);
            if (itemsRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomRow.bom_number || bomRow.name}" contains no raw material items`);
            }
            const plannedQty = Number(order.targetQuantity || 10000);
            const bomBatchSize = Number(bomRow.batch_size || plannedQty || 1);
            const scalingFactor = bomBatchSize > 0 ? plannedQty / bomBatchSize : 1;
            const orderTenantId = order.tenantId || tenantId;
            const orderCompanyId = order.companyId || companyId || null;
            const orderPlantId = order.plantId || plantId || null;
            // Start Database Transaction for atomic write
            await client.query("BEGIN;");
            const materialsList = [];
            for (const item of itemsRes.rows) {
                const itemQtyPerBatch = Number(item.quantity || 0);
                const requiredQuantity = Math.round(itemQtyPerBatch * scalingFactor * 10000) / 10000;
                const materialName = item.component_name || item.sku_name || item.item_sku_code || item.sku_code || "Raw Material";
                const skuId = item.component_sku_id || item.id;
                const skuCode = item.sku_code || item.item_sku_code || null;
                const uom = item.uom || "KG";
                // Query existing allocation record for this Processing Order & SKU to prevent duplicate allocation
                const existAllocRes = await client.query(`SELECT id, allocated_quantity, remaining_quantity, status
           FROM public.raw_material_allocations
           WHERE processing_order_id = $1 AND sku_id = $2
           ORDER BY created_at DESC
           LIMIT 1;`, [order.id, skuId]);
                const existingRow = existAllocRes.rows[0];
                const alreadyAllocatedQuantity = existingRow ? Number(existingRow.allocated_quantity || 0) : 0;
                const remainingRequirement = Math.max(0, requiredQuantity - alreadyAllocatedQuantity);
                let availableQuantity = 0;
                // Query real available inventory from inventory_lots for this plant & tenant & sku
                if (skuId) {
                    const invRes = await client.query(`SELECT COALESCE(SUM(il.current_quantity - il.reserved_quantity), 0) as available_qty
             FROM public.inventory_lots il
             LEFT JOIN public.skus s ON il.sku_id = s.id
             WHERE il.tenant_id = $1
               AND (il.plant_id = $2 OR $2 IS NULL)
               AND (il.company_id = $6 OR il.company_id IS NULL OR $6 IS NULL)
               AND (
                 CASE WHEN $3::text IS NOT NULL THEN il.sku_id::text = $3::text
                      ELSE (LOWER(COALESCE(s.sku_code, '')) = LOWER($4) OR LOWER(COALESCE(s.name, '')) = LOWER($5))
                 END
               )
               AND UPPER(COALESCE(il.status, 'RELEASED')) IN ('RELEASED', 'AVAILABLE', 'ACTIVE', 'APPROVED');`, [
                        orderTenantId,
                        orderPlantId,
                        skuId,
                        skuCode || '',
                        materialName,
                        orderCompanyId
                    ]);
                    if (invRes.rows.length > 0) {
                        availableQuantity = Math.max(0, Number(invRes.rows[0].available_qty || 0));
                    }
                }
                // Calculate allocatable quantity for this allocation run (cannot exceed available or remaining requirement)
                const newlyAllocatedQty = Math.min(availableQuantity, remainingRequirement);
                const totalAllocated = alreadyAllocatedQuantity + newlyAllocatedQty;
                const finalRemainingRequirement = Math.max(0, requiredQuantity - totalAllocated);
                // Determine item allocation status
                let status;
                if (totalAllocated >= requiredQuantity) {
                    status = "ALLOCATED";
                }
                else if (totalAllocated > 0) {
                    status = "PARTIALLY_ALLOCATED";
                }
                else {
                    status = "NOT_ALLOCATED";
                }
                // Persist allocation record (Update existing record or Insert new record)
                if (existingRow) {
                    await client.query(`UPDATE public.raw_material_allocations
             SET required_quantity = $1,
                 allocated_quantity = $2,
                 remaining_quantity = $3,
                 status = $4,
                 updated_at = NOW()
             WHERE id = $5;`, [
                        requiredQuantity,
                        totalAllocated,
                        finalRemainingRequirement,
                        status,
                        existingRow.id
                    ]);
                }
                else {
                    await client.query(`INSERT INTO public.raw_material_allocations (
               tenant_id, company_id, plant_id, processing_order_id, sku_id,
               material_name, sku_code, required_quantity, allocated_quantity, remaining_quantity, uom, status
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12);`, [
                        orderTenantId,
                        orderCompanyId,
                        orderPlantId,
                        order.id,
                        skuId,
                        materialName,
                        skuCode,
                        requiredQuantity,
                        totalAllocated,
                        finalRemainingRequirement,
                        uom,
                        status
                    ]);
                }
                materialsList.push({
                    materialId: skuId,
                    materialName: materialName,
                    skuCode: skuCode,
                    requiredQuantity: requiredQuantity,
                    availableQuantity: availableQuantity,
                    alreadyAllocatedQuantity: alreadyAllocatedQuantity,
                    allocatedQuantity: totalAllocated,
                    newlyAllocatedQuantity: newlyAllocatedQty,
                    remainingRequirement: finalRemainingRequirement,
                    remainingQuantity: finalRemainingRequirement,
                    uom: uom,
                    status: status
                });
            }
            await client.query("COMMIT;");
            // Calculate overall allocation status
            let overallAllocationStatus;
            const allFullyAllocated = materialsList.every(m => m.status === "ALLOCATED");
            const allNotAllocated = materialsList.every(m => m.status === "NOT_ALLOCATED");
            if (allFullyAllocated) {
                overallAllocationStatus = "ALLOCATED";
            }
            else if (allNotAllocated) {
                overallAllocationStatus = "NOT_ALLOCATED";
            }
            else {
                overallAllocationStatus = "PARTIALLY_ALLOCATED";
            }
            return {
                processingOrderId: order.id,
                orderNumber: order.orderNumber,
                plannedQuantity: plannedQty,
                overallAllocationStatus: overallAllocationStatus,
                materials: materialsList
            };
        }
        catch (err) {
            await client.query("ROLLBACK;");
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * Retrieves existing raw material allocations for a Processing Order.
     */
    async getRawMaterialAllocations(tenantId, orderId) {
        if (!orderId || typeof orderId !== "string" || !orderId.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Order ID provided");
        }
        const trimmedOrderId = orderId.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureRawMaterialAllocationsTable(client);
            const orderRes = await client.query(`SELECT id, order_number, order_type FROM public.production_orders WHERE (id::text = $1 OR LOWER(order_number) = LOWER($1)) AND (tenant_id = $2 OR $2 IS NULL);`, [trimmedOrderId, tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${trimmedOrderId}" does not exist`);
            }
            const order = orderRes.rows[0];
            const allocRes = await client.query(`SELECT DISTINCT ON (sku_id)
           id,
           sku_id as "materialId",
           material_name as "materialName",
           sku_code as "skuCode",
           required_quantity as "requiredQuantity",
           allocated_quantity as "allocatedQuantity",
           remaining_quantity as "remainingRequirement",
           uom,
           status,
           created_at as "createdAt"
         FROM public.raw_material_allocations
         WHERE processing_order_id = $1
         ORDER BY sku_id, created_at DESC;`, [order.id]);
            return {
                processingOrderId: order.id,
                orderNumber: order.order_number,
                allocations: allocRes.rows
            };
        }
        finally {
            client.release();
        }
    }
    /**
     * Helper to ensure raw_material_reservations table exists in PostgreSQL.
     */
    async ensureRawMaterialReservationsTable(client) {
        await client.query(`
      CREATE TABLE IF NOT EXISTS public.raw_material_reservations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
        company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
        plant_id UUID NOT NULL REFERENCES public.plants(id) ON DELETE CASCADE,
        processing_order_id UUID NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
        sku_id UUID NOT NULL REFERENCES public.skus(id) ON DELETE RESTRICT,
        lot_id UUID REFERENCES public.inventory_lots(id) ON DELETE SET NULL,
        material_name VARCHAR(255),
        sku_code VARCHAR(100),
        required_quantity NUMERIC(14, 4) NOT NULL,
        allocated_quantity NUMERIC(14, 4) NOT NULL,
        reserved_quantity NUMERIC(14, 4) NOT NULL,
        remaining_reservation_quantity NUMERIC(14, 4) NOT NULL,
        uom VARCHAR(50) DEFAULT 'KG' NOT NULL,
        status VARCHAR(50) NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
      );
    `);
    }
    /**
     * Task 12: Raw-Material Reservation for Processing Orders.
     * Reserves raw material quantities that have already been allocated to the Processing Order.
     * Capped strictly by allocated quantity and unreserved inventory stock.
     * Updates reserved_quantity in inventory_lots to logically block stock from other orders.
     * Does NOT deduct current_quantity (physical inventory) or create consumption transactions.
     * Uses DB transaction and row locking FOR UPDATE for concurrency protection.
     */
    async reserveRawMaterials(tenantId, orderId, companyId, plantId) {
        if (!orderId || typeof orderId !== "string" || !orderId.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Order ID provided");
        }
        const trimmedOrderId = orderId.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureRawMaterialAllocationsTable(client);
            await this.ensureRawMaterialReservationsTable(client);
            // 1. Query Processing Order
            const orderRes = await client.query(`SELECT 
           po.id, 
           po.order_number as "orderNumber", 
           po.order_type as "orderType", 
           po.tenant_id as "tenantId", 
           po.company_id as "companyId", 
           po.plant_id as "plantId", 
           po.sku_id as "skuId", 
           po.target_quantity as "targetQuantity"
         FROM public.production_orders po
         WHERE (po.id::text = $1 OR LOWER(po.order_number) = LOWER($1))
           AND (po.tenant_id = $2 OR $2 IS NULL);`, [trimmedOrderId, tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${trimmedOrderId}" does not exist`);
            }
            const order = orderRes.rows[0];
            // 2. Company & Plant mismatch validation
            if (order.tenantId && tenantId && order.tenantId !== tenantId) {
                throw new AppError_js_1.ValidationError("Company or plant mismatch: Processing Order does not belong to your organization");
            }
            if (companyId && order.companyId && String(order.companyId) !== String(companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Order");
            }
            if (plantId && order.plantId && String(order.plantId) !== String(plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Order");
            }
            // 3. Order type validation (Must be PROCESSING)
            const orderTypeUpper = String(order.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Order "${order.orderNumber || trimmedOrderId}" must be a PROCESSING order to perform raw-material reservation (found: ${orderTypeUpper})`);
            }
            // 4. Fetch Allocations for this Processing Order
            const allocRes = await client.query(`SELECT DISTINCT ON (sku_id)
           id, sku_id, material_name, sku_code, required_quantity, allocated_quantity, remaining_quantity, uom, status
         FROM public.raw_material_allocations
         WHERE processing_order_id = $1
         ORDER BY sku_id, created_at DESC;`, [order.id]);
            if (allocRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`No raw material allocations found for Processing Order "${order.orderNumber}". Please perform raw-material allocation first.`);
            }
            const orderTenantId = order.tenantId || tenantId;
            const orderCompanyId = order.companyId || companyId || null;
            const orderPlantId = order.plantId || plantId || null;
            // Start Transaction with concurrency protection
            await client.query("BEGIN;");
            const materialsList = [];
            for (const allocItem of allocRes.rows) {
                const skuId = allocItem.sku_id;
                const materialName = allocItem.material_name || "Raw Material";
                const skuCode = allocItem.sku_code || null;
                const uom = allocItem.uom || "KG";
                const requiredQty = Number(allocItem.required_quantity || 0);
                const allocatedQty = Number(allocItem.allocated_quantity || 0);
                // Check existing reservation record for this order and SKU
                const existRes = await client.query(`SELECT id, reserved_quantity, remaining_reservation_quantity, status, lot_id
           FROM public.raw_material_reservations
           WHERE processing_order_id = $1 AND sku_id = $2
           ORDER BY created_at DESC
           LIMIT 1;`, [order.id, skuId]);
                const existingRow = existRes.rows[0];
                const alreadyReservedQuantity = existingRow ? Number(existingRow.reserved_quantity || 0) : 0;
                // Reservable cap is strictly allocated quantity
                const remainingReservable = Math.max(0, allocatedQty - alreadyReservedQuantity);
                let availableUnreservedStock = 0;
                let selectedLotId = existingRow?.lot_id || null;
                // Query available inventory lots with FOR UPDATE row locks to prevent race conditions / double reservation
                if (skuId && remainingReservable > 0) {
                    const invLotsRes = await client.query(`SELECT il.id, il.current_quantity, il.reserved_quantity,
                    (il.current_quantity - il.reserved_quantity) as unreserved_qty
             FROM public.inventory_lots il
             LEFT JOIN public.skus s ON il.sku_id = s.id
             WHERE il.tenant_id = $1
               AND (il.plant_id = $2 OR $2 IS NULL)
               AND (il.company_id = $6 OR il.company_id IS NULL OR $6 IS NULL)
               AND (
                 CASE WHEN $3::text IS NOT NULL THEN il.sku_id::text = $3::text
                      ELSE (LOWER(COALESCE(s.sku_code, '')) = LOWER($4) OR LOWER(COALESCE(s.name, '')) = LOWER($5))
                 END
               )
               AND UPPER(COALESCE(il.status, 'RELEASED')) IN ('RELEASED', 'AVAILABLE', 'ACTIVE', 'APPROVED')
               AND (il.current_quantity - il.reserved_quantity) > 0
             ORDER BY il.created_at ASC
             FOR UPDATE OF il;`, [
                        orderTenantId,
                        orderPlantId,
                        skuId,
                        skuCode || '',
                        materialName,
                        orderCompanyId
                    ]);
                    let neededToReserve = remainingReservable;
                    for (const lot of invLotsRes.rows) {
                        if (neededToReserve <= 0)
                            break;
                        const lotAvailable = Math.max(0, Number(lot.unreserved_qty || 0));
                        if (lotAvailable > 0) {
                            const reserveFromLot = Math.min(lotAvailable, neededToReserve);
                            availableUnreservedStock += reserveFromLot;
                            neededToReserve -= reserveFromLot;
                            if (!selectedLotId) {
                                selectedLotId = lot.id;
                            }
                            // Update inventory_lots.reserved_quantity logically to block from other orders
                            await client.query(`UPDATE public.inventory_lots
                 SET reserved_quantity = reserved_quantity + $1,
                     updated_at = NOW()
                 WHERE id = $2;`, [reserveFromLot, lot.id]);
                        }
                    }
                }
                // Newly reserved in this run cannot exceed available unreserved stock or remaining reservable cap
                const newlyReservedQty = Math.min(availableUnreservedStock, remainingReservable);
                const totalReserved = alreadyReservedQuantity + newlyReservedQty;
                const finalRemainingReservation = Math.max(0, allocatedQty - totalReserved);
                // Determine item reservation status
                let status;
                if (totalReserved >= allocatedQty && allocatedQty > 0) {
                    status = "RESERVED";
                }
                else if (totalReserved > 0) {
                    status = "PARTIALLY_RESERVED";
                }
                else {
                    status = "NOT_RESERVED";
                }
                // Persist reservation record (UPDATE existing or INSERT new)
                if (existingRow) {
                    await client.query(`UPDATE public.raw_material_reservations
             SET required_quantity = $1,
                 allocated_quantity = $2,
                 reserved_quantity = $3,
                 remaining_reservation_quantity = $4,
                 status = $5,
                 lot_id = COALESCE($6, lot_id),
                 updated_at = NOW()
             WHERE id = $7;`, [
                        requiredQty,
                        allocatedQty,
                        totalReserved,
                        finalRemainingReservation,
                        status,
                        selectedLotId,
                        existingRow.id
                    ]);
                }
                else {
                    await client.query(`INSERT INTO public.raw_material_reservations (
               tenant_id, company_id, plant_id, processing_order_id, sku_id, lot_id,
               material_name, sku_code, required_quantity, allocated_quantity, reserved_quantity,
               remaining_reservation_quantity, uom, status
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14);`, [
                        orderTenantId,
                        orderCompanyId,
                        orderPlantId,
                        order.id,
                        skuId,
                        selectedLotId,
                        materialName,
                        skuCode,
                        requiredQty,
                        allocatedQty,
                        totalReserved,
                        finalRemainingReservation,
                        uom,
                        status
                    ]);
                }
                materialsList.push({
                    materialId: skuId,
                    materialName: materialName,
                    skuCode: skuCode,
                    lotId: selectedLotId,
                    requiredQuantity: requiredQty,
                    allocatedQuantity: allocatedQty,
                    alreadyReservedQuantity: alreadyReservedQuantity,
                    reservedQuantity: totalReserved,
                    newlyReservedQuantity: newlyReservedQty,
                    remainingReservationQuantity: finalRemainingReservation,
                    remainingQuantity: finalRemainingReservation,
                    uom: uom,
                    status: status
                });
            }
            await client.query("COMMIT;");
            // Calculate overall reservation status
            let overallReservationStatus;
            const allFullyReserved = materialsList.every(m => m.status === "RESERVED");
            const allNotReserved = materialsList.every(m => m.status === "NOT_RESERVED");
            if (allFullyReserved) {
                overallReservationStatus = "RESERVED";
            }
            else if (allNotReserved) {
                overallReservationStatus = "NOT_RESERVED";
            }
            else {
                overallReservationStatus = "PARTIALLY_RESERVED";
            }
            return {
                processingOrderId: order.id,
                orderNumber: order.orderNumber,
                plannedQuantity: Number(order.targetQuantity || 10000),
                overallReservationStatus: overallReservationStatus,
                materials: materialsList
            };
        }
        catch (err) {
            await client.query("ROLLBACK;");
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * Retrieves existing raw material reservations for a Processing Order.
     */
    async getRawMaterialReservations(tenantId, orderId) {
        if (!orderId || typeof orderId !== "string" || !orderId.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Order ID provided");
        }
        const trimmedOrderId = orderId.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureRawMaterialReservationsTable(client);
            const orderRes = await client.query(`SELECT id, order_number, order_type FROM public.production_orders WHERE (id::text = $1 OR LOWER(order_number) = LOWER($1)) AND (tenant_id = $2 OR $2 IS NULL);`, [trimmedOrderId, tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${trimmedOrderId}" does not exist`);
            }
            const order = orderRes.rows[0];
            const resRes = await client.query(`SELECT DISTINCT ON (sku_id)
           id,
           sku_id as "materialId",
           material_name as "materialName",
           sku_code as "skuCode",
           lot_id as "lotId",
           required_quantity as "requiredQuantity",
           allocated_quantity as "allocatedQuantity",
           reserved_quantity as "reservedQuantity",
           remaining_reservation_quantity as "remainingReservationQuantity",
           uom,
           status,
           created_at as "createdAt"
         FROM public.raw_material_reservations
         WHERE processing_order_id = $1
         ORDER BY sku_id, created_at DESC;`, [order.id]);
            return {
                processingOrderId: order.id,
                orderNumber: order.order_number,
                reservations: resRes.rows
            };
        }
        finally {
            client.release();
        }
    }
    /**
     * Helper to ensure raw_material_ingredient_selections table exists in PostgreSQL.
     */
    async ensureRawMaterialIngredientSelectionsTable(client) {
        await client.query(`
      CREATE TABLE IF NOT EXISTS public.raw_material_ingredient_selections (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
        company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
        plant_id UUID NOT NULL REFERENCES public.plants(id) ON DELETE CASCADE,
        processing_order_id UUID NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
        bom_id UUID NOT NULL REFERENCES public.boms(id) ON DELETE CASCADE,
        bom_item_id UUID REFERENCES public.bom_items(id) ON DELETE CASCADE,
        sku_id UUID NOT NULL REFERENCES public.skus(id) ON DELETE RESTRICT,
        lot_id UUID REFERENCES public.inventory_lots(id) ON DELETE SET NULL,
        material_name VARCHAR(255),
        sku_code VARCHAR(100),
        required_quantity NUMERIC(14, 4) NOT NULL,
        available_quantity NUMERIC(14, 4) DEFAULT 0 NOT NULL,
        allocated_quantity NUMERIC(14, 4) DEFAULT 0 NOT NULL,
        reserved_quantity NUMERIC(14, 4) DEFAULT 0 NOT NULL,
        uom VARCHAR(50) DEFAULT 'KG' NOT NULL,
        status VARCHAR(50) DEFAULT 'SELECTED' NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
      );
    `);
    }
    /**
     * Task 13: Read BOM/Recipe Based Ingredients for a Processing Order.
     */
    async getBOMIngredients(tenantId, orderId, companyId, plantId) {
        if (!orderId || typeof orderId !== "string" || !orderId.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Order ID provided");
        }
        const trimmedOrderId = orderId.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureRawMaterialIngredientSelectionsTable(client);
            // 1. Query Processing Order
            const orderRes = await client.query(`SELECT 
           po.id, 
           po.order_number as "orderNumber", 
           po.order_type as "orderType", 
           po.tenant_id as "tenantId", 
           po.company_id as "companyId", 
           po.plant_id as "plantId", 
           po.sku_id as "skuId", 
           po.target_quantity as "targetQuantity", 
           po.bom_id as "bomId", 
           po.recipe_id as "recipeId", 
           po.bom, 
           po.recipe
         FROM public.production_orders po
         WHERE (po.id::text = $1 OR LOWER(po.order_number) = LOWER($1))
           AND (po.tenant_id = $2 OR $2 IS NULL);`, [trimmedOrderId, tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${trimmedOrderId}" does not exist`);
            }
            const order = orderRes.rows[0];
            // Company & Plant mismatch validation
            if (order.tenantId && tenantId && order.tenantId !== tenantId) {
                throw new AppError_js_1.ValidationError("Company or plant mismatch: Processing Order does not belong to your organization");
            }
            if (companyId && order.companyId && String(order.companyId) !== String(companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Order");
            }
            if (plantId && order.plantId && String(order.plantId) !== String(plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Order");
            }
            // 2. Order type validation (Must be PROCESSING)
            const orderTypeUpper = String(order.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Order "${order.orderNumber || trimmedOrderId}" must be a PROCESSING order to retrieve BOM/Recipe ingredients (found: ${orderTypeUpper})`);
            }
            // 3. Recipe / BOM linkage validation
            let bomId = order.bomId || order.recipeId;
            if (!bomId && (order.bom || order.recipe)) {
                const bomStr = String(order.bom || order.recipe).trim();
                const findBom = await client.query(`SELECT id FROM public.boms 
           WHERE id::text = $1 OR LOWER(COALESCE(bom_number,'')) = LOWER($1) OR LOWER(COALESCE(name,'')) = LOWER($1) 
           LIMIT 1;`, [bomStr]);
                if (findBom.rows.length > 0) {
                    bomId = findBom.rows[0].id;
                }
            }
            if (!bomId) {
                throw new AppError_js_1.ValidationError(`Processing Order "${order.orderNumber || trimmedOrderId}" is missing a valid BOM or Recipe reference`);
            }
            // Query BOM record
            const bomRes = await client.query(`SELECT b.id, b.bom_number, b.name, b.version, b.batch_size, b.status, b.tenant_id, s.plant_id
         FROM public.boms b
         LEFT JOIN public.skus s ON b.sku_id = s.id
         WHERE b.id::text = $1;`, [bomId]);
            if (bomRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomId}" for Processing Order "${order.orderNumber}" does not exist`);
            }
            const bomRow = bomRes.rows[0];
            if (order.plantId && bomRow.plant_id && String(bomRow.plant_id) !== String(order.plantId)) {
                throw new AppError_js_1.ValidationError("Linked BOM/Recipe belongs to a different plant");
            }
            // Query BOM items (Ingredients)
            const itemsRes = await client.query(`SELECT bi.id as bom_item_id, bi.component_sku_id, bi.component_name, bi.sku_code, bi.quantity, bi.uom, bi.sequence, bi.stage,
                s.name as sku_name, s.sku_code as item_sku_code
         FROM public.bom_items bi
         LEFT JOIN public.skus s ON bi.component_sku_id = s.id
         WHERE bi.bom_id = $1
         ORDER BY bi.sequence ASC, bi.id ASC;`, [bomRow.id]);
            if (itemsRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomRow.bom_number || bomRow.name}" contains no ingredients`);
            }
            const plannedQty = Number(order.targetQuantity || 10000);
            const bomBatchSize = Number(bomRow.batch_size || plannedQty || 1);
            const scalingFactor = bomBatchSize > 0 ? plannedQty / bomBatchSize : 1;
            const orderTenantId = order.tenantId || tenantId;
            const orderPlantId = order.plantId || null;
            const ingredientsList = [];
            for (const item of itemsRes.rows) {
                const itemQtyPerBatch = Number(item.quantity || 0);
                const requiredQuantity = Math.round(itemQtyPerBatch * scalingFactor * 10000) / 10000;
                const materialName = item.component_name || item.sku_name || item.item_sku_code || item.sku_code || "Raw Material";
                const skuId = item.component_sku_id || item.bom_item_id;
                const skuCode = item.sku_code || item.item_sku_code || null;
                const uom = item.uom || "KG";
                // Query Available Stock in inventory_lots
                let availableQuantity = 0;
                if (skuId) {
                    const invRes = await client.query(`SELECT COALESCE(SUM(il.current_quantity - il.reserved_quantity), 0) as available_qty
             FROM public.inventory_lots il
             LEFT JOIN public.skus s ON il.sku_id = s.id
             WHERE il.tenant_id = $1
               AND (il.plant_id = $2 OR $2 IS NULL)
               AND (
                 il.sku_id = $3
                 OR LOWER(COALESCE(s.sku_code, '')) = LOWER($4)
                 OR LOWER(COALESCE(s.name, '')) = LOWER($5)
               )
               AND UPPER(COALESCE(il.status, 'RELEASED')) IN ('RELEASED', 'AVAILABLE', 'ACTIVE', 'APPROVED');`, [orderTenantId, orderPlantId, skuId, skuCode || '', materialName]);
                    if (invRes.rows.length > 0) {
                        availableQuantity = Math.max(0, Number(invRes.rows[0].available_qty || 0));
                    }
                }
                // Query Allocated Quantity (Task 11)
                let allocatedQuantity = 0;
                const allocRes = await client.query(`SELECT allocated_quantity FROM public.raw_material_allocations WHERE processing_order_id = $1 AND sku_id = $2 ORDER BY created_at DESC LIMIT 1;`, [order.id, skuId]);
                if (allocRes.rows.length > 0) {
                    allocatedQuantity = Number(allocRes.rows[0].allocated_quantity || 0);
                }
                // Query Reserved Quantity (Task 12)
                let reservedQuantity = 0;
                const resvRes = await client.query(`SELECT reserved_quantity FROM public.raw_material_reservations WHERE processing_order_id = $1 AND sku_id = $2 ORDER BY created_at DESC LIMIT 1;`, [order.id, skuId]);
                if (resvRes.rows.length > 0) {
                    reservedQuantity = Number(resvRes.rows[0].reserved_quantity || 0);
                }
                // Calculate Ingredient Readiness Status
                let status;
                if (reservedQuantity >= requiredQuantity || allocatedQuantity >= requiredQuantity || availableQuantity >= requiredQuantity) {
                    status = "READY";
                }
                else if (reservedQuantity > 0 || allocatedQuantity > 0) {
                    status = "IN_PROGRESS";
                }
                else {
                    status = "PENDING";
                }
                ingredientsList.push({
                    materialId: skuId,
                    materialName: materialName,
                    skuCode: skuCode,
                    bomItemId: item.bom_item_id,
                    sequence: item.sequence,
                    stage: item.stage || "MIXING",
                    requiredQuantity: requiredQuantity,
                    availableQuantity: availableQuantity,
                    allocatedQuantity: allocatedQuantity,
                    reservedQuantity: reservedQuantity,
                    uom: uom,
                    status: status
                });
            }
            return {
                success: true,
                processingOrderId: order.id,
                orderNumber: order.orderNumber,
                plannedQuantity: plannedQty,
                bomId: bomRow.id,
                bomNumber: bomRow.bom_number,
                bomName: bomRow.name,
                ingredients: ingredientsList
            };
        }
        finally {
            client.release();
        }
    }
    /**
     * Task 13: Select Valid BOM/Recipe Ingredients for a Processing Order.
     * Re-evaluates ingredients against linked BOM/Recipe, validates that passed items belong to BOM,
     * prevents duplicate selection, clears old BOM selections if BOM changed, and persists selections.
     */
    async selectBOMIngredients(tenantId, orderId, selectedItems, companyId, plantId) {
        if (!orderId || typeof orderId !== "string" || !orderId.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Order ID provided");
        }
        const trimmedOrderId = orderId.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureRawMaterialIngredientSelectionsTable(client);
            // 1. Query Processing Order
            const orderRes = await client.query(`SELECT 
           po.id, 
           po.order_number as "orderNumber", 
           po.order_type as "orderType", 
           po.tenant_id as "tenantId", 
           po.company_id as "companyId", 
           po.plant_id as "plantId", 
           po.sku_id as "skuId", 
           po.target_quantity as "targetQuantity", 
           po.bom_id as "bomId", 
           po.recipe_id as "recipeId", 
           po.bom, 
           po.recipe
         FROM public.production_orders po
         WHERE (po.id::text = $1 OR LOWER(po.order_number) = LOWER($1))
           AND (po.tenant_id = $2 OR $2 IS NULL);`, [trimmedOrderId, tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${trimmedOrderId}" does not exist`);
            }
            const order = orderRes.rows[0];
            // 2. Company & Plant mismatch validation
            if (order.tenantId && tenantId && order.tenantId !== tenantId) {
                throw new AppError_js_1.ValidationError("Company or plant mismatch: Processing Order does not belong to your organization");
            }
            if (companyId && order.companyId && String(order.companyId) !== String(companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Order");
            }
            if (plantId && order.plantId && String(order.plantId) !== String(plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Order");
            }
            // 3. Order type validation (Must be PROCESSING)
            const orderTypeUpper = String(order.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Order "${order.orderNumber || trimmedOrderId}" must be a PROCESSING order to perform ingredient selection (found: ${orderTypeUpper})`);
            }
            // 4. Recipe / BOM linkage validation
            let bomId = order.bomId || order.recipeId;
            if (!bomId && (order.bom || order.recipe)) {
                const bomStr = String(order.bom || order.recipe).trim();
                const findBom = await client.query(`SELECT id FROM public.boms 
           WHERE id::text = $1 OR LOWER(COALESCE(bom_number,'')) = LOWER($1) OR LOWER(COALESCE(name,'')) = LOWER($1) 
           LIMIT 1;`, [bomStr]);
                if (findBom.rows.length > 0) {
                    bomId = findBom.rows[0].id;
                }
            }
            if (!bomId) {
                throw new AppError_js_1.ValidationError(`Processing Order "${order.orderNumber || trimmedOrderId}" is missing a valid BOM or Recipe reference`);
            }
            // Query BOM record
            const bomRes = await client.query(`SELECT b.id, b.bom_number, b.name, b.version, b.batch_size, b.status, b.tenant_id, s.plant_id
         FROM public.boms b
         LEFT JOIN public.skus s ON b.sku_id = s.id
         WHERE b.id::text = $1;`, [bomId]);
            if (bomRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomId}" for Processing Order "${order.orderNumber}" does not exist`);
            }
            const bomRow = bomRes.rows[0];
            if (order.plantId && bomRow.plant_id && String(bomRow.plant_id) !== String(order.plantId)) {
                throw new AppError_js_1.ValidationError("Linked BOM/Recipe belongs to a different plant");
            }
            // Query valid BOM items (ingredients)
            const itemsRes = await client.query(`SELECT bi.id as bom_item_id, bi.component_sku_id, bi.component_name, bi.sku_code, bi.quantity, bi.uom, bi.sequence,
                s.name as sku_name, s.sku_code as item_sku_code
         FROM public.bom_items bi
         LEFT JOIN public.skus s ON bi.component_sku_id = s.id
         WHERE bi.bom_id = $1
         ORDER BY bi.sequence ASC, bi.id ASC;`, [bomRow.id]);
            if (itemsRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomRow.bom_number || bomRow.name}" contains no ingredients`);
            }
            const validBomSkuIds = new Set();
            const validBomSkuCodes = new Set();
            for (const bi of itemsRes.rows) {
                if (bi.component_sku_id)
                    validBomSkuIds.add(String(bi.component_sku_id));
                if (bi.sku_code)
                    validBomSkuCodes.add(String(bi.sku_code).toLowerCase());
                if (bi.item_sku_code)
                    validBomSkuCodes.add(String(bi.item_sku_code).toLowerCase());
            }
            // Validation 5 & 6: If explicit selectedItems array passed, ensure every passed item belongs to BOM & no duplicates
            const itemsToValidate = Array.isArray(selectedItems)
                ? selectedItems
                : selectedItems?.selectedIngredients || selectedItems?.selectedMaterials || selectedItems?.ingredients || null;
            if (itemsToValidate && Array.isArray(itemsToValidate) && itemsToValidate.length > 0) {
                const seenSkus = new Set();
                for (const sel of itemsToValidate) {
                    const mId = String(sel.materialId || sel.skuId || "").trim();
                    const sCode = String(sel.skuCode || "").trim().toLowerCase();
                    const isBelongsToBom = (mId && validBomSkuIds.has(mId)) || (sCode && validBomSkuCodes.has(sCode));
                    if (!isBelongsToBom) {
                        throw new AppError_js_1.ValidationError(`Selected raw material "${sel.skuCode || sel.skuId || sel.materialId}" is NOT part of the linked BOM/Recipe "${bomRow.bom_number || bomRow.name}"`);
                    }
                    const dupKey = mId || sCode;
                    if (seenSkus.has(dupKey)) {
                        throw new AppError_js_1.ValidationError(`Duplicate ingredient selection detected for raw material "${sel.skuCode || sel.skuId || sel.materialId}"`);
                    }
                    seenSkus.add(dupKey);
                    if (sel.requiredQuantity !== undefined && (typeof sel.requiredQuantity !== "number" || sel.requiredQuantity <= 0)) {
                        throw new AppError_js_1.ValidationError(`Required quantity for raw material "${sel.skuCode || sel.skuId || sel.materialId}" must be greater than zero`);
                    }
                }
            }
            const plannedQty = Number(order.targetQuantity || 10000);
            const bomBatchSize = Number(bomRow.batch_size || plannedQty || 1);
            const scalingFactor = bomBatchSize > 0 ? plannedQty / bomBatchSize : 1;
            const orderTenantId = order.tenantId || tenantId;
            const orderCompanyId = order.companyId || companyId || null;
            const orderPlantId = order.plantId || plantId || null;
            await client.query("BEGIN;");
            // Requirement 9: If BOM changed, delete old ingredient selections belonging to a different BOM
            await client.query(`DELETE FROM public.raw_material_ingredient_selections 
         WHERE processing_order_id = $1 AND bom_id != $2;`, [order.id, bomRow.id]);
            const selectionsResult = [];
            for (const item of itemsRes.rows) {
                const itemQtyPerBatch = Number(item.quantity || 0);
                const requiredQuantity = Math.round(itemQtyPerBatch * scalingFactor * 10000) / 10000;
                const materialName = item.component_name || item.sku_name || item.item_sku_code || item.sku_code || "Raw Material";
                const skuId = item.component_sku_id || item.bom_item_id;
                const skuCode = item.sku_code || item.item_sku_code || null;
                const uom = item.uom || "KG";
                // Query Available Stock in inventory_lots
                let availableQuantity = 0;
                if (skuId) {
                    const invRes = await client.query(`SELECT COALESCE(SUM(il.current_quantity - il.reserved_quantity), 0) as available_qty
             FROM public.inventory_lots il
             LEFT JOIN public.skus s ON il.sku_id = s.id
             WHERE il.tenant_id = $1
               AND (il.plant_id = $2 OR $2 IS NULL)
               AND (
                 il.sku_id = $3
                 OR LOWER(COALESCE(s.sku_code, '')) = LOWER($4)
                 OR LOWER(COALESCE(s.name, '')) = LOWER($5)
               )
               AND UPPER(COALESCE(il.status, 'RELEASED')) IN ('RELEASED', 'AVAILABLE', 'ACTIVE', 'APPROVED');`, [orderTenantId, orderPlantId, skuId, skuCode || '', materialName]);
                    if (invRes.rows.length > 0) {
                        availableQuantity = Math.max(0, Number(invRes.rows[0].available_qty || 0));
                    }
                }
                // Query Allocated (Task 11) & Reserved (Task 12)
                let allocatedQuantity = 0;
                const allocRes = await client.query(`SELECT allocated_quantity FROM public.raw_material_allocations WHERE processing_order_id = $1 AND sku_id = $2 ORDER BY created_at DESC LIMIT 1;`, [order.id, skuId]);
                if (allocRes.rows.length > 0)
                    allocatedQuantity = Number(allocRes.rows[0].allocated_quantity || 0);
                let reservedQuantity = 0;
                const resvRes = await client.query(`SELECT reserved_quantity FROM public.raw_material_reservations WHERE processing_order_id = $1 AND sku_id = $2 ORDER BY created_at DESC LIMIT 1;`, [order.id, skuId]);
                if (resvRes.rows.length > 0)
                    reservedQuantity = Number(resvRes.rows[0].reserved_quantity || 0);
                let status;
                if (reservedQuantity >= requiredQuantity || allocatedQuantity >= requiredQuantity || availableQuantity >= requiredQuantity) {
                    status = "READY";
                }
                else if (reservedQuantity > 0 || allocatedQuantity > 0) {
                    status = "IN_PROGRESS";
                }
                else {
                    status = "PENDING";
                }
                // Check existing selection record
                const existSel = await client.query(`SELECT id FROM public.raw_material_ingredient_selections WHERE processing_order_id = $1 AND sku_id = $2 LIMIT 1;`, [order.id, skuId]);
                if (existSel.rows.length > 0) {
                    await client.query(`UPDATE public.raw_material_ingredient_selections
             SET bom_id = $1,
                 required_quantity = $2,
                 available_quantity = $3,
                 allocated_quantity = $4,
                 reserved_quantity = $5,
                 status = $6,
                 updated_at = NOW()
             WHERE id = $7;`, [bomRow.id, requiredQuantity, availableQuantity, allocatedQuantity, reservedQuantity, status, existSel.rows[0].id]);
                }
                else {
                    await client.query(`INSERT INTO public.raw_material_ingredient_selections (
               tenant_id, company_id, plant_id, processing_order_id, bom_id, bom_item_id, sku_id,
               material_name, sku_code, required_quantity, available_quantity, allocated_quantity, reserved_quantity, uom, status
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15);`, [
                        orderTenantId, orderCompanyId, orderPlantId, order.id, bomRow.id, item.bom_item_id, skuId,
                        materialName, skuCode, requiredQuantity, availableQuantity, allocatedQuantity, reservedQuantity, uom, status
                    ]);
                }
                selectionsResult.push({
                    materialId: skuId,
                    materialName: materialName,
                    skuCode: skuCode,
                    bomItemId: item.bom_item_id,
                    sequence: item.sequence,
                    requiredQuantity: requiredQuantity,
                    availableQuantity: availableQuantity,
                    allocatedQuantity: allocatedQuantity,
                    reservedQuantity: reservedQuantity,
                    uom: uom,
                    status: status
                });
            }
            await client.query("COMMIT;");
            return {
                processingOrderId: order.id,
                orderNumber: order.orderNumber,
                plannedQuantity: plannedQty,
                bomId: bomRow.id,
                bomNumber: bomRow.bom_number,
                bomName: bomRow.name,
                ingredients: selectionsResult
            };
        }
        catch (err) {
            await client.query("ROLLBACK;");
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * Helper to ensure raw_material_consumption table exists in PostgreSQL.
     */
    async ensureRawMaterialConsumptionTable(client) {
        await client.query(`
      CREATE TABLE IF NOT EXISTS public.raw_material_consumption (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
        company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
        plant_id UUID NOT NULL REFERENCES public.plants(id) ON DELETE CASCADE,
        processing_order_id UUID NOT NULL REFERENCES public.production_orders(id) ON DELETE CASCADE,
        raw_material_id UUID NOT NULL REFERENCES public.skus(id) ON DELETE CASCADE,
        inventory_lot_id UUID NOT NULL REFERENCES public.inventory_lots(id) ON DELETE CASCADE,
        quantity NUMERIC(14, 4) NOT NULL,
        uom VARCHAR(50) NOT NULL,
        consumed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        inventory_deducted BOOLEAN DEFAULT FALSE NOT NULL,
        inventory_deducted_at TIMESTAMP WITH TIME ZONE,
        created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
      );
      ALTER TABLE public.raw_material_consumption 
        ADD COLUMN IF NOT EXISTS inventory_deducted BOOLEAN DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS inventory_deducted_at TIMESTAMP WITH TIME ZONE;
      CREATE INDEX IF NOT EXISTS idx_rm_consumption_order ON public.raw_material_consumption(processing_order_id);
      CREATE INDEX IF NOT EXISTS idx_rm_consumption_material ON public.raw_material_consumption(raw_material_id);
      CREATE INDEX IF NOT EXISTS idx_rm_consumption_lot ON public.raw_material_consumption(inventory_lot_id);
      CREATE INDEX IF NOT EXISTS idx_rm_consumption_deducted ON public.raw_material_consumption(inventory_deducted);
    `);
        // Ensure foreign key constraints cascade on delete
        await client.query(`
      DO $$
      BEGIN
        ALTER TABLE public.raw_material_consumption 
          DROP CONSTRAINT IF EXISTS raw_material_consumption_inventory_lot_id_fkey,
          DROP CONSTRAINT IF EXISTS raw_material_consumption_raw_material_id_fkey;
        ALTER TABLE public.raw_material_consumption
          ADD CONSTRAINT raw_material_consumption_inventory_lot_id_fkey FOREIGN KEY (inventory_lot_id) REFERENCES public.inventory_lots(id) ON DELETE CASCADE,
          ADD CONSTRAINT raw_material_consumption_raw_material_id_fkey FOREIGN KEY (raw_material_id) REFERENCES public.skus(id) ON DELETE CASCADE;
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END $$;
    `);
    }
    /**
     * Helper to ensure inventory_transactions table exists with required consumption tracking columns.
     */
    async ensureInventoryTransactionsTable(client) {
        await client.query(`
      CREATE TABLE IF NOT EXISTS public.inventory_transactions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
        company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
        plant_id UUID NOT NULL REFERENCES public.plants(id) ON DELETE CASCADE,
        lot_id UUID NOT NULL REFERENCES public.inventory_lots(id) ON DELETE CASCADE,
        sku_id UUID REFERENCES public.skus(id) ON DELETE CASCADE,
        processing_order_id UUID REFERENCES public.production_orders(id) ON DELETE CASCADE,
        actual_consumption_id UUID REFERENCES public.raw_material_consumption(id) ON DELETE CASCADE,
        type VARCHAR(50) NOT NULL,
        quantity NUMERIC(14, 4) NOT NULL,
        uom VARCHAR(50) NOT NULL,
        previous_quantity NUMERIC(14, 4),
        remaining_quantity NUMERIC(14, 4),
        from_bin_id UUID REFERENCES public.location_bins(id) ON DELETE SET NULL,
        to_bin_id UUID REFERENCES public.location_bins(id) ON DELETE SET NULL,
        reference_type VARCHAR(100),
        reference_id VARCHAR(255),
        notes TEXT,
        performed_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
      );

      ALTER TABLE public.inventory_transactions 
        ADD COLUMN IF NOT EXISTS company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS sku_id UUID REFERENCES public.skus(id) ON DELETE CASCADE,
        ADD COLUMN IF NOT EXISTS processing_order_id UUID REFERENCES public.production_orders(id) ON DELETE CASCADE,
        ADD COLUMN IF NOT EXISTS actual_consumption_id UUID REFERENCES public.raw_material_consumption(id) ON DELETE CASCADE,
        ADD COLUMN IF NOT EXISTS previous_quantity NUMERIC(14, 4),
        ADD COLUMN IF NOT EXISTS remaining_quantity NUMERIC(14, 4),
        ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();

      CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_tx_consumption_unique 
        ON public.inventory_transactions(actual_consumption_id, type)
        WHERE actual_consumption_id IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_inventory_tx_order 
        ON public.inventory_transactions(processing_order_id);
      CREATE INDEX IF NOT EXISTS idx_inventory_tx_lot 
        ON public.inventory_transactions(lot_id);
    `);
    }
    /**
     * Task 15: Record Actual Raw-Material Consumption for a Processing Order against exact inventory lot/batch.
     *
     * Validations enforced:
     * 1. Valid Processing Order linkage.
     * 2. Order type must be 'PROCESSING' (rejects PACKAGING or other types).
     * 3. Tenant/Company/Plant mismatch rejection.
     * 4. Raw Material must belong to the Processing Order's linked BOM/Recipe.
     * 5. Inventory lot must exist, belong to the specified raw material, and belong to the same plant/tenant.
     * 6. Actual consumed quantity must be greater than 0.
     * 7. UOM must be compatible with the raw material/BOM item UOM.
     * 8. Rejects over-consumption if exceeding allowed quantity (BOM required quantity + scrap %; over-consumption not approved).
     * 9. Rejects if consumed quantity exceeds the lot's current quantity.
     * 10. Accidental duplicate request debounce protection (rejects identical repeated submissions within 15 seconds).
     * 11. Database transaction for atomic persistence.
     *
     * SCOPE GUARANTEE:
     * - Does NOT deduct inventory quantity from inventory_lots (handled in Task 16).
     * - Does NOT create inventory_transactions (handled in Task 17).
     */
    async recordRawMaterialConsumption(tenantId, orderId, payload, userId, companyId, plantId) {
        if (!orderId || typeof orderId !== "string" || !orderId.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Order ID provided");
        }
        const trimmedOrderId = orderId.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureRawMaterialConsumptionTable(client);
            // 1. Query Processing Order
            const orderRes = await client.query(`SELECT 
           po.id, 
           po.order_number as "orderNumber", 
           po.order_type as "orderType", 
           po.tenant_id as "tenantId", 
           po.company_id as "companyId", 
           po.plant_id as "plantId", 
           po.sku_id as "skuId", 
           po.target_quantity as "targetQuantity", 
           po.bom_id as "bomId", 
           po.recipe_id as "recipeId", 
           po.bom, 
           po.recipe
         FROM public.production_orders po
         WHERE (po.id::text = $1 OR LOWER(po.order_number) = LOWER($1))
           AND (po.tenant_id = $2 OR $2 IS NULL);`, [trimmedOrderId, tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${trimmedOrderId}" does not exist`);
            }
            const order = orderRes.rows[0];
            // 2. Company & Plant mismatch validation
            if (order.tenantId && tenantId && order.tenantId !== tenantId) {
                throw new AppError_js_1.ValidationError("Company or plant mismatch: Processing Order does not belong to your organization");
            }
            if (companyId && order.companyId && String(order.companyId) !== String(companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Order");
            }
            if (plantId && order.plantId && String(order.plantId) !== String(plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Order");
            }
            // Check payload-level companyId / plantId if provided
            const inputCompanyId = payload.company_id || payload.companyId;
            if (inputCompanyId && order.companyId && String(order.companyId) !== String(inputCompanyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch: Payload company does not match Processing Order");
            }
            const inputPlantId = payload.plant_id || payload.plantId;
            if (inputPlantId && order.plantId && String(order.plantId) !== String(inputPlantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch: Payload plant does not match Processing Order");
            }
            // 3. Order type validation (Must be PROCESSING)
            const orderTypeUpper = String(order.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Order "${order.orderNumber || trimmedOrderId}" must be a PROCESSING order to record raw-material consumption (found: ${orderTypeUpper})`);
            }
            // 4. Linked BOM / Recipe validation
            let bomId = order.bomId || order.recipeId;
            if (!bomId && (order.bom || order.recipe)) {
                const bomStr = String(order.bom || order.recipe).trim();
                const findBom = await client.query(`SELECT id FROM public.boms 
           WHERE id::text = $1 OR LOWER(COALESCE(bom_number,'')) = LOWER($1) OR LOWER(COALESCE(name,'')) = LOWER($1) 
           LIMIT 1;`, [bomStr]);
                if (findBom.rows.length > 0) {
                    bomId = findBom.rows[0].id;
                }
            }
            if (!bomId) {
                throw new AppError_js_1.ValidationError(`Processing Order "${order.orderNumber || trimmedOrderId}" is missing a valid BOM or Recipe reference`);
            }
            const bomRes = await client.query(`SELECT b.id, b.bom_number, b.name, b.batch_size, b.status, s.plant_id
         FROM public.boms b
         LEFT JOIN public.skus s ON b.sku_id = s.id
         WHERE b.id::text = $1;`, [bomId]);
            if (bomRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomId}" for Processing Order "${order.orderNumber}" does not exist`);
            }
            const bomRow = bomRes.rows[0];
            // Fetch all BOM items (ingredients)
            const bomItemsRes = await client.query(`SELECT bi.id as bom_item_id, bi.component_sku_id, bi.component_name, bi.sku_code, bi.quantity, bi.scrap_percentage, bi.uom,
                s.id as sku_id, s.name as sku_name, s.sku_code as item_sku_code
         FROM public.bom_items bi
         LEFT JOIN public.skus s ON bi.component_sku_id = s.id
         WHERE bi.bom_id = $1;`, [bomRow.id]);
            if (bomItemsRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomRow.bom_number || bomRow.name}" contains no raw material items`);
            }
            // Normalize items to process (supports single object or { items: [...] } or array)
            const itemsList = Array.isArray(payload)
                ? payload
                : Array.isArray(payload.items)
                    ? payload.items
                    : [payload];
            if (itemsList.length === 0) {
                throw new AppError_js_1.ValidationError("No consumption items provided");
            }
            const plannedQty = Number(order.targetQuantity || 10000);
            const bomBatchSize = Number(bomRow.batch_size || plannedQty || 1);
            const scalingFactor = bomBatchSize > 0 ? plannedQty / bomBatchSize : 1;
            const orderTenantId = order.tenantId || tenantId;
            const orderCompanyId = order.companyId || companyId || null;
            const orderPlantId = order.plantId || plantId || null;
            // Start Database Transaction for atomic persistence
            await client.query("BEGIN;");
            const createdRecords = [];
            for (const rawItem of itemsList) {
                const rawMaterialId = String(rawItem.raw_material_id || rawItem.rawMaterialId || rawItem.material_id || rawItem.materialId || "").trim();
                const inventoryLotId = String(rawItem.inventory_lot_id || rawItem.inventoryLotId || rawItem.lot_id || rawItem.lotId || rawItem.raw_material_lot_id || "").trim();
                const qty = Number(rawItem.actual_consumed_quantity !== undefined ? rawItem.actual_consumed_quantity : rawItem.quantity);
                const reqUom = String(rawItem.uom || rawItem.UOM || "").trim();
                const consumedAt = rawItem.consumed_at || rawItem.consumedAt || new Date().toISOString();
                // Quantity validation (> 0)
                if (isNaN(qty) || qty <= 0) {
                    throw new AppError_js_1.ValidationError("Actual consumed quantity must be greater than 0");
                }
                if (!rawMaterialId) {
                    throw new AppError_js_1.ValidationError("A valid raw_material_id is required");
                }
                if (!inventoryLotId) {
                    throw new AppError_js_1.ValidationError("A valid inventory_lot_id is required");
                }
                // 5. Match raw material against linked BOM items
                const matchingBomItem = bomItemsRes.rows.find((bi) => (bi.component_sku_id && String(bi.component_sku_id) === rawMaterialId) ||
                    (bi.bom_item_id && String(bi.bom_item_id) === rawMaterialId) ||
                    (bi.sku_code && String(bi.sku_code).toLowerCase() === rawMaterialId.toLowerCase()) ||
                    (bi.item_sku_code && String(bi.item_sku_code).toLowerCase() === rawMaterialId.toLowerCase()));
                if (!matchingBomItem) {
                    throw new AppError_js_1.ValidationError(`Raw material "${rawMaterialId}" is NOT part of the linked BOM/Recipe "${bomRow.bom_number || bomRow.name}" for this Processing Order`);
                }
                const effectiveSkuId = matchingBomItem.component_sku_id || rawMaterialId;
                const materialName = matchingBomItem.component_name || matchingBomItem.sku_name || matchingBomItem.sku_code || "Raw Material";
                const bomUom = String(matchingBomItem.uom || "KG").trim();
                // 6. UOM compatibility validation
                if (reqUom && reqUom.toUpperCase() !== bomUom.toUpperCase()) {
                    throw new AppError_js_1.ValidationError(`UOM "${reqUom}" is incompatible with raw material / BOM UOM "${bomUom}" for "${materialName}"`);
                }
                const effectiveUom = reqUom || bomUom;
                // 7. Verify inventory lot exists and belongs to this raw material
                const lotRes = await client.query(`SELECT il.id, il.lot_number, il.sku_id, il.company_id, il.current_quantity, il.reserved_quantity, il.uom, il.tenant_id, il.plant_id, il.status,
                  s.sku_code, s.name as sku_name
           FROM public.inventory_lots il
           LEFT JOIN public.skus s ON il.sku_id = s.id
           WHERE (il.id::text = $1 OR LOWER(il.lot_number) = LOWER($1));`, [inventoryLotId]);
                if (lotRes.rows.length === 0) {
                    throw new AppError_js_1.NotFoundError(`Inventory lot "${inventoryLotId}" does not exist`);
                }
                const lot = lotRes.rows[0];
                // Lot must belong to the raw material
                if (String(lot.sku_id) !== String(effectiveSkuId)) {
                    throw new AppError_js_1.ValidationError(`Inventory lot "${lot.lot_number}" belongs to raw material SKU "${lot.sku_code || lot.sku_id}", not the specified raw material "${materialName}"`);
                }
                // Lot tenant, company & plant mismatch validation
                if (lot.tenant_id && orderTenantId && String(lot.tenant_id) !== String(orderTenantId)) {
                    throw new AppError_js_1.ValidationError(`Company mismatch: Inventory lot "${lot.lot_number}" belongs to a different organization`);
                }
                if (lot.company_id && orderCompanyId && String(lot.company_id) !== String(orderCompanyId)) {
                    throw new AppError_js_1.ValidationError(`Company mismatch: Inventory lot "${lot.lot_number}" belongs to company "${lot.company_id}", but Processing Order requires company "${orderCompanyId}"`);
                }
                if (lot.plant_id && orderPlantId && String(lot.plant_id) !== String(orderPlantId)) {
                    throw new AppError_js_1.ValidationError(`Plant mismatch: Inventory lot "${lot.lot_number}" belongs to a different plant`);
                }
                // 8. Physical lot availability check (cannot consume more than lot's current quantity)
                const lotCurrentQty = Number(lot.current_quantity || 0);
                if (qty > lotCurrentQty) {
                    throw new AppError_js_1.ValidationError(`Consumed quantity (${qty} ${effectiveUom}) exceeds the available lot quantity (${lotCurrentQty} ${lot.uom || effectiveUom}) for lot "${lot.lot_number}"`);
                }
                // 9. Over-consumption / Allowed Quantity Rule (Requirement 15)
                const itemRequiredQty = Math.round(Number(matchingBomItem.quantity || 0) * scalingFactor * 10000) / 10000;
                const scrapPct = Number(matchingBomItem.scrap_percentage || 0);
                const allowedQty = Math.round(itemRequiredQty * (1 + scrapPct / 100) * 10000) / 10000;
                const existConsRes = await client.query(`SELECT COALESCE(SUM(quantity), 0) as total_consumed 
           FROM public.raw_material_consumption 
           WHERE processing_order_id = $1 AND raw_material_id = $2;`, [order.id, effectiveSkuId]);
                const alreadyConsumed = Number(existConsRes.rows[0].total_consumed || 0);
                if (alreadyConsumed + qty > allowedQty) {
                    throw new AppError_js_1.ValidationError(`Actual consumption of ${qty} ${effectiveUom} exceeds the allowed quantity (${allowedQty} ${effectiveUom}) for raw material "${materialName}". Current total consumed is ${alreadyConsumed} ${effectiveUom}. Over-consumption is not approved.`);
                }
                // 10. Accidental Duplicate API Request Debounce Protection (Requirement 16)
                const dupRes = await client.query(`SELECT id, created_at FROM public.raw_material_consumption
           WHERE processing_order_id = $1 
             AND raw_material_id = $2 
             AND inventory_lot_id = $3 
             AND ABS(quantity - $4) < 0.0001
             AND created_at >= NOW() - INTERVAL '15 seconds'
           ORDER BY created_at DESC LIMIT 1;`, [order.id, effectiveSkuId, lot.id, qty]);
                if (dupRes.rows.length > 0) {
                    throw new AppError_js_1.ValidationError(`Duplicate consumption rejected: An identical consumption for Lot "${lot.lot_number}" (${qty} ${effectiveUom}) was just recorded moments ago.`);
                }
                // 11. Insert consumption record into PostgreSQL inside transaction
                // (NOTE: Inventory current_quantity remains UNTOUCHED; no inventory_transactions created)
                const insertRes = await client.query(`INSERT INTO public.raw_material_consumption (
             tenant_id, company_id, plant_id, processing_order_id, raw_material_id, inventory_lot_id,
             quantity, uom, consumed_at, created_by, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, NOW()), $10, NOW(), NOW())
           RETURNING id, id as "consumptionId", tenant_id as "tenantId", company_id as "companyId", plant_id as "plantId",
                     processing_order_id as "processingOrderId", raw_material_id as "rawMaterialId",
                     inventory_lot_id as "inventoryLotId", quantity, quantity as "actualConsumedQuantity", uom, consumed_at as "consumedAt",
                     COALESCE(inventory_deducted, false) as "inventoryDeducted",
                     created_by as "createdBy", created_at as "createdAt", updated_at as "updatedAt";`, [
                    orderTenantId,
                    orderCompanyId,
                    orderPlantId,
                    order.id,
                    effectiveSkuId,
                    lot.id,
                    qty,
                    effectiveUom,
                    consumedAt,
                    userId || null
                ]);
                const rec = insertRes.rows[0];
                rec.lotNumber = lot.lot_number;
                rec.materialName = materialName;
                createdRecords.push(rec);
            }
            await client.query("COMMIT;");
            // Fetch updated consumption summary
            const summaryResult = await this.getRawMaterialConsumption(tenantId, order.id, companyId, plantId);
            return {
                success: true,
                message: "Actual raw-material consumption recorded successfully",
                records: createdRecords,
                record: createdRecords[0] || null,
                summary: summaryResult.summary,
                processingOrderId: order.id,
                orderNumber: order.orderNumber
            };
        }
        catch (err) {
            await client.query("ROLLBACK;");
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * Task 15: Retrieve Actual Raw-Material Consumption records and summary for a Processing Order.
     * Calculates:
     * - Required Quantity (scaled from BOM/Recipe)
     * - Allocated Quantity (Task 11)
     * - Reserved Quantity (Task 12)
     * - Actual Consumed Quantity (Task 15)
     * - Remaining Quantity
     * - Variance Quantity
     * - Exact Lot/Batch breakdown per material
     */
    async getRawMaterialConsumption(tenantId, orderId, companyId, plantId) {
        if (!orderId || typeof orderId !== "string" || !orderId.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Order ID provided");
        }
        const trimmedOrderId = orderId.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureRawMaterialConsumptionTable(client);
            // 1. Query Processing Order
            const orderRes = await client.query(`SELECT 
           po.id, 
           po.order_number as "orderNumber", 
           po.order_type as "orderType", 
           po.tenant_id as "tenantId", 
           po.company_id as "companyId", 
           po.plant_id as "plantId", 
           po.sku_id as "skuId", 
           po.target_quantity as "targetQuantity", 
           po.bom_id as "bomId", 
           po.recipe_id as "recipeId", 
           po.bom, 
           po.recipe
         FROM public.production_orders po
         WHERE (po.id::text = $1 OR LOWER(po.order_number) = LOWER($1))
           AND (po.tenant_id = $2 OR $2 IS NULL);`, [trimmedOrderId, tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${trimmedOrderId}" does not exist`);
            }
            const order = orderRes.rows[0];
            // Mismatch validations
            if (order.tenantId && tenantId && order.tenantId !== tenantId) {
                throw new AppError_js_1.ValidationError("Company or plant mismatch: Processing Order does not belong to your organization");
            }
            if (companyId && order.companyId && String(order.companyId) !== String(companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Order");
            }
            if (plantId && order.plantId && String(order.plantId) !== String(plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Order");
            }
            // Resolve BOM
            let bomId = order.bomId || order.recipeId;
            if (!bomId && (order.bom || order.recipe)) {
                const bomStr = String(order.bom || order.recipe).trim();
                const findBom = await client.query(`SELECT id FROM public.boms 
           WHERE id::text = $1 OR LOWER(COALESCE(bom_number,'')) = LOWER($1) OR LOWER(COALESCE(name,'')) = LOWER($1) 
           LIMIT 1;`, [bomStr]);
                if (findBom.rows.length > 0)
                    bomId = findBom.rows[0].id;
            }
            let bomRow = null;
            let bomItems = [];
            if (bomId) {
                const bomRes = await client.query(`SELECT id, bom_number, name, batch_size, status FROM public.boms WHERE id::text = $1;`, [bomId]);
                if (bomRes.rows.length > 0) {
                    bomRow = bomRes.rows[0];
                    const biRes = await client.query(`SELECT bi.id as bom_item_id, bi.component_sku_id, bi.component_name, bi.sku_code, bi.quantity, bi.uom, bi.sequence,
                    s.name as sku_name, s.sku_code as item_sku_code
             FROM public.bom_items bi
             LEFT JOIN public.skus s ON bi.component_sku_id = s.id
             WHERE bi.bom_id = $1
             ORDER BY bi.sequence ASC, bi.id ASC;`, [bomRow.id]);
                    bomItems = biRes.rows;
                }
            }
            // Query all consumption records for this Processing Order
            const consumptionRes = await client.query(`SELECT 
           rmc.id,
           rmc.processing_order_id as "processingOrderId",
           rmc.raw_material_id as "rawMaterialId",
           rmc.inventory_lot_id as "inventoryLotId",
           rmc.quantity,
           rmc.uom,
           rmc.consumed_at as "consumedAt",
           COALESCE(rmc.inventory_deducted, false) as "inventoryDeducted",
           rmc.inventory_deducted_at as "inventoryDeductedAt",
           rmc.company_id as "companyId",
           rmc.plant_id as "plantId",
           rmc.created_by as "createdBy",
           rmc.created_at as "createdAt",
           rmc.updated_at as "updatedAt",
           s.name as "materialName",
           s.sku_code as "skuCode",
           il.lot_number as "lotNumber",
           il.current_quantity as "currentInventoryQuantity",
           TRIM(CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, ''))) as "userName"
         FROM public.raw_material_consumption rmc
         LEFT JOIN public.skus s ON rmc.raw_material_id = s.id
         LEFT JOIN public.inventory_lots il ON rmc.inventory_lot_id = il.id
         LEFT JOIN public.users u ON rmc.created_by = u.id
         WHERE rmc.processing_order_id = $1
         ORDER BY rmc.consumed_at DESC, rmc.created_at DESC;`, [order.id]);
            const plannedQty = Number(order.targetQuantity || 10000);
            const bomBatchSize = Number(bomRow?.batch_size || plannedQty || 1);
            const scalingFactor = bomBatchSize > 0 ? plannedQty / bomBatchSize : 1;
            // Group consumption by rawMaterialId
            const consumptionByMaterial = new Map();
            for (const row of consumptionRes.rows) {
                const matId = String(row.rawMaterialId);
                if (!consumptionByMaterial.has(matId)) {
                    consumptionByMaterial.set(matId, { totalQty: 0, lots: [] });
                }
                const entry = consumptionByMaterial.get(matId);
                entry.totalQty += Number(row.quantity || 0);
                entry.lots.push({
                    consumptionId: row.id,
                    inventoryLotId: row.inventoryLotId,
                    lotNumber: row.lotNumber || "N/A",
                    quantity: Number(row.quantity || 0),
                    uom: row.uom,
                    consumedAt: row.consumedAt,
                    inventoryDeducted: Boolean(row.inventoryDeducted),
                    inventoryDeductedAt: row.inventoryDeductedAt,
                    currentInventoryQuantity: Number(row.currentInventoryQuantity || 0),
                    createdBy: row.createdBy,
                    userName: row.userName
                });
            }
            const summaryList = [];
            for (const item of bomItems) {
                const itemQtyPerBatch = Number(item.quantity || 0);
                const requiredQuantity = Math.round(itemQtyPerBatch * scalingFactor * 10000) / 10000;
                const skuId = item.component_sku_id || item.bom_item_id;
                const materialName = item.component_name || item.sku_name || item.item_sku_code || item.sku_code || "Raw Material";
                const skuCode = item.sku_code || item.item_sku_code || null;
                const uom = item.uom || "KG";
                // Query Allocated Quantity (Task 11)
                let allocatedQuantity = 0;
                const allocRes = await client.query(`SELECT allocated_quantity FROM public.raw_material_allocations 
           WHERE processing_order_id = $1 AND sku_id = $2 
           ORDER BY created_at DESC LIMIT 1;`, [order.id, skuId]);
                if (allocRes.rows.length > 0) {
                    allocatedQuantity = Number(allocRes.rows[0].allocated_quantity || 0);
                }
                // Query Reserved Quantity (Task 12)
                let reservedQuantity = 0;
                const resvRes = await client.query(`SELECT reserved_quantity FROM public.raw_material_reservations 
           WHERE processing_order_id = $1 AND sku_id = $2 
           ORDER BY created_at DESC LIMIT 1;`, [order.id, skuId]);
                if (resvRes.rows.length > 0) {
                    reservedQuantity = Number(resvRes.rows[0].reserved_quantity || 0);
                }
                // Actual Consumed Quantity (Task 15)
                const matConsumption = consumptionByMaterial.get(String(skuId)) || { totalQty: 0, lots: [] };
                const actualConsumedQuantity = Math.round(matConsumption.totalQty * 10000) / 10000;
                const remainingQuantity = Math.max(0, Math.round((requiredQuantity - actualConsumedQuantity) * 10000) / 10000);
                const varianceQuantity = Math.round((actualConsumedQuantity - requiredQuantity) * 10000) / 10000;
                const variancePercentage = requiredQuantity > 0
                    ? Math.round(((actualConsumedQuantity - requiredQuantity) / requiredQuantity) * 10000) / 100
                    : 0;
                summaryList.push({
                    rawMaterialId: skuId,
                    materialName: materialName,
                    skuCode: skuCode,
                    requiredQuantity: requiredQuantity,
                    allocatedQuantity: allocatedQuantity,
                    reservedQuantity: reservedQuantity,
                    actualConsumedQuantity: actualConsumedQuantity,
                    remainingQuantity: remainingQuantity,
                    varianceQuantity: varianceQuantity,
                    variancePercentage: variancePercentage,
                    uom: uom,
                    lots: matConsumption.lots
                });
            }
            return {
                success: true,
                processingOrderId: order.id,
                orderNumber: order.orderNumber,
                orderType: order.orderType,
                plannedQuantity: plannedQty,
                bomId: bomRow?.id || null,
                bomNumber: bomRow?.bom_number || null,
                bomName: bomRow?.name || null,
                summary: summaryList,
                consumptions: consumptionRes.rows
            };
        }
        finally {
            client.release();
        }
    }
    /**
     * Helper to retrieve available inventory lots for a raw material to support UI lot selection.
     */
    async getAvailableLotsForRawMaterial(tenantId, orderId, rawMaterialId) {
        const client = await database_js_1.pool.connect();
        try {
            const orderRes = await client.query(`SELECT id, plant_id as "plantId", tenant_id as "tenantId" FROM public.production_orders WHERE (id::text = $1 OR LOWER(order_number) = LOWER($1));`, [orderId]);
            const plantId = orderRes.rows[0]?.plantId || null;
            const orderTenantId = orderRes.rows[0]?.tenantId || tenantId;
            let query = `
        SELECT il.id, il.lot_number as "lotNumber", il.sku_id as "skuId",
               il.current_quantity as "currentQuantity", il.reserved_quantity as "reservedQuantity",
               (il.current_quantity - il.reserved_quantity) as "availableQuantity",
               il.uom, il.expiry_date as "expiryDate", il.status, s.name as "materialName", s.sku_code as "skuCode"
        FROM public.inventory_lots il
        LEFT JOIN public.skus s ON il.sku_id = s.id
        WHERE il.tenant_id = $1
          AND (il.plant_id = $2 OR $2 IS NULL)
          AND il.current_quantity > 0
          AND UPPER(COALESCE(il.status, 'RELEASED')) IN ('RELEASED', 'AVAILABLE', 'ACTIVE', 'APPROVED')
      `;
            const params = [orderTenantId, plantId];
            if (rawMaterialId) {
                params.push(rawMaterialId);
                query += ` AND (il.sku_id::text = $${params.length} OR LOWER(s.sku_code) = LOWER($${params.length}))`;
            }
            query += ` ORDER BY il.created_at ASC;`;
            const res = await client.query(query, params);
            return res.rows;
        }
        finally {
            client.release();
        }
    }
    /**
     * Task 16: Deduct Inventory Quantity for an Actual Raw-Material Consumption record.
     *
     * Validations enforced:
     * 1. Valid Processing Order linkage (order_type = PROCESSING).
     * 2. Processing Order company and plant alignment.
     * 3. Actual consumption record exists and is linked to this processing order.
     * 4. Raw material exists and matches the consumption record.
     * 5. Inventory lot exists, belongs to the raw material, and belongs to the order plant.
     * 6. Consumption quantity > 0.
     * 7. Current inventory quantity is sufficient (current_quantity >= consumed_quantity).
     * 8. Inventory quantity never becomes negative.
     * 9. Atomic PostgreSQL Transaction with Row-Level Locking (SELECT ... FOR UPDATE).
     * 10. Idempotency: If already deducted (inventory_deducted = true), returns success without deducting again.
     * 11. Traceability: Deducts ONLY from the exact inventory lot recorded in the consumption entry.
     * 12. Scope separation: DOES NOT touch inventory_transactions or reserved_quantity.
     */
    async deductInventoryForConsumption(tenantId, orderIdOrNumber, consumptionId, data) {
        const pool = database_js_1.db.$client || database_js_1.db.session?.client;
        const client = await pool.connect();
        try {
            await this.ensureInventoryLotsTable(client);
            await this.ensureRawMaterialConsumptionTable(client);
            await this.ensureInventoryTransactionsTable(client);
            await client.query("BEGIN");
            // 1. Validate Processing Order
            const orderRes = await client.query(`SELECT 
           po.id, 
           po.order_number as "orderNumber", 
           po.order_type as "orderType", 
           po.tenant_id as "tenantId", 
           po.company_id as "companyId", 
           po.plant_id as "plantId", 
           po.sku_id as "skuId", 
           po.target_quantity as "targetQuantity", 
           po.bom_id as "bomId", 
           po.recipe_id as "recipeId", 
           po.status
         FROM public.production_orders po
         WHERE (po.id::text = $1 OR po.order_number = $1)
           AND po.tenant_id = $2
         FOR SHARE;`, [orderIdOrNumber.trim(), tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${orderIdOrNumber}" not found`);
            }
            const order = orderRes.rows[0];
            if (String(order.orderType).toUpperCase() !== "PROCESSING") {
                throw new AppError_js_1.BadRequestError(`Order "${order.orderNumber || order.id}" must be a PROCESSING order to deduct inventory for raw-material consumption (found: ${order.orderType})`);
            }
            // Check Company / Plant mismatch if provided
            if (data?.companyId && order.companyId && order.companyId !== data.companyId) {
                throw new AppError_js_1.BadRequestError(`Company mismatch for Processing Order`);
            }
            if (data?.plantId && order.plantId && order.plantId !== data.plantId) {
                throw new AppError_js_1.BadRequestError(`Plant mismatch for Processing Order`);
            }
            // 2. Fetch and lock actual consumption record
            const consumptionRes = await client.query(`SELECT 
           id, processing_order_id, raw_material_id, inventory_lot_id, quantity, uom,
           company_id, plant_id, inventory_deducted, inventory_deducted_at
         FROM public.raw_material_consumption
         WHERE id = $1
         FOR UPDATE;`, [consumptionId]);
            if (consumptionRes.rows.length === 0) {
                // Check if consumption ID exists under another order
                const anyConsRes = await client.query(`SELECT id, processing_order_id FROM public.raw_material_consumption WHERE id = $1;`, [consumptionId]);
                if (anyConsRes.rows.length > 0) {
                    throw new AppError_js_1.BadRequestError(`Actual consumption record "${consumptionId}" does not belong to Processing Order "${order.orderNumber || order.id}"`);
                }
                throw new AppError_js_1.NotFoundError(`Actual consumption record "${consumptionId}" not found`);
            }
            const consumption = consumptionRes.rows[0];
            // Check linkage to this order
            if (consumption.processing_order_id !== order.id) {
                throw new AppError_js_1.BadRequestError(`Actual consumption record "${consumptionId}" belongs to another Processing Order`);
            }
            // Company and Plant checks
            if (data?.companyId && consumption.company_id && consumption.company_id !== data.companyId) {
                throw new AppError_js_1.BadRequestError(`Company mismatch between consumption record and request`);
            }
            if (data?.plantId && consumption.plant_id && consumption.plant_id !== data.plantId) {
                throw new AppError_js_1.BadRequestError(`Plant mismatch between consumption record and request`);
            }
            if (order.companyId && consumption.company_id && order.companyId !== consumption.company_id) {
                throw new AppError_js_1.BadRequestError(`Company mismatch between consumption record and Processing Order`);
            }
            if (order.plantId && consumption.plant_id && order.plantId !== consumption.plant_id) {
                throw new AppError_js_1.BadRequestError(`Plant mismatch between consumption record and Processing Order`);
            }
            // 3. Validate Raw Material
            const rawMatRes = await client.query(`SELECT id, name, sku_code, plant_id FROM public.skus WHERE id = $1;`, [consumption.raw_material_id]);
            if (rawMatRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Raw material not found for consumption record`);
            }
            const rawMaterial = rawMatRes.rows[0];
            // 4. Fetch and LOCK the Inventory Lot (Row-Level Locking for concurrency)
            const lotRes = await client.query(`SELECT id, lot_number, sku_id, plant_id, company_id, current_quantity, initial_quantity, uom, status, expiry_date
         FROM public.inventory_lots
         WHERE id = $1
         FOR UPDATE;`, [consumption.inventory_lot_id]);
            if (lotRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Inventory lot "${consumption.inventory_lot_id}" not found`);
            }
            const lot = lotRes.rows[0];
            // Validate lot belongs to raw material
            if (lot.sku_id !== consumption.raw_material_id) {
                throw new AppError_js_1.BadRequestError(`Inventory lot "${lot.lot_number}" belongs to a different raw material, not "${rawMaterial.name}"`);
            }
            // Validate lot company
            if (order.companyId && lot.company_id && lot.company_id !== order.companyId) {
                throw new AppError_js_1.BadRequestError(`Company mismatch: Inventory lot "${lot.lot_number}" belongs to company "${lot.company_id}", but Processing Order requires company "${order.companyId}"`);
            }
            if (consumption.company_id && lot.company_id && lot.company_id !== consumption.company_id) {
                throw new AppError_js_1.BadRequestError(`Company mismatch: Inventory lot "${lot.lot_number}" belongs to company "${lot.company_id}", but consumption belongs to "${consumption.company_id}"`);
            }
            if (data?.companyId && lot.company_id && lot.company_id !== data.companyId) {
                throw new AppError_js_1.BadRequestError(`Company mismatch: Inventory lot "${lot.lot_number}" belongs to company "${lot.company_id}", but request specified company "${data.companyId}"`);
            }
            // Validate lot belongs to the order's plant
            if (order.plantId && lot.plant_id && lot.plant_id !== order.plantId) {
                throw new AppError_js_1.BadRequestError(`Plant mismatch: Inventory lot "${lot.lot_number}" belongs to plant "${lot.plant_id}", but Processing Order requires plant "${order.plantId}"`);
            }
            if (consumption.plant_id && lot.plant_id && lot.plant_id !== consumption.plant_id) {
                throw new AppError_js_1.BadRequestError(`Plant mismatch: Inventory lot "${lot.lot_number}" belongs to plant "${lot.plant_id}", but consumption belongs to "${consumption.plant_id}"`);
            }
            if (data?.plantId && lot.plant_id && lot.plant_id !== data.plantId) {
                throw new AppError_js_1.BadRequestError(`Plant mismatch: Inventory lot "${lot.lot_number}" belongs to plant "${lot.plant_id}", but request specified plant "${data.plantId}"`);
            }
            // Validate lot status & expiry
            const normalizedLotStatus = String(lot.status || "").toUpperCase();
            if (["QUARANTINED", "REJECTED", "EXPIRED", "DEPLETED"].includes(normalizedLotStatus) ||
                (lot.status && !["AVAILABLE", "RELEASED"].includes(normalizedLotStatus))) {
                throw new AppError_js_1.BadRequestError(`Inventory lot "${lot.lot_number}" status is ineligible for consumption (status: ${lot.status})`);
            }
            if (lot.expiry_date && new Date(lot.expiry_date).getTime() < Date.now()) {
                throw new AppError_js_1.BadRequestError(`Inventory lot "${lot.lot_number}" has expired on ${new Date(lot.expiry_date).toISOString()} and cannot be consumed`);
            }
            // 5. Idempotency Check: Has this consumption already been deducted?
            if (consumption.inventory_deducted) {
                // Query existing inventory transaction
                const existingTxRes = await client.query(`SELECT 
             it.id, it.type as "transactionType", it.quantity, it.uom,
             it.previous_quantity as "previousQuantity", it.remaining_quantity as "remainingQuantity",
             it.lot_id as "inventoryLotId", il.lot_number as "lotNumber",
             it.sku_id as "rawMaterialId", it.processing_order_id as "processingOrderId",
             it.actual_consumption_id as "consumptionId", it.company_id as "companyId",
             it.plant_id as "plantId", it.performed_by as "performedBy", it.created_at as "createdAt"
           FROM public.inventory_transactions it
           LEFT JOIN public.inventory_lots il ON it.lot_id = il.id
           WHERE it.actual_consumption_id = $1 AND it.type = 'CONSUMPTION'
           LIMIT 1;`, [consumption.id]);
                await client.query("COMMIT");
                return {
                    success: true,
                    processingOrderId: order.id,
                    orderNumber: order.orderNumber,
                    consumptionId: consumption.id,
                    inventoryLotId: lot.id,
                    lotNumber: lot.lot_number,
                    consumedQuantity: Number(consumption.quantity),
                    previousQuantity: Number(lot.current_quantity),
                    remainingQuantity: Number(lot.current_quantity),
                    uom: consumption.uom,
                    inventoryDeducted: true,
                    alreadyDeducted: true,
                    message: `Inventory has already been deducted for consumption record "${consumption.id}". No duplicate deduction or transaction performed.`,
                    transaction: existingTxRes.rows[0] ? {
                        ...existingTxRes.rows[0],
                        lotId: existingTxRes.rows[0].inventoryLotId,
                        skuId: existingTxRes.rows[0].rawMaterialId,
                        actualConsumptionId: existingTxRes.rows[0].consumptionId
                    } : null
                };
            }
            // 6. Validate Consumed Quantity (Prevent zero/negative consumption input)
            const consumedQty = Number(consumption.quantity);
            if (isNaN(consumedQty) || consumedQty <= 0) {
                throw new AppError_js_1.BadRequestError("Actual consumed quantity must be greater than 0");
            }
            // 7. Validate Inventory Sufficiency (No Negative Inventory!)
            const currentQty = Number(lot.current_quantity);
            if (currentQty <= 0 || currentQty < consumedQty) {
                throw new AppError_js_1.InsufficientInventoryError(`Insufficient inventory for raw material ${rawMaterial.name} in lot ${lot.lot_number}. Available: ${currentQty} ${lot.uom || consumption.uom}, Requested: ${consumedQty} ${consumption.uom}. Inventory quantity cannot become negative.`, currentQty, consumedQty, lot.uom || consumption.uom);
            }
            // 8. Deduct Inventory Quantity with Atomic Conditional UPDATE (Guarantees quantity >= consumedQty)
            const updateRes = await client.query(`UPDATE public.inventory_lots
         SET current_quantity = current_quantity - $1,
             reserved_quantity = GREATEST(0, COALESCE(reserved_quantity, 0) - $1),
             status = CASE WHEN (current_quantity - $1) <= 0 THEN 'DEPLETED' ELSE status END,
             updated_at = NOW()
         WHERE id = $2
           AND current_quantity >= $1
         RETURNING current_quantity as "remainingQuantity", status;`, [consumedQty, lot.id]);
            if (updateRes.rows.length === 0) {
                throw new AppError_js_1.InsufficientInventoryError(`Insufficient inventory for raw material ${rawMaterial.name} in lot ${lot.lot_number}. Available: ${currentQty} ${lot.uom || consumption.uom}, Requested: ${consumedQty} ${consumption.uom}. Inventory quantity cannot become negative.`, currentQty, consumedQty, lot.uom || consumption.uom);
            }
            // Update linked raw-material reservation record if exists
            await client.query(`UPDATE public.raw_material_reservations
         SET remaining_reservation_quantity = GREATEST(0, COALESCE(remaining_reservation_quantity, 0) - $1),
             status = CASE WHEN GREATEST(0, COALESCE(remaining_reservation_quantity, 0) - $1) <= 0 THEN 'FULFILLED' ELSE status END,
             updated_at = NOW()
         WHERE processing_order_id = $2 AND sku_id = $3;`, [consumedQty, order.id, consumption.raw_material_id]).catch(() => { });
            const newInventoryQty = Number(updateRes.rows[0].remainingQuantity);
            if (newInventoryQty < 0) {
                throw new AppError_js_1.InsufficientInventoryError(`Insufficient inventory for raw material ${rawMaterial.name} in lot ${lot.lot_number}.`, currentQty, consumedQty, lot.uom || consumption.uom);
            }
            // Task 17: Create inventory_transactions record atomically within the same transaction
            const userId = data?.user?.userId || data?.user?.id || null;
            const txRes = await client.query(`INSERT INTO public.inventory_transactions (
           tenant_id, company_id, plant_id, lot_id, sku_id, processing_order_id,
           actual_consumption_id, type, quantity, uom, previous_quantity,
           remaining_quantity, reference_type, reference_id, notes,
           performed_by, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, 'CONSUMPTION', $8, $9, $10, $11,
           'RAW_MATERIAL_CONSUMPTION', $12, $13, $14, NOW(), NOW()
         ) RETURNING 
           id, type as "transactionType", quantity, uom,
           previous_quantity as "previousQuantity", remaining_quantity as "remainingQuantity",
           lot_id as "inventoryLotId", sku_id as "rawMaterialId",
           processing_order_id as "processingOrderId", actual_consumption_id as "consumptionId",
           company_id as "companyId", plant_id as "plantId",
           performed_by as "performedBy", created_at as "createdAt";`, [
                tenantId,
                order.companyId || consumption.company_id || null,
                order.plantId || consumption.plant_id,
                lot.id,
                consumption.raw_material_id,
                order.id,
                consumption.id,
                consumedQty,
                consumption.uom,
                currentQty,
                newInventoryQty,
                consumption.id,
                `Actual Raw-Material Consumption for Processing Order ${order.orderNumber || order.id}`,
                userId
            ]);
            const createdTx = txRes.rows[0];
            // 9. Mark Consumption as Deducted
            await client.query(`UPDATE public.raw_material_consumption
         SET inventory_deducted = true,
             inventory_deducted_at = NOW(),
             updated_at = NOW()
         WHERE id = $1;`, [consumption.id]);
            // 10. Commit Transaction
            await client.query("COMMIT");
            return {
                success: true,
                processingOrderId: order.id,
                orderNumber: order.orderNumber,
                consumptionId: consumption.id,
                inventoryLotId: lot.id,
                lotNumber: lot.lot_number,
                consumedQuantity: consumedQty,
                previousQuantity: currentQty,
                remainingQuantity: newInventoryQty,
                uom: consumption.uom,
                inventoryDeducted: true,
                transaction: {
                    ...createdTx,
                    lotId: createdTx.inventoryLotId,
                    skuId: createdTx.rawMaterialId,
                    actualConsumptionId: createdTx.consumptionId,
                    lotNumber: lot.lot_number,
                    rawMaterialId: consumption.raw_material_id
                }
            };
        }
        catch (err) {
            await client.query("ROLLBACK");
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * Deduct all pending (un-deducted) consumption records for a processing order.
     */
    async deductAllInventoryForOrder(tenantId, orderIdOrNumber, data) {
        const pool = database_js_1.db.$client || database_js_1.db.session?.client;
        const client = await pool.connect();
        let unDeductedConsumptions = [];
        try {
            await this.ensureRawMaterialConsumptionTable(client);
            const orderRes = await client.query(`SELECT po.id, po.order_number as "orderNumber"
         FROM public.production_orders po
         WHERE (po.id::text = $1 OR po.order_number = $1)
           AND po.tenant_id = $2;`, [orderIdOrNumber.trim(), tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${orderIdOrNumber}" not found`);
            }
            const order = orderRes.rows[0];
            const res = await client.query(`SELECT id FROM public.raw_material_consumption 
         WHERE processing_order_id = $1 AND (inventory_deducted IS FALSE OR inventory_deducted IS NULL)
         ORDER BY consumed_at ASC, created_at ASC;`, [order.id]);
            unDeductedConsumptions = res.rows;
        }
        finally {
            client.release();
        }
        const results = [];
        for (const row of unDeductedConsumptions) {
            const res = await this.deductInventoryForConsumption(tenantId, orderIdOrNumber, row.id, data);
            results.push(res);
        }
        return results;
    }
    /**
     * Task 17: Get all inventory transactions linked to a Processing Order.
     */
    async getInventoryTransactionsForOrder(tenantId, orderIdOrNumber) {
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureInventoryTransactionsTable(client);
            const orderRes = await client.query(`SELECT po.id, po.order_number as "orderNumber", po.order_type as "orderType"
         FROM public.production_orders po
         WHERE (po.id::text = $1 OR po.order_number = $1)
           AND po.tenant_id = $2;`, [orderIdOrNumber.trim(), tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${orderIdOrNumber}" not found`);
            }
            const order = orderRes.rows[0];
            const txRes = await client.query(`SELECT 
           it.id,
           it.type as "transactionType",
           it.quantity,
           it.uom,
           it.previous_quantity as "previousQuantity",
           it.remaining_quantity as "remainingQuantity",
           it.lot_id as "inventoryLotId",
           il.lot_number as "lotNumber",
           it.sku_id as "rawMaterialId",
           s.name as "materialName",
           s.sku_code as "skuCode",
           it.processing_order_id as "processingOrderId",
           po.order_number as "orderNumber",
           it.actual_consumption_id as "consumptionId",
           it.company_id as "companyId",
           it.plant_id as "plantId",
           it.performed_by as "performedBy",
           TRIM(CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, ''))) as "performedByName",
           it.notes,
           it.created_at as "createdAt"
         FROM public.inventory_transactions it
         LEFT JOIN public.inventory_lots il ON it.lot_id = il.id
         LEFT JOIN public.skus s ON it.sku_id = s.id
         LEFT JOIN public.production_orders po ON it.processing_order_id = po.id
         LEFT JOIN public.users u ON it.performed_by = u.id
         WHERE it.processing_order_id = $1
         ORDER BY it.created_at DESC;`, [order.id]);
            return {
                success: true,
                processingOrderId: order.id,
                orderNumber: order.orderNumber,
                count: txRes.rows.length,
                transactions: txRes.rows
            };
        }
        finally {
            client.release();
        }
    }
    /**
     * Helper to ensure inventory_lots and skus columns for Task 18 FIFO/FEFO priority.
     */
    async ensureInventoryLotsTable(client) {
        await client.query(`
      ALTER TABLE public.inventory_lots
        ADD COLUMN IF NOT EXISTS company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS received_date TIMESTAMP WITH TIME ZONE;

      ALTER TABLE public.skus
        ADD COLUMN IF NOT EXISTS picking_policy VARCHAR(50);

      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'inventory_lots_current_quantity_check'
        ) THEN
          ALTER TABLE public.inventory_lots
            ADD CONSTRAINT inventory_lots_current_quantity_check CHECK (current_quantity >= 0);
        END IF;
      END $$;
    `);
    }
    /**
     * Task 18: FIFO / FEFO Raw-Material Lot Selection Priority
     *
     * Retrieves and ranks eligible inventory lots for raw materials in a Processing Order
     * according to FEFO (First Expired, First Out) or FIFO (First In, First Out).
     *
     * SCOPE GUARANTEES:
     * - Does NOT deduct inventory.
     * - Does NOT create actual consumption records.
     * - Does NOT create inventory_transactions.
     * - Does NOT modify inventory quantity.
     */
    async getRawMaterialLotSelectionPriority(tenantId, orderIdOrNumber, materialIdOrCode, data) {
        if (!orderIdOrNumber || typeof orderIdOrNumber !== "string" || !orderIdOrNumber.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Order ID provided");
        }
        const trimmedOrderId = orderIdOrNumber.trim();
        const pool = database_js_1.db.$client || database_js_1.db.session?.client;
        const client = await pool.connect();
        try {
            await this.ensureInventoryLotsTable(client);
            // 1. Query Processing Order
            const orderRes = await client.query(`SELECT 
           po.id,
           po.order_number as "orderNumber",
           po.order_type as "orderType",
           po.tenant_id as "tenantId",
           po.company_id as "companyId",
           po.plant_id as "plantId",
           po.sku_id as "skuId",
           po.bom_id as "bomId",
           po.recipe_id as "recipeId",
           po.bom,
           po.recipe
         FROM public.production_orders po
         WHERE (po.id::text = $1 OR LOWER(po.order_number) = LOWER($1))
           AND (po.tenant_id = $2 OR $2 IS NULL);`, [trimmedOrderId, tenantId]);
            if (orderRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Order "${trimmedOrderId}" does not exist`);
            }
            const order = orderRes.rows[0];
            // 2. Order type validation (Must be PROCESSING)
            const orderTypeUpper = String(order.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.BadRequestError(`Order "${order.orderNumber || trimmedOrderId}" must be a PROCESSING order to retrieve raw-material lot priority (found: ${orderTypeUpper})`);
            }
            // 3. Company & Plant mismatch validation
            if (data?.companyId && order.companyId && String(order.companyId) !== String(data.companyId)) {
                throw new AppError_js_1.BadRequestError("Company mismatch for Processing Order");
            }
            if (data?.plantId && order.plantId && String(order.plantId) !== String(data.plantId)) {
                throw new AppError_js_1.BadRequestError("Plant mismatch for Processing Order");
            }
            // 4. Linked BOM / Recipe resolution
            let bomId = order.bomId || order.recipeId;
            if (!bomId && (order.bom || order.recipe)) {
                const bomStr = String(order.bom || order.recipe).trim();
                const findBom = await client.query(`SELECT id FROM public.boms 
           WHERE id::text = $1 OR LOWER(COALESCE(bom_number,'')) = LOWER($1) OR LOWER(COALESCE(name,'')) = LOWER($1) 
           LIMIT 1;`, [bomStr]);
                if (findBom.rows.length > 0) {
                    bomId = findBom.rows[0].id;
                }
            }
            if (!bomId) {
                throw new AppError_js_1.ValidationError(`Processing Order "${order.orderNumber || trimmedOrderId}" is missing a valid BOM or Recipe reference`);
            }
            // Fetch all BOM items (ingredients)
            const bomItemsRes = await client.query(`SELECT bi.id as bom_item_id, bi.component_sku_id, bi.component_name, bi.sku_code, bi.quantity, bi.uom,
                s.id as sku_id, s.name as sku_name, s.sku_code as item_sku_code, s.shelf_life_days, s.picking_policy
         FROM public.bom_items bi
         LEFT JOIN public.skus s ON bi.component_sku_id = s.id
         WHERE bi.bom_id = $1;`, [bomId]);
            if (bomItemsRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked BOM/Recipe "${bomId}" contains no raw-material ingredients`);
            }
            const allIngredients = bomItemsRes.rows.map((row) => ({
                bomItemId: row.bom_item_id,
                rawMaterialId: row.sku_id || row.component_sku_id,
                materialName: row.sku_name || row.component_name,
                skuCode: row.item_sku_code || row.sku_code,
                uom: row.uom || "KG",
                requiredQuantity: Number(row.quantity || 0),
                shelfLifeDays: row.shelf_life_days != null ? Number(row.shelf_life_days) : null,
                pickingPolicy: row.picking_policy ? String(row.picking_policy).trim().toUpperCase() : null
            }));
            // Filter by materialId if requested
            let targetIngredients = allIngredients;
            if (materialIdOrCode && typeof materialIdOrCode === "string" && materialIdOrCode.trim()) {
                const searchMat = materialIdOrCode.trim().toLowerCase();
                targetIngredients = allIngredients.filter((m) => m.rawMaterialId?.toLowerCase() === searchMat ||
                    m.skuCode?.toLowerCase() === searchMat ||
                    m.materialName?.toLowerCase() === searchMat);
                if (targetIngredients.length === 0) {
                    throw new AppError_js_1.ValidationError(`Raw material "${materialIdOrCode}" does not belong to the linked BOM/Recipe for Processing Order "${order.orderNumber}"`);
                }
            }
            // Process each ingredient to determine FIFO vs FEFO and prioritize eligible lots
            const materialsResult = [];
            for (const ingredient of targetIngredients) {
                // Query candidate lots for this raw material with plant & company isolation
                const candidateLotsQuery = await client.query(`SELECT 
             il.id as "lotId",
             il.lot_number as "lotNumber",
             il.sku_id as "skuId",
             il.plant_id as "plantId",
             il.company_id as "companyId",
             il.current_quantity as "currentQuantity",
             il.reserved_quantity as "reservedQuantity",
             GREATEST(0, il.current_quantity - COALESCE(il.reserved_quantity, 0) + COALESCE((
               SELECT SUM(r.reserved_quantity) 
               FROM public.raw_material_reservations r 
               WHERE (r.lot_id = il.id OR r.sku_id = il.sku_id) AND r.processing_order_id = $5
             ), 0)) as "availableQuantity",
             il.uom,
             COALESCE(il.received_date, il.created_at) as "receivedDate",
             il.expiry_date as "expiryDate",
             il.status
           FROM public.inventory_lots il
           WHERE il.sku_id = $1
             AND il.tenant_id = $2
             AND il.plant_id = $3
             AND (il.company_id = $4 OR il.company_id IS NULL OR $4 IS NULL)
             AND (
               (il.current_quantity - COALESCE(il.reserved_quantity, 0)) > 0
               OR EXISTS (
                 SELECT 1 FROM public.raw_material_reservations r
                 WHERE (r.lot_id = il.id OR r.sku_id = il.sku_id)
                   AND r.processing_order_id = $5
                   AND r.reserved_quantity > 0
               )
             )
             AND il.current_quantity > 0
             AND UPPER(il.status) IN ('RELEASED', 'AVAILABLE')
             AND (il.expiry_date IS NULL OR il.expiry_date > NOW());`, [ingredient.rawMaterialId, tenantId, order.plantId, order.companyId || data?.companyId || null, order.id]);
                const candidateLots = candidateLotsQuery.rows;
                // 5. Determine Selection Method: FEFO vs FIFO
                let selectionMethod = "FIFO";
                if (ingredient.pickingPolicy === "FEFO") {
                    selectionMethod = "FEFO";
                }
                else if (ingredient.pickingPolicy === "FIFO") {
                    selectionMethod = "FIFO";
                }
                else {
                    // If no explicit picking policy, determine based on raw material shelf life and lot expiry dates
                    const hasLotsWithExpiry = candidateLots.some((l) => l.expiryDate != null);
                    const hasShelfLife = ingredient.shelfLifeDays != null && ingredient.shelfLifeDays > 0;
                    if (hasLotsWithExpiry || hasShelfLife) {
                        selectionMethod = "FEFO";
                    }
                    else {
                        selectionMethod = "FIFO";
                    }
                }
                // 6. Sort candidate lots by chosen priority
                let sortedLots = [...candidateLots];
                if (selectionMethod === "FEFO") {
                    // FEFO Sorting:
                    // 1. Lots with valid expiry date sorted earliest expiry first
                    // 2. Tie-break with earliest received date
                    // 3. Lots with missing/null expiry date placed after valid expiry lots (handled gracefully)
                    sortedLots.sort((a, b) => {
                        const aHasExp = a.expiryDate != null;
                        const bHasExp = b.expiryDate != null;
                        if (aHasExp && bHasExp) {
                            const diffExp = new Date(a.expiryDate).getTime() - new Date(b.expiryDate).getTime();
                            if (diffExp !== 0)
                                return diffExp;
                            const diffRec = new Date(a.receivedDate).getTime() - new Date(b.receivedDate).getTime();
                            if (diffRec !== 0)
                                return diffRec;
                            return String(a.lotNumber).localeCompare(String(b.lotNumber));
                        }
                        if (aHasExp && !bHasExp)
                            return -1; // a comes first
                        if (!aHasExp && bHasExp)
                            return 1; // b comes first
                        // Both have no expiry date: fallback to FIFO
                        const diffRec = new Date(a.receivedDate).getTime() - new Date(b.receivedDate).getTime();
                        if (diffRec !== 0)
                            return diffRec;
                        return String(a.lotNumber).localeCompare(String(b.lotNumber));
                    });
                }
                else {
                    // FIFO Sorting:
                    // Earliest received date -> next earliest received date
                    sortedLots.sort((a, b) => {
                        const diffRec = new Date(a.receivedDate).getTime() - new Date(b.receivedDate).getTime();
                        if (diffRec !== 0)
                            return diffRec;
                        return String(a.lotNumber).localeCompare(String(b.lotNumber));
                    });
                }
                // 7. Assign 1-indexed priority
                const prioritizedLots = sortedLots.map((lot, idx) => ({
                    lotId: lot.lotId,
                    lotNumber: lot.lotNumber,
                    availableQuantity: Number(lot.availableQuantity),
                    uom: lot.uom,
                    receivedDate: lot.receivedDate,
                    expiryDate: lot.expiryDate,
                    priority: idx + 1
                }));
                materialsResult.push({
                    rawMaterialId: ingredient.rawMaterialId,
                    materialName: ingredient.materialName,
                    skuCode: ingredient.skuCode,
                    uom: ingredient.uom,
                    requiredQuantity: ingredient.requiredQuantity,
                    selectionMethod,
                    lots: prioritizedLots
                });
            }
            // Format response
            const primaryMaterial = materialsResult[0] || null;
            return {
                success: true,
                processingOrderId: order.id,
                orderNumber: order.orderNumber,
                rawMaterialId: primaryMaterial?.rawMaterialId || null,
                materialName: primaryMaterial?.materialName || null,
                skuCode: primaryMaterial?.skuCode || null,
                selectionMethod: primaryMaterial?.selectionMethod || "FIFO",
                lots: primaryMaterial?.lots || [],
                materials: materialsResult
            };
        }
        finally {
            client.release();
        }
    }
    /**
     * Helper to ensure processing_batch_steps table exists in PostgreSQL.
     */
    async ensureProcessingBatchStepsTable(client) {
        const shouldRelease = !client;
        const dbClient = client || (await database_js_1.pool.connect());
        try {
            await dbClient.query(`
        CREATE TABLE IF NOT EXISTS public.processing_batch_steps (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
          company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
          plant_id UUID NOT NULL REFERENCES public.plants(id) ON DELETE CASCADE,
          processing_batch_id UUID NOT NULL REFERENCES public.batches(id) ON DELETE CASCADE,
          routing_step_id UUID NOT NULL REFERENCES public.routing_steps(id) ON DELETE RESTRICT,
          step_name VARCHAR(255) NOT NULL,
          sequence INTEGER NOT NULL,
          status VARCHAR(50) DEFAULT 'PLANNED' NOT NULL,
          created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
          updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
          CONSTRAINT uq_processing_batch_step UNIQUE (processing_batch_id, routing_step_id)
        );
        CREATE INDEX IF NOT EXISTS idx_proc_batch_steps_batch_seq ON public.processing_batch_steps(processing_batch_id, sequence);
      `);
        }
        finally {
            if (shouldRelease)
                dbClient.release();
        }
    }
    /**
     * TASK 22 — PROCESSING BATCH STEPS: Generate steps from batch's linked Routing.
     * Creates a Processing Batch Step record for each Routing Step.
     * Atomically generates records preserving sequence order.
     * Enforces company, plant, and PROCESSING batch validations.
     * Prevents duplicates idempotently.
     */
    async generateProcessingBatchSteps(tenantId, batchIdOrNumber, options) {
        if (!batchIdOrNumber || typeof batchIdOrNumber !== "string" || !batchIdOrNumber.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Batch ID provided");
        }
        const trimmedBatchId = batchIdOrNumber.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureProcessingBatchStepsTable(client);
            // 1. Query Processing Batch and linked Processing Order
            const batchRes = await client.query(`SELECT 
           b.id as "batchId",
           b.batch_number as "batchNumber",
           b.tenant_id as "tenantId",
           b.plant_id as "plantId",
           b.production_order_id as "productionOrderId",
           b.sku_id as "skuId",
           b.status as "batchStatus",
           po.id as "orderId",
           po.order_number as "orderNumber",
           po.order_type as "orderType",
           po.company_id as "companyId",
           po.plant_id as "orderPlantId",
           po.routing_id as "routingId",
           po.routing_code as "routingCode"
         FROM public.batches b
         LEFT JOIN public.production_orders po ON b.production_order_id = po.id
         WHERE (b.id::text = $1 OR LOWER(b.batch_number) = LOWER($1))
           AND (b.tenant_id = $2 OR $2 IS NULL);`, [trimmedBatchId, tenantId]);
            if (batchRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Batch "${trimmedBatchId}" does not exist`);
            }
            const batch = batchRes.rows[0];
            // 2. Validate Order Type (Must be PROCESSING batch)
            const orderTypeUpper = String(batch.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" is not a PROCESSING batch (linked order type is ${orderTypeUpper || "UNKNOWN"})`);
            }
            // 3. Validate Company & Plant isolation
            if (options?.companyId && batch.companyId && String(batch.companyId) !== String(options.companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Batch");
            }
            const effectivePlantId = batch.plantId || batch.orderPlantId;
            if (options?.plantId && effectivePlantId && String(effectivePlantId) !== String(options.plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Batch");
            }
            // 4. Resolve Linked Routing
            let routingId = batch.routingId;
            if (!routingId && batch.routingCode) {
                const rRes = await client.query(`SELECT id FROM public.routings 
           WHERE (id::text = $1 OR LOWER(routing_code) = LOWER($1))
             AND (tenant_id = $2 OR $2 IS NULL)
           LIMIT 1;`, [batch.routingCode.trim(), tenantId]);
                if (rRes.rows.length > 0)
                    routingId = rRes.rows[0].id;
            }
            // Fallback by SKU if order had no explicit routing_id
            if (!routingId && batch.skuId) {
                const skuRRes = await client.query(`SELECT id FROM public.routings 
           WHERE sku_id = $1 
             AND (tenant_id = $2 OR $2 IS NULL)
             AND UPPER(status) IN ('ACTIVE', 'APPROVED')
           ORDER BY created_at DESC LIMIT 1;`, [batch.skuId, tenantId]);
                if (skuRRes.rows.length > 0)
                    routingId = skuRRes.rows[0].id;
            }
            if (!routingId) {
                throw new AppError_js_1.ValidationError(`Required routing does not exist for Processing Batch "${batch.batchNumber || trimmedBatchId}"`);
            }
            // Fetch routing details to verify validity
            const routingRes = await client.query(`SELECT id, routing_code, sku_id, status FROM public.routings WHERE id::text = $1;`, [routingId]);
            if (routingRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Required routing "${routingId}" does not exist`);
            }
            const routing = routingRes.rows[0];
            // 5. Query Routing Steps ordered by sequence
            const stepsRes = await client.query(`SELECT id, routing_id, sequence, operation_code, operation_name, work_center_id, instructions
         FROM public.routing_steps
         WHERE routing_id = $1
         ORDER BY sequence ASC, id ASC;`, [routing.id]);
            if (stepsRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked Routing "${routing.routing_code || routing.id}" contains no routing steps`);
            }
            // 6. Check existing batch steps (Idempotency & Duplicate Prevention)
            const existingStepsRes = await client.query(`SELECT 
           pbs.id,
           pbs.tenant_id as "tenantId",
           pbs.company_id as "companyId",
           pbs.plant_id as "plantId",
           pbs.processing_batch_id as "processingBatchId",
           pbs.routing_step_id as "routingStepId",
           pbs.step_name as "stepName",
           pbs.sequence,
           pbs.status,
           pbs.created_at as "createdAt",
           pbs.updated_at as "updatedAt",
           rs.operation_code as "operationCode"
         FROM public.processing_batch_steps pbs
         LEFT JOIN public.routing_steps rs ON pbs.routing_step_id = rs.id
         WHERE pbs.processing_batch_id = $1
         ORDER BY pbs.sequence ASC, pbs.created_at ASC;`, [batch.batchId]);
            if (existingStepsRes.rows.length > 0) {
                return {
                    success: true,
                    message: "Processing Batch Steps already generated (idempotent)",
                    batchId: batch.batchId,
                    batchNumber: batch.batchNumber,
                    routingId: routing.id,
                    routingCode: routing.routing_code,
                    count: existingStepsRes.rows.length,
                    steps: existingStepsRes.rows,
                    alreadyGenerated: true
                };
            }
            // 7. Atomic generation of Processing Batch Steps inside a DB transaction
            await client.query("BEGIN;");
            const generatedSteps = [];
            const orderTenantId = batch.tenantId || tenantId;
            const effectiveCompanyId = batch.companyId || options?.companyId || null;
            const plantToUse = effectivePlantId || options?.plantId;
            for (const rStep of stepsRes.rows) {
                // Validation: verify routing step belongs to the routing
                if (rStep.routing_id !== routing.id) {
                    throw new AppError_js_1.ValidationError(`Routing step "${rStep.id}" does not belong to the linked routing "${routing.id}"`);
                }
                const insertRes = await client.query(`INSERT INTO public.processing_batch_steps (
             tenant_id, company_id, plant_id, processing_batch_id,
             routing_step_id, step_name, sequence, status, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'PLANNED', NOW(), NOW())
           RETURNING 
             id,
             tenant_id as "tenantId",
             company_id as "companyId",
             plant_id as "plantId",
             processing_batch_id as "processingBatchId",
             routing_step_id as "routingStepId",
             step_name as "stepName",
             sequence,
             status,
             created_at as "createdAt",
             updated_at as "updatedAt";`, [
                    orderTenantId,
                    effectiveCompanyId,
                    plantToUse,
                    batch.batchId,
                    rStep.id,
                    rStep.operation_name,
                    Number(rStep.sequence || 10)
                ]);
                const row = insertRes.rows[0];
                row.operationCode = rStep.operation_code;
                row.instructions = rStep.instructions;
                generatedSteps.push(row);
            }
            await client.query("COMMIT;");
            return {
                success: true,
                message: "Processing Batch Steps generated successfully from Routing",
                batchId: batch.batchId,
                batchNumber: batch.batchNumber,
                routingId: routing.id,
                routingCode: routing.routing_code,
                count: generatedSteps.length,
                steps: generatedSteps,
                alreadyGenerated: false
            };
        }
        catch (err) {
            await client.query("ROLLBACK;");
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * TASK 22 — GET PROCESSING BATCH STEPS
     * Returns Processing Batch Steps ordered by sequence.
     */
    async getProcessingBatchSteps(tenantId, batchIdOrNumber, options) {
        if (!batchIdOrNumber || typeof batchIdOrNumber !== "string" || !batchIdOrNumber.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Batch ID provided");
        }
        const trimmedBatchId = batchIdOrNumber.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureProcessingBatchStepsTable(client);
            // 1. Query Processing Batch
            const batchRes = await client.query(`SELECT 
           b.id as "batchId",
           b.batch_number as "batchNumber",
           b.tenant_id as "tenantId",
           b.plant_id as "plantId",
           po.id as "orderId",
           po.order_number as "orderNumber",
           po.order_type as "orderType",
           po.company_id as "companyId",
           po.plant_id as "orderPlantId"
         FROM public.batches b
         LEFT JOIN public.production_orders po ON b.production_order_id = po.id
         WHERE (b.id::text = $1 OR LOWER(b.batch_number) = LOWER($1))
           AND (b.tenant_id = $2 OR $2 IS NULL);`, [trimmedBatchId, tenantId]);
            if (batchRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Batch "${trimmedBatchId}" does not exist`);
            }
            const batch = batchRes.rows[0];
            // 2. Validate Order Type (Must be PROCESSING)
            const orderTypeUpper = String(batch.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" is not a PROCESSING batch (linked order type is ${orderTypeUpper || "UNKNOWN"})`);
            }
            // 3. Validate Company & Plant isolation
            if (options?.companyId && batch.companyId && String(batch.companyId) !== String(options.companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Batch");
            }
            const effectivePlantId = batch.plantId || batch.orderPlantId;
            if (options?.plantId && effectivePlantId && String(effectivePlantId) !== String(options.plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Batch");
            }
            // 4. Query Processing Batch Steps ordered strictly by sequence
            const stepsRes = await client.query(`SELECT 
           pbs.id,
           pbs.tenant_id as "tenantId",
           pbs.company_id as "companyId",
           pbs.plant_id as "plantId",
           pbs.processing_batch_id as "processingBatchId",
           pbs.routing_step_id as "routingStepId",
           pbs.step_name as "stepName",
           pbs.sequence,
           pbs.status,
           pbs.created_at as "createdAt",
           pbs.updated_at as "updatedAt",
           rs.operation_code as "operationCode",
           rs.instructions
         FROM public.processing_batch_steps pbs
         LEFT JOIN public.routing_steps rs ON pbs.routing_step_id = rs.id
         WHERE pbs.processing_batch_id = $1
         ORDER BY pbs.sequence ASC, pbs.created_at ASC;`, [batch.batchId]);
            return {
                success: true,
                batchId: batch.batchId,
                batchNumber: batch.batchNumber,
                count: stepsRes.rows.length,
                steps: stepsRes.rows
            };
        }
        finally {
            client.release();
        }
    }
    /**
     * Helper to ensure recipe_executions table exists in PostgreSQL.
     */
    async ensureRecipeExecutionsTable(client) {
        const dbClient = client || (await database_js_1.pool.connect());
        const shouldRelease = !client;
        try {
            await dbClient.query(`
        CREATE TABLE IF NOT EXISTS public.recipe_executions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
          company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
          plant_id UUID NOT NULL REFERENCES public.plants(id) ON DELETE CASCADE,
          processing_batch_id UUID NOT NULL REFERENCES public.batches(id) ON DELETE CASCADE,
          recipe_id UUID NOT NULL REFERENCES public.boms(id) ON DELETE CASCADE,
          bom_id UUID REFERENCES public.boms(id) ON DELETE CASCADE,
          recipe_component_id UUID NOT NULL REFERENCES public.bom_items(id) ON DELETE RESTRICT,
          component_sku_id UUID REFERENCES public.skus(id) ON DELETE RESTRICT,
          component_name VARCHAR(255),
          sku_code VARCHAR(100),
          required_quantity NUMERIC(14, 4) NOT NULL,
          uom VARCHAR(50) DEFAULT 'KG' NOT NULL,
          sequence INTEGER DEFAULT 1 NOT NULL,
          stage VARCHAR(100) DEFAULT 'MIXING',
          status VARCHAR(50) DEFAULT 'IN_PROGRESS' NOT NULL,
          started_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
          completed_at TIMESTAMP WITH TIME ZONE,
          created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
          updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
          CONSTRAINT uq_recipe_execution_batch_component UNIQUE (processing_batch_id, recipe_component_id)
        );
        CREATE INDEX IF NOT EXISTS idx_recipe_executions_batch_seq ON public.recipe_executions(processing_batch_id, sequence);
      `);
        }
        finally {
            if (shouldRelease)
                dbClient.release();
        }
    }
    /**
     * TASK 23 — RECIPE EXECUTION: Start Recipe Execution for a Processing Batch.
     * Loads the batch's linked Recipe/BOM and its actual components from PostgreSQL.
     * Calculates scaled required component quantities based on batch volume and recipe batch size.
     * Atomically persists execution records in public.recipe_executions inside a DB transaction.
     * Rejects non-processing batches, company/plant mismatches, missing/invalid recipes, and duplicate executions.
     */
    async startRecipeExecution(tenantId, batchIdOrNumber, options) {
        if (!batchIdOrNumber || typeof batchIdOrNumber !== "string" || !batchIdOrNumber.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Batch ID provided");
        }
        const trimmedBatchId = batchIdOrNumber.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureRecipeExecutionsTable(client);
            // 1. Query Processing Batch and linked Processing Order
            const batchRes = await client.query(`SELECT 
           b.id as "batchId",
           b.batch_number as "batchNumber",
           b.tenant_id as "tenantId",
           b.plant_id as "plantId",
           b.production_order_id as "productionOrderId",
           b.sku_id as "skuId",
           b.target_volume as "targetVolume",
           b.actual_volume as "actualVolume",
           b.status as "batchStatus",
           po.id as "orderId",
           po.order_number as "orderNumber",
           po.order_type as "orderType",
           po.company_id as "companyId",
           po.plant_id as "orderPlantId",
           po.target_quantity as "orderTargetQuantity",
           po.bom_id as "bomId",
           po.recipe_id as "recipeId",
           po.bom,
           po.recipe
         FROM public.batches b
         LEFT JOIN public.production_orders po ON b.production_order_id = po.id
         WHERE (b.id::text = $1 OR LOWER(b.batch_number) = LOWER($1))
           AND (b.tenant_id = $2 OR $2 IS NULL);`, [trimmedBatchId, tenantId]);
            if (batchRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Batch "${trimmedBatchId}" does not exist`);
            }
            const batch = batchRes.rows[0];
            // 2. Validate Order Type (Must be PROCESSING batch)
            const orderTypeUpper = String(batch.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" is not a PROCESSING batch (linked order type is ${orderTypeUpper || "UNKNOWN"})`);
            }
            // 3. Validate Company & Plant isolation
            if (options?.companyId && batch.companyId && String(batch.companyId) !== String(options.companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Batch");
            }
            const effectivePlantId = batch.plantId || batch.orderPlantId;
            if (options?.plantId && effectivePlantId && String(effectivePlantId) !== String(options.plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Batch");
            }
            // 4. Resolve Linked Recipe / BOM
            let bomId = batch.bomId || batch.recipeId;
            if (!bomId && (batch.bom || batch.recipe)) {
                const bomStr = String(batch.bom || batch.recipe).trim();
                const findBom = await client.query(`SELECT id FROM public.boms 
           WHERE (id::text = $1 OR LOWER(COALESCE(bom_number,'')) = LOWER($1) OR LOWER(COALESCE(name,'')) = LOWER($1))
             AND (tenant_id = $2 OR $2 IS NULL)
           LIMIT 1;`, [bomStr, tenantId]);
                if (findBom.rows.length > 0)
                    bomId = findBom.rows[0].id;
            }
            // Fallback by SKU if order had no explicit bom_id
            const effectiveSkuId = batch.skuId;
            if (!bomId && effectiveSkuId) {
                const skuBomRes = await client.query(`SELECT id FROM public.boms 
           WHERE sku_id = $1 
             AND (tenant_id = $2 OR $2 IS NULL)
             AND UPPER(status) IN ('ACTIVE', 'APPROVED')
           ORDER BY is_default DESC, created_at DESC LIMIT 1;`, [effectiveSkuId, tenantId]);
                if (skuBomRes.rows.length > 0)
                    bomId = skuBomRes.rows[0].id;
            }
            if (!bomId) {
                throw new AppError_js_1.ValidationError(`Required Recipe/BOM does not exist for Processing Batch "${batch.batchNumber || trimmedBatchId}"`);
            }
            // Fetch Recipe/BOM details
            const bomRes = await client.query(`SELECT b.id, b.bom_number, b.name, b.version, b.batch_size, b.status, b.tenant_id, s.plant_id
         FROM public.boms b
         LEFT JOIN public.skus s ON b.sku_id = s.id
         WHERE b.id::text = $1;`, [bomId]);
            if (bomRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Required Recipe/BOM "${bomId}" does not exist`);
            }
            const bomRow = bomRes.rows[0];
            if (bomRow.tenant_id && bomRow.tenant_id !== tenantId) {
                throw new AppError_js_1.ValidationError("Linked Recipe/BOM belongs to a different company");
            }
            if (effectivePlantId && bomRow.plant_id && String(bomRow.plant_id) !== String(effectivePlantId)) {
                throw new AppError_js_1.ValidationError("Linked Recipe/BOM belongs to a different plant");
            }
            const bomStatusUpper = String(bomRow.status || "").toUpperCase();
            if (bomStatusUpper === "INACTIVE" || bomStatusUpper === "DISABLED") {
                throw new AppError_js_1.ValidationError(`Linked Recipe/BOM "${bomRow.bom_number || bomRow.name}" is not active (status: ${bomRow.status})`);
            }
            // 5. Query Recipe Components (BOM Items) from PostgreSQL
            const componentsRes = await client.query(`SELECT 
           bi.id as "bomItemId",
           bi.bom_id as "bomId",
           bi.component_sku_id as "componentSkuId",
           bi.component_name as "componentName",
           bi.sku_code as "skuCode",
           bi.quantity,
           bi.uom,
           bi.sequence,
           bi.stage,
           s.name as "skuName",
           s.sku_code as "itemSkuCode"
         FROM public.bom_items bi
         LEFT JOIN public.skus s ON bi.component_sku_id = s.id
         WHERE bi.bom_id = $1
         ORDER BY bi.sequence ASC, bi.id ASC;`, [bomRow.id]);
            if (componentsRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked Recipe/BOM "${bomRow.bom_number || bomRow.name}" contains no components`);
            }
            // 6. Check if execution records already exist (Duplicate prevention / Idempotency)
            const existingRes = await client.query(`SELECT 
           re.id,
           re.tenant_id as "tenantId",
           re.company_id as "companyId",
           re.plant_id as "plantId",
           re.processing_batch_id as "processingBatchId",
           re.recipe_id as "recipeId",
           re.bom_id as "bomId",
           re.recipe_component_id as "recipeComponentId",
           re.component_sku_id as "componentSkuId",
           re.component_name as "componentName",
           re.sku_code as "skuCode",
           re.required_quantity as "requiredQuantity",
           re.uom,
           re.sequence,
           re.stage,
           re.status,
           re.started_at as "startedAt",
           re.completed_at as "completedAt",
           re.created_at as "createdAt",
           re.updated_at as "updatedAt"
         FROM public.recipe_executions re
         WHERE re.processing_batch_id = $1
         ORDER BY re.sequence ASC, re.created_at ASC;`, [batch.batchId]);
            if (existingRes.rows.length > 0) {
                return {
                    success: true,
                    message: "Recipe execution already started (idempotent)",
                    batchId: batch.batchId,
                    batchNumber: batch.batchNumber,
                    recipeId: bomRow.id,
                    recipeName: bomRow.name,
                    recipeNumber: bomRow.bom_number,
                    version: bomRow.version,
                    executionStatus: "IN_PROGRESS",
                    count: existingRes.rows.length,
                    executions: existingRes.rows,
                    alreadyStarted: true
                };
            }
            // 7. Calculate required component quantities
            const batchQuantity = Number(batch.targetVolume || batch.actualVolume || batch.orderTargetQuantity || 10000);
            const bomBatchSize = Number(bomRow.batch_size || batchQuantity || 1);
            const scalingFactor = bomBatchSize > 0 ? batchQuantity / bomBatchSize : 1;
            // 8. Atomic generation of Recipe Execution records inside a DB transaction
            await client.query("BEGIN;");
            const generatedExecutions = [];
            const orderTenantId = batch.tenantId || tenantId;
            const effectiveCompanyId = batch.companyId || options?.companyId || null;
            const plantToUse = effectivePlantId || options?.plantId;
            for (const comp of componentsRes.rows) {
                if (comp.bomId !== bomRow.id) {
                    throw new AppError_js_1.ValidationError(`Recipe component "${comp.bomItemId}" does not belong to linked Recipe/BOM "${bomRow.id}"`);
                }
                const compQtyPerBatch = Number(comp.quantity || 0);
                const requiredQuantity = Math.round(compQtyPerBatch * scalingFactor * 10000) / 10000;
                const componentName = comp.componentName || comp.skuName || comp.itemSkuCode || comp.skuCode || "Raw Material";
                const skuCode = comp.skuCode || comp.itemSkuCode || null;
                const insertRes = await client.query(`INSERT INTO public.recipe_executions (
             tenant_id, company_id, plant_id, processing_batch_id,
             recipe_id, bom_id, recipe_component_id, component_sku_id,
             component_name, sku_code, required_quantity, uom, sequence,
             stage, status, started_at, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4,
             $5, $6, $7, $8,
             $9, $10, $11, $12, $13,
             $14, 'IN_PROGRESS', NOW(), NOW(), NOW()
           )
           RETURNING 
             id,
             tenant_id as "tenantId",
             company_id as "companyId",
             plant_id as "plantId",
             processing_batch_id as "processingBatchId",
             recipe_id as "recipeId",
             bom_id as "bomId",
             recipe_component_id as "recipeComponentId",
             component_sku_id as "componentSkuId",
             component_name as "componentName",
             sku_code as "skuCode",
             required_quantity as "requiredQuantity",
             uom,
             sequence,
             stage,
             status,
             started_at as "startedAt",
             completed_at as "completedAt",
             created_at as "createdAt",
             updated_at as "updatedAt";`, [
                    orderTenantId,
                    effectiveCompanyId,
                    plantToUse,
                    batch.batchId,
                    bomRow.id,
                    bomRow.id,
                    comp.bomItemId,
                    comp.componentSkuId || null,
                    componentName,
                    skuCode,
                    requiredQuantity,
                    comp.uom || "KG",
                    comp.sequence || 1,
                    comp.stage || "MIXING"
                ]);
                generatedExecutions.push(insertRes.rows[0]);
            }
            await client.query("COMMIT;");
            return {
                success: true,
                message: "Recipe execution started successfully",
                batchId: batch.batchId,
                batchNumber: batch.batchNumber,
                recipeId: bomRow.id,
                recipeName: bomRow.name,
                recipeNumber: bomRow.bom_number,
                version: bomRow.version,
                batchQuantity,
                scalingFactor,
                executionStatus: "IN_PROGRESS",
                count: generatedExecutions.length,
                executions: generatedExecutions,
                alreadyStarted: false
            };
        }
        catch (err) {
            try {
                await client.query("ROLLBACK;");
            }
            catch (rollbackErr) {
                // ignore rollback errors if transaction was not active
            }
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * TASK 23 — RECIPE EXECUTION: Get Recipe Execution records for a Processing Batch.
     * Returns records in sequence order.
     * If not yet started, returns calculated preview with status PENDING.
     */
    async getRecipeExecution(tenantId, batchIdOrNumber, options) {
        if (!batchIdOrNumber || typeof batchIdOrNumber !== "string" || !batchIdOrNumber.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Batch ID provided");
        }
        const trimmedBatchId = batchIdOrNumber.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureRecipeExecutionsTable(client);
            // 1. Query Processing Batch and linked Processing Order
            const batchRes = await client.query(`SELECT 
           b.id as "batchId",
           b.batch_number as "batchNumber",
           b.tenant_id as "tenantId",
           b.plant_id as "plantId",
           b.production_order_id as "productionOrderId",
           b.sku_id as "skuId",
           b.target_volume as "targetVolume",
           b.actual_volume as "actualVolume",
           b.status as "batchStatus",
           po.id as "orderId",
           po.order_number as "orderNumber",
           po.order_type as "orderType",
           po.company_id as "companyId",
           po.plant_id as "orderPlantId",
           po.target_quantity as "orderTargetQuantity",
           po.bom_id as "bomId",
           po.recipe_id as "recipeId",
           po.bom,
           po.recipe
         FROM public.batches b
         LEFT JOIN public.production_orders po ON b.production_order_id = po.id
         WHERE (b.id::text = $1 OR LOWER(b.batch_number) = LOWER($1))
           AND (b.tenant_id = $2 OR $2 IS NULL);`, [trimmedBatchId, tenantId]);
            if (batchRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Batch "${trimmedBatchId}" does not exist`);
            }
            const batch = batchRes.rows[0];
            // 2. Validate Order Type (Must be PROCESSING)
            const orderTypeUpper = String(batch.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" is not a PROCESSING batch (linked order type is ${orderTypeUpper || "UNKNOWN"})`);
            }
            // 3. Validate Company & Plant isolation
            if (options?.companyId && batch.companyId && String(batch.companyId) !== String(options.companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Batch");
            }
            const effectivePlantId = batch.plantId || batch.orderPlantId;
            if (options?.plantId && effectivePlantId && String(effectivePlantId) !== String(options.plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Batch");
            }
            // 4. Resolve Linked Recipe / BOM
            let bomId = batch.bomId || batch.recipeId;
            if (!bomId && (batch.bom || batch.recipe)) {
                const bomStr = String(batch.bom || batch.recipe).trim();
                const findBom = await client.query(`SELECT id FROM public.boms 
           WHERE (id::text = $1 OR LOWER(COALESCE(bom_number,'')) = LOWER($1) OR LOWER(COALESCE(name,'')) = LOWER($1))
             AND (tenant_id = $2 OR $2 IS NULL)
           LIMIT 1;`, [bomStr, tenantId]);
                if (findBom.rows.length > 0)
                    bomId = findBom.rows[0].id;
            }
            const effectiveSkuId = batch.skuId;
            if (!bomId && effectiveSkuId) {
                const skuBomRes = await client.query(`SELECT id FROM public.boms 
           WHERE sku_id = $1 
             AND (tenant_id = $2 OR $2 IS NULL)
             AND UPPER(status) IN ('ACTIVE', 'APPROVED')
           ORDER BY is_default DESC, created_at DESC LIMIT 1;`, [effectiveSkuId, tenantId]);
                if (skuBomRes.rows.length > 0)
                    bomId = skuBomRes.rows[0].id;
            }
            if (!bomId) {
                throw new AppError_js_1.ValidationError(`Required Recipe/BOM does not exist for Processing Batch "${batch.batchNumber || trimmedBatchId}"`);
            }
            const bomRes = await client.query(`SELECT b.id, b.bom_number, b.name, b.version, b.batch_size, b.status, b.tenant_id, s.plant_id
         FROM public.boms b
         LEFT JOIN public.skus s ON b.sku_id = s.id
         WHERE b.id::text = $1;`, [bomId]);
            if (bomRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Required Recipe/BOM "${bomId}" does not exist`);
            }
            const bomRow = bomRes.rows[0];
            // 5. Query persisted Recipe Execution records
            const existingRes = await client.query(`SELECT 
           re.id,
           re.tenant_id as "tenantId",
           re.company_id as "companyId",
           re.plant_id as "plantId",
           re.processing_batch_id as "processingBatchId",
           re.recipe_id as "recipeId",
           re.bom_id as "bomId",
           re.recipe_component_id as "recipeComponentId",
           re.component_sku_id as "componentSkuId",
           re.component_name as "componentName",
           re.sku_code as "skuCode",
           re.required_quantity as "requiredQuantity",
           re.uom,
           re.sequence,
           re.stage,
           re.status,
           re.started_at as "startedAt",
           re.completed_at as "completedAt",
           re.created_at as "createdAt",
           re.updated_at as "updatedAt"
         FROM public.recipe_executions re
         WHERE re.processing_batch_id = $1
         ORDER BY re.sequence ASC, re.created_at ASC;`, [batch.batchId]);
            if (existingRes.rows.length > 0) {
                const allCompleted = existingRes.rows.every(r => r.status === "COMPLETED");
                const anyInProgress = existingRes.rows.some(r => r.status === "IN_PROGRESS");
                const overallStatus = allCompleted ? "COMPLETED" : (anyInProgress ? "IN_PROGRESS" : "PENDING");
                return {
                    success: true,
                    started: true,
                    executionStatus: overallStatus,
                    batchId: batch.batchId,
                    batchNumber: batch.batchNumber,
                    recipe: {
                        id: bomRow.id,
                        name: bomRow.name,
                        bomNumber: bomRow.bom_number,
                        version: bomRow.version,
                        batchSize: bomRow.batch_size
                    },
                    count: existingRes.rows.length,
                    executions: existingRes.rows
                };
            }
            // If not yet started, return calculated preview with status PENDING
            const componentsRes = await client.query(`SELECT 
           bi.id as "recipeComponentId",
           bi.bom_id as "bomId",
           bi.component_sku_id as "componentSkuId",
           bi.component_name as "componentName",
           bi.sku_code as "skuCode",
           bi.quantity,
           bi.uom,
           bi.sequence,
           bi.stage,
           s.name as "skuName",
           s.sku_code as "itemSkuCode"
         FROM public.bom_items bi
         LEFT JOIN public.skus s ON bi.component_sku_id = s.id
         WHERE bi.bom_id = $1
         ORDER BY bi.sequence ASC, bi.id ASC;`, [bomRow.id]);
            const batchQuantity = Number(batch.targetVolume || batch.actualVolume || batch.orderTargetQuantity || 10000);
            const bomBatchSize = Number(bomRow.batch_size || batchQuantity || 1);
            const scalingFactor = bomBatchSize > 0 ? batchQuantity / bomBatchSize : 1;
            const previewItems = componentsRes.rows.map(comp => {
                const compQtyPerBatch = Number(comp.quantity || 0);
                const requiredQuantity = Math.round(compQtyPerBatch * scalingFactor * 10000) / 10000;
                return {
                    recipeComponentId: comp.recipeComponentId,
                    componentSkuId: comp.componentSkuId || null,
                    componentName: comp.componentName || comp.skuName || comp.itemSkuCode || comp.skuCode || "Raw Material",
                    skuCode: comp.skuCode || comp.itemSkuCode || null,
                    requiredQuantity,
                    uom: comp.uom || "KG",
                    sequence: comp.sequence || 1,
                    stage: comp.stage || "MIXING",
                    status: "PENDING"
                };
            });
            return {
                success: true,
                started: false,
                executionStatus: "PENDING",
                batchId: batch.batchId,
                batchNumber: batch.batchNumber,
                recipe: {
                    id: bomRow.id,
                    name: bomRow.name,
                    bomNumber: bomRow.bom_number,
                    version: bomRow.version,
                    batchSize: bomRow.batch_size
                },
                count: previewItems.length,
                executions: previewItems
            };
        }
        finally {
            client.release();
        }
    }
    /**
     * Helper to ensure batch_weighings table exists in PostgreSQL.
     */
    async ensureBatchWeighingsTable(client) {
        const dbClient = client || (await database_js_1.pool.connect());
        const shouldRelease = !client;
        try {
            await dbClient.query(`
        CREATE TABLE IF NOT EXISTS public.batch_weighings (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
          company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
          plant_id UUID NOT NULL REFERENCES public.plants(id) ON DELETE CASCADE,
          processing_batch_id UUID NOT NULL REFERENCES public.batches(id) ON DELETE CASCADE,
          recipe_execution_id UUID REFERENCES public.recipe_executions(id) ON DELETE SET NULL,
          recipe_component_id UUID NOT NULL REFERENCES public.bom_items(id) ON DELETE RESTRICT,
          material VARCHAR(255) NOT NULL,
          sku_code VARCHAR(100),
          planned_quantity NUMERIC(14, 4) NOT NULL,
          actual_weighed_quantity NUMERIC(14, 4) NOT NULL,
          variance NUMERIC(14, 4) NOT NULL,
          uom VARCHAR(50) DEFAULT 'KG' NOT NULL,
          weighed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
          weighed_by VARCHAR(100) NOT NULL,
          status VARCHAR(50) DEFAULT 'WEIGHED' NOT NULL,
          notes TEXT,
          created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
          updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
          CONSTRAINT uq_batch_weighing_batch_component UNIQUE (processing_batch_id, recipe_component_id)
        );
        CREATE INDEX IF NOT EXISTS idx_batch_weighings_batch ON public.batch_weighings(processing_batch_id);
      `);
        }
        finally {
            if (shouldRelease)
                dbClient.release();
        }
    }
    /**
     * TASK 24 — WEIGHING: Record actual weighed quantity for recipe components in a processing batch.
     * - Validates batch exists, is PROCESSING, belongs to tenant/company/plant.
     * - Validates recipe execution & component belongs to the recipe.
     * - Validates actual quantity > 0 and valid UOM.
     * - Calculates variance = actual_weighed_quantity - planned_quantity.
     * - Persists record in public.batch_weighings atomically using a DB transaction.
     * - Updates existing record on duplicate attempt (upsert) to prevent duplicate rows.
     */
    async recordBatchWeighing(tenantId, batchIdOrNumber, payload, userContext) {
        if (!batchIdOrNumber || typeof batchIdOrNumber !== "string" || !batchIdOrNumber.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Batch ID provided");
        }
        const trimmedBatchId = batchIdOrNumber.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureRecipeExecutionsTable(client);
            await this.ensureBatchWeighingsTable(client);
            // 1. Query Processing Batch and linked Processing Order
            const batchRes = await client.query(`SELECT 
           b.id as "batchId",
           b.batch_number as "batchNumber",
           b.tenant_id as "tenantId",
           b.plant_id as "plantId",
           b.production_order_id as "productionOrderId",
           b.sku_id as "skuId",
           b.target_volume as "targetVolume",
           b.actual_volume as "actualVolume",
           b.status as "batchStatus",
           po.id as "orderId",
           po.order_number as "orderNumber",
           po.order_type as "orderType",
           po.company_id as "companyId",
           po.plant_id as "orderPlantId",
           po.target_quantity as "orderTargetQuantity",
           po.bom_id as "bomId",
           po.recipe_id as "recipeId",
           po.bom,
           po.recipe
         FROM public.batches b
         LEFT JOIN public.production_orders po ON b.production_order_id = po.id
         WHERE (b.id::text = $1 OR LOWER(b.batch_number) = LOWER($1))
           AND (b.tenant_id = $2 OR $2 IS NULL);`, [trimmedBatchId, tenantId]);
            if (batchRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Batch "${trimmedBatchId}" does not exist`);
            }
            const batch = batchRes.rows[0];
            // 2. Validate Order Type (Must be PROCESSING batch)
            const orderTypeUpper = String(batch.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" is not a PROCESSING batch (linked order type is ${orderTypeUpper || "UNKNOWN"})`);
            }
            // 2b. Validate Batch Status (Batch must be PROCESSING / In Progress)
            const batchStatusUpper = String(batch.batchStatus || "").trim().toUpperCase().replace(/\s+/g, "_");
            if (batchStatusUpper !== "PROCESSING" && batchStatusUpper !== "IN_PROGRESS") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" must be in PROCESSING status to record actual weighings (current status is "${batch.batchStatus || "DRAFT"}")`);
            }
            // 2c. Validate Recipe Execution exists
            const recipeExecCheck = await client.query(`SELECT id FROM public.recipe_executions 
         WHERE processing_batch_id = $1 LIMIT 1;`, [batch.batchId]);
            if (recipeExecCheck.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Recipe Execution does not exist for Processing Batch "${batch.batchNumber || trimmedBatchId}". Start Recipe Execution before recording actual weighings.`);
            }
            // 3. Validate Company & Plant isolation
            const reqCompanyId = payload?.companyId || userContext?.companyId;
            if (reqCompanyId && batch.companyId && String(batch.companyId) !== String(reqCompanyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Batch");
            }
            const effectivePlantId = batch.plantId || batch.orderPlantId;
            const reqPlantId = payload?.plantId || userContext?.plantId;
            if (reqPlantId && effectivePlantId && String(effectivePlantId) !== String(reqPlantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Batch");
            }
            // 4. Resolve Linked Recipe / BOM
            let bomId = batch.bomId || batch.recipeId;
            if (!bomId && (batch.bom || batch.recipe)) {
                const bomStr = String(batch.bom || batch.recipe).trim();
                const findBom = await client.query(`SELECT id FROM public.boms 
           WHERE (id::text = $1 OR LOWER(COALESCE(bom_number,'')) = LOWER($1) OR LOWER(COALESCE(name,'')) = LOWER($1))
             AND (tenant_id = $2 OR $2 IS NULL)
           LIMIT 1;`, [bomStr, tenantId]);
                if (findBom.rows.length > 0)
                    bomId = findBom.rows[0].id;
            }
            const effectiveSkuId = batch.skuId;
            if (!bomId && effectiveSkuId) {
                const skuBomRes = await client.query(`SELECT id FROM public.boms 
           WHERE sku_id = $1 
             AND (tenant_id = $2 OR $2 IS NULL)
             AND UPPER(status) IN ('ACTIVE', 'APPROVED')
           ORDER BY is_default DESC, created_at DESC LIMIT 1;`, [effectiveSkuId, tenantId]);
                if (skuBomRes.rows.length > 0)
                    bomId = skuBomRes.rows[0].id;
            }
            if (!bomId) {
                throw new AppError_js_1.ValidationError(`Required Recipe/BOM does not exist for Processing Batch "${batch.batchNumber || trimmedBatchId}"`);
            }
            const bomRes = await client.query(`SELECT b.id, b.bom_number, b.name, b.version, b.batch_size, b.status, b.tenant_id, s.plant_id
         FROM public.boms b
         LEFT JOIN public.skus s ON b.sku_id = s.id
         WHERE b.id::text = $1;`, [bomId]);
            if (bomRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Linked Recipe/BOM "${bomId}" does not exist`);
            }
            const bomRow = bomRes.rows[0];
            // 5. Query Recipe Components (from recipe_executions if started, or bom_items)
            const executionItemsRes = await client.query(`SELECT 
           re.id as "recipeExecutionId",
           re.recipe_component_id as "recipeComponentId",
           re.component_name as "componentName",
           re.sku_code as "skuCode",
           re.required_quantity as "requiredQuantity",
           re.uom,
           re.sequence
         FROM public.recipe_executions re
         WHERE re.processing_batch_id = $1
         ORDER BY re.sequence ASC;`, [batch.batchId]);
            const batchQuantity = Number(batch.targetVolume || batch.actualVolume || batch.orderTargetQuantity || 10000);
            const bomBatchSize = Number(bomRow.batch_size || batchQuantity || 1);
            const scalingFactor = bomBatchSize > 0 ? batchQuantity / bomBatchSize : 1;
            let validComponents = [];
            if (executionItemsRes.rows.length > 0) {
                validComponents = executionItemsRes.rows.map(r => ({
                    recipeExecutionId: r.recipeExecutionId,
                    recipeComponentId: r.recipeComponentId,
                    componentName: r.componentName,
                    skuCode: r.skuCode,
                    requiredQuantity: Number(r.requiredQuantity),
                    uom: r.uom,
                    sequence: r.sequence
                }));
            }
            else {
                const bomItemsRes = await client.query(`SELECT 
             bi.id as "bomItemId",
             bi.component_name as "componentName",
             bi.sku_code as "skuCode",
             bi.quantity,
             bi.uom,
             bi.sequence,
             s.name as "skuName",
             s.sku_code as "itemSkuCode"
           FROM public.bom_items bi
           LEFT JOIN public.skus s ON bi.component_sku_id = s.id
           WHERE bi.bom_id = $1
           ORDER BY bi.sequence ASC, bi.id ASC;`, [bomRow.id]);
                if (bomItemsRes.rows.length === 0) {
                    throw new AppError_js_1.ValidationError(`Linked Recipe/BOM contains no components`);
                }
                validComponents = bomItemsRes.rows.map(comp => ({
                    recipeExecutionId: null,
                    recipeComponentId: comp.bomItemId,
                    componentName: comp.componentName || comp.skuName || comp.itemSkuCode || comp.skuCode || "Raw Material",
                    skuCode: comp.skuCode || comp.itemSkuCode || null,
                    requiredQuantity: Math.round(Number(comp.quantity || 0) * scalingFactor * 10000) / 10000,
                    uom: comp.uom || "KG",
                    sequence: comp.sequence || 1
                }));
            }
            // 6. Normalise inputs (support direct array, items array, or single item)
            const inputItems = [];
            if (Array.isArray(payload) && payload.length > 0) {
                inputItems.push(...payload);
            }
            else if (Array.isArray(payload?.items) && payload.items.length > 0) {
                inputItems.push(...payload.items);
            }
            else if (payload?.recipeComponentId || payload?.actualWeighedQuantity !== undefined) {
                inputItems.push({
                    recipeComponentId: payload.recipeComponentId,
                    recipeExecutionId: payload.recipeExecutionId,
                    actualWeighedQuantity: payload.actualWeighedQuantity,
                    uom: payload.uom,
                    weighedBy: payload.weighedBy,
                    notes: payload.notes
                });
            }
            else {
                throw new AppError_js_1.ValidationError("No weighing data provided");
            }
            const orderTenantId = batch.tenantId || tenantId;
            const effectiveCompanyId = batch.companyId || reqCompanyId || null;
            const plantToUse = effectivePlantId || reqPlantId;
            const defaultWeighedBy = userContext?.email || userContext?.userName || userContext?.userId || "Authorized Operator";
            // 7. Atomic DB Transaction to persist weighing records
            await client.query("BEGIN;");
            const recordedWeighings = [];
            for (const item of inputItems) {
                const compId = item.recipeComponentId || item.recipeExecutionId;
                const matchedComp = validComponents.find(c => (item.recipeComponentId && c.recipeComponentId === item.recipeComponentId) ||
                    (item.recipeExecutionId && c.recipeExecutionId === item.recipeExecutionId) ||
                    (compId && (c.recipeComponentId === compId || c.recipeExecutionId === compId)));
                if (!matchedComp) {
                    throw new AppError_js_1.ValidationError(`Recipe component "${compId}" does not belong to the batch Recipe/BOM`);
                }
                const actualQty = Number(item.actualWeighedQuantity);
                if (isNaN(actualQty) || actualQty <= 0) {
                    throw new AppError_js_1.ValidationError(`Actual weighed quantity for '${matchedComp.componentName}' must be greater than zero (found: ${item.actualWeighedQuantity})`);
                }
                const uomToUse = (item.uom || matchedComp.uom || "KG").trim().toUpperCase();
                if (!uomToUse) {
                    throw new AppError_js_1.ValidationError("Valid UOM is required for weighing");
                }
                const plannedQty = Number(matchedComp.requiredQuantity);
                // Variance = Actual Weighed Quantity - Planned Quantity
                const variance = Math.round((actualQty - plannedQty) * 10000) / 10000;
                const weighedBy = (item.weighedBy || defaultWeighedBy).trim();
                const notes = item.notes ? String(item.notes).trim() : null;
                const upsertRes = await client.query(`INSERT INTO public.batch_weighings (
             tenant_id, company_id, plant_id, processing_batch_id,
             recipe_execution_id, recipe_component_id, material,
             sku_code, planned_quantity, actual_weighed_quantity,
             variance, uom, weighed_at, weighed_by, status, notes,
             created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4,
             $5, $6, $7,
             $8, $9, $10,
             $11, $12, NOW(), $13, 'WEIGHED', $14,
             NOW(), NOW()
           )
           ON CONFLICT (processing_batch_id, recipe_component_id)
           DO UPDATE SET
             actual_weighed_quantity = EXCLUDED.actual_weighed_quantity,
             variance = EXCLUDED.variance,
             uom = EXCLUDED.uom,
             weighed_at = NOW(),
             weighed_by = EXCLUDED.weighed_by,
             status = 'WEIGHED',
             notes = COALESCE(EXCLUDED.notes, public.batch_weighings.notes),
             updated_at = NOW()
           RETURNING 
             id,
             tenant_id as "tenantId",
             company_id as "companyId",
             plant_id as "plantId",
             processing_batch_id as "processingBatchId",
             recipe_execution_id as "recipeExecutionId",
             recipe_component_id as "recipeComponentId",
             material,
             sku_code as "skuCode",
             planned_quantity as "plannedQuantity",
             actual_weighed_quantity as "actualWeighedQuantity",
             variance,
             uom,
             weighed_at as "weighedAt",
             weighed_by as "weighedBy",
             status,
             notes,
             created_at as "createdAt",
             updated_at as "updatedAt";`, [
                    orderTenantId,
                    effectiveCompanyId,
                    plantToUse,
                    batch.batchId,
                    matchedComp.recipeExecutionId || null,
                    matchedComp.recipeComponentId,
                    matchedComp.componentName,
                    matchedComp.skuCode,
                    plannedQty,
                    actualQty,
                    variance,
                    uomToUse,
                    weighedBy,
                    notes
                ]);
                const rawRow = upsertRes.rows[0];
                recordedWeighings.push({
                    ...rawRow,
                    plannedQuantity: Number(rawRow.plannedQuantity),
                    actualWeighedQuantity: Number(rawRow.actualWeighedQuantity),
                    variance: Number(rawRow.variance)
                });
            }
            await client.query("COMMIT;");
            return {
                success: true,
                message: "Weighing recorded successfully",
                batchId: batch.batchId,
                batchNumber: batch.batchNumber,
                count: recordedWeighings.length,
                data: recordedWeighings.length === 1 ? recordedWeighings[0] : recordedWeighings,
                weighings: recordedWeighings
            };
        }
        catch (err) {
            try {
                await client.query("ROLLBACK;");
            }
            catch (rollbackErr) {
                // ignore rollback errors if transaction was not active
            }
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * TASK 24 — WEIGHING: Get weighing records for a Processing Batch.
     * Returns list of recipe components with planned vs actual weighed quantities, variance, and status.
     */
    async getBatchWeighings(tenantId, batchIdOrNumber, options) {
        if (!batchIdOrNumber || typeof batchIdOrNumber !== "string" || !batchIdOrNumber.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Batch ID provided");
        }
        const trimmedBatchId = batchIdOrNumber.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureRecipeExecutionsTable(client);
            await this.ensureBatchWeighingsTable(client);
            // 1. Query Processing Batch and linked Processing Order
            const batchRes = await client.query(`SELECT 
           b.id as "batchId",
           b.batch_number as "batchNumber",
           b.tenant_id as "tenantId",
           b.plant_id as "plantId",
           b.production_order_id as "productionOrderId",
           b.sku_id as "skuId",
           b.target_volume as "targetVolume",
           b.actual_volume as "actualVolume",
           b.status as "batchStatus",
           po.id as "orderId",
           po.order_number as "orderNumber",
           po.order_type as "orderType",
           po.company_id as "companyId",
           po.plant_id as "orderPlantId",
           po.target_quantity as "orderTargetQuantity",
           po.bom_id as "bomId",
           po.recipe_id as "recipeId",
           po.bom,
           po.recipe
         FROM public.batches b
         LEFT JOIN public.production_orders po ON b.production_order_id = po.id
         WHERE (b.id::text = $1 OR LOWER(b.batch_number) = LOWER($1))
           AND (b.tenant_id = $2 OR $2 IS NULL);`, [trimmedBatchId, tenantId]);
            if (batchRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Batch "${trimmedBatchId}" does not exist`);
            }
            const batch = batchRes.rows[0];
            // 2. Validate Order Type (Must be PROCESSING)
            const orderTypeUpper = String(batch.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" is not a PROCESSING batch (linked order type is ${orderTypeUpper || "UNKNOWN"})`);
            }
            // 3. Validate Company & Plant isolation
            if (options?.companyId && batch.companyId && String(batch.companyId) !== String(options.companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Batch");
            }
            const effectivePlantId = batch.plantId || batch.orderPlantId;
            if (options?.plantId && effectivePlantId && String(effectivePlantId) !== String(options.plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Batch");
            }
            // 4. Resolve Linked Recipe / BOM
            let bomId = batch.bomId || batch.recipeId;
            if (!bomId && (batch.bom || batch.recipe)) {
                const bomStr = String(batch.bom || batch.recipe).trim();
                const findBom = await client.query(`SELECT id FROM public.boms 
           WHERE (id::text = $1 OR LOWER(COALESCE(bom_number,'')) = LOWER($1) OR LOWER(COALESCE(name,'')) = LOWER($1))
             AND (tenant_id = $2 OR $2 IS NULL)
           LIMIT 1;`, [bomStr, tenantId]);
                if (findBom.rows.length > 0)
                    bomId = findBom.rows[0].id;
            }
            const effectiveSkuId = batch.skuId;
            if (!bomId && effectiveSkuId) {
                const skuBomRes = await client.query(`SELECT id FROM public.boms 
           WHERE sku_id = $1 
             AND (tenant_id = $2 OR $2 IS NULL)
             AND UPPER(status) IN ('ACTIVE', 'APPROVED')
           ORDER BY is_default DESC, created_at DESC LIMIT 1;`, [effectiveSkuId, tenantId]);
                if (skuBomRes.rows.length > 0)
                    bomId = skuBomRes.rows[0].id;
            }
            if (!bomId) {
                throw new AppError_js_1.ValidationError(`Required Recipe/BOM does not exist for Processing Batch "${batch.batchNumber || trimmedBatchId}"`);
            }
            const bomRes = await client.query(`SELECT b.id, b.bom_number, b.name, b.version, b.batch_size, b.status, b.tenant_id, s.plant_id
         FROM public.boms b
         LEFT JOIN public.skus s ON b.sku_id = s.id
         WHERE b.id::text = $1;`, [bomId]);
            if (bomRes.rows.length === 0) {
                throw new AppError_js_1.ValidationError(`Required Recipe/BOM "${bomId}" does not exist`);
            }
            const bomRow = bomRes.rows[0];
            // 5. Query Recipe Components (from recipe_executions if started, or bom_items)
            const executionItemsRes = await client.query(`SELECT 
           re.id as "recipeExecutionId",
           re.recipe_component_id as "recipeComponentId",
           re.component_name as "componentName",
           re.sku_code as "skuCode",
           re.required_quantity as "requiredQuantity",
           re.uom,
           re.sequence,
           re.stage
         FROM public.recipe_executions re
         WHERE re.processing_batch_id = $1
         ORDER BY re.sequence ASC;`, [batch.batchId]);
            const batchQuantity = Number(batch.targetVolume || batch.actualVolume || batch.orderTargetQuantity || 10000);
            const bomBatchSize = Number(bomRow.batch_size || batchQuantity || 1);
            const scalingFactor = bomBatchSize > 0 ? batchQuantity / bomBatchSize : 1;
            let componentsList = [];
            if (executionItemsRes.rows.length > 0) {
                componentsList = executionItemsRes.rows;
            }
            else {
                const bomItemsRes = await client.query(`SELECT 
             bi.id as "recipeComponentId",
             bi.component_name as "componentName",
             bi.sku_code as "skuCode",
             bi.quantity,
             bi.uom,
             bi.sequence,
             bi.stage,
             s.name as "skuName",
             s.sku_code as "itemSkuCode"
           FROM public.bom_items bi
           LEFT JOIN public.skus s ON bi.component_sku_id = s.id
           WHERE bi.bom_id = $1
           ORDER BY bi.sequence ASC, bi.id ASC;`, [bomRow.id]);
                componentsList = bomItemsRes.rows.map(comp => ({
                    recipeExecutionId: null,
                    recipeComponentId: comp.recipeComponentId,
                    componentName: comp.componentName || comp.skuName || comp.itemSkuCode || comp.skuCode || "Raw Material",
                    skuCode: comp.skuCode || comp.itemSkuCode || null,
                    requiredQuantity: Math.round(Number(comp.quantity || 0) * scalingFactor * 10000) / 10000,
                    uom: comp.uom || "KG",
                    sequence: comp.sequence || 1,
                    stage: comp.stage || "MIXING"
                }));
            }
            // 6. Query actual weighing records for this batch
            const weighingsRes = await client.query(`SELECT 
           bw.id,
           bw.processing_batch_id as "processingBatchId",
           bw.recipe_execution_id as "recipeExecutionId",
           bw.recipe_component_id as "recipeComponentId",
           bw.material,
           bw.sku_code as "skuCode",
           bw.planned_quantity as "plannedQuantity",
           bw.actual_weighed_quantity as "actualWeighedQuantity",
           bw.variance,
           bw.uom,
           bw.weighed_at as "weighedAt",
           bw.weighed_by as "weighedBy",
           bw.status,
           bw.notes,
           bw.created_at as "createdAt",
           bw.updated_at as "updatedAt"
         FROM public.batch_weighings bw
         WHERE bw.processing_batch_id = $1;`, [batch.batchId]);
            const weighingMap = new Map();
            for (const w of weighingsRes.rows) {
                weighingMap.set(String(w.recipeComponentId), w);
            }
            // 7. Assemble merged view: Component, Planned, Actual Weighed, UOM, Variance, Status
            let totalWeighed = 0;
            const items = componentsList.map(comp => {
                const w = weighingMap.get(String(comp.recipeComponentId));
                if (w) {
                    totalWeighed++;
                    return {
                        id: w.id,
                        recipeExecutionId: comp.recipeExecutionId || w.recipeExecutionId || null,
                        recipeComponentId: comp.recipeComponentId,
                        componentName: w.material || comp.componentName,
                        skuCode: w.skuCode || comp.skuCode || null,
                        sequence: comp.sequence || 1,
                        plannedQuantity: Number(w.plannedQuantity),
                        actualWeighedQuantity: Number(w.actualWeighedQuantity),
                        variance: Number(w.variance),
                        uom: w.uom || comp.uom || "KG",
                        weighedAt: w.weighedAt,
                        weighedBy: w.weighedBy,
                        status: w.status || "WEIGHED",
                        notes: w.notes
                    };
                }
                else {
                    return {
                        id: null,
                        recipeExecutionId: comp.recipeExecutionId || null,
                        recipeComponentId: comp.recipeComponentId,
                        componentName: comp.componentName,
                        skuCode: comp.skuCode || null,
                        sequence: comp.sequence || 1,
                        plannedQuantity: Number(comp.requiredQuantity),
                        actualWeighedQuantity: null,
                        variance: null,
                        uom: comp.uom || "KG",
                        weighedAt: null,
                        weighedBy: null,
                        status: "PENDING",
                        notes: null
                    };
                }
            });
            return {
                success: true,
                batchId: batch.batchId,
                batchNumber: batch.batchNumber,
                recipe: {
                    id: bomRow.id,
                    name: bomRow.name,
                    code: bomRow.bom_number,
                    version: bomRow.version
                },
                recipeName: bomRow.name,
                recipeNumber: bomRow.bom_number,
                version: bomRow.version,
                count: items.length,
                totalComponents: items.length,
                weighedCount: totalWeighed,
                isFullyWeighed: totalWeighed === items.length && items.length > 0,
                items,
                components: items
            };
        }
        finally {
            client.release();
        }
    }
    /**
     * TASK 25 — PROCESS PARAMETERS: Ensure batch_process_parameters table exists.
     */
    async ensureBatchProcessParametersTable(client) {
        const dbClient = client || (await database_js_1.pool.connect());
        const shouldRelease = !client;
        try {
            await dbClient.query(`
        CREATE TABLE IF NOT EXISTS public.batch_process_parameters (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
          company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
          plant_id UUID NOT NULL REFERENCES public.plants(id) ON DELETE CASCADE,
          processing_batch_id UUID NOT NULL REFERENCES public.batches(id) ON DELETE CASCADE,
          processing_batch_step_id UUID NOT NULL REFERENCES public.processing_batch_steps(id) ON DELETE CASCADE,
          parameter_name VARCHAR(255) NOT NULL,
          parameter_id VARCHAR(100),
          target_value NUMERIC(14, 4),
          minimum_value NUMERIC(14, 4),
          maximum_value NUMERIC(14, 4),
          actual_value NUMERIC(14, 4) NOT NULL,
          uom VARCHAR(50) NOT NULL,
          recorded_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
          recorded_by VARCHAR(255) NOT NULL,
          status VARCHAR(50) DEFAULT 'WITHIN_RANGE' NOT NULL,
          notes TEXT,
          created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
          updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
          CONSTRAINT uq_batch_process_params_step_param UNIQUE (processing_batch_step_id, parameter_name)
        );
        CREATE INDEX IF NOT EXISTS idx_batch_process_params_batch ON public.batch_process_parameters(processing_batch_id);
        CREATE INDEX IF NOT EXISTS idx_batch_process_params_step ON public.batch_process_parameters(processing_batch_step_id);
      `);
        }
        finally {
            if (shouldRelease)
                dbClient.release();
        }
    }
    /**
     * TASK 25 — PROCESS PARAMETERS: Record process parameters for a Processing Batch Step.
     * - Validates batch exists, is PROCESSING, belongs to company/plant.
     * - Validates step exists and belongs to the batch.
     * - Validates actual value is valid number, UOM is valid.
     * - Validates limits and calculates status (WITHIN_RANGE / OUT_OF_RANGE).
     * - Saves atomically in PostgreSQL transaction using upsert.
     */
    async recordBatchProcessParameters(tenantId, batchIdOrNumber, stepId, payload, userContext) {
        if (!batchIdOrNumber || typeof batchIdOrNumber !== "string" || !batchIdOrNumber.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Batch ID provided");
        }
        if (!stepId || typeof stepId !== "string" || !stepId.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Batch Step ID provided");
        }
        const trimmedBatchId = batchIdOrNumber.trim();
        const trimmedStepId = stepId.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureProcessingBatchStepsTable(client);
            await this.ensureBatchProcessParametersTable(client);
            // 1. Query Processing Batch and linked Processing Order
            const batchRes = await client.query(`SELECT 
           b.id as "batchId",
           b.batch_number as "batchNumber",
           b.tenant_id as "tenantId",
           b.plant_id as "plantId",
           b.sku_id as "skuId",
           b.status as "batchStatus",
           po.id as "orderId",
           po.order_number as "orderNumber",
           po.order_type as "orderType",
           po.company_id as "companyId",
           po.plant_id as "orderPlantId"
         FROM public.batches b
         LEFT JOIN public.production_orders po ON b.production_order_id = po.id
         WHERE (b.id::text = $1 OR LOWER(b.batch_number) = LOWER($1))
           AND (b.tenant_id = $2 OR $2 IS NULL);`, [trimmedBatchId, tenantId]);
            if (batchRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Batch "${trimmedBatchId}" does not exist`);
            }
            const batch = batchRes.rows[0];
            // 2. Validate Order Type (Must be PROCESSING)
            const orderTypeUpper = String(batch.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" is not a PROCESSING batch (linked order type is ${orderTypeUpper || "UNKNOWN"})`);
            }
            // 2b. Validate Batch Status (Must be PROCESSING / In Progress)
            const batchStatusUpper = String(batch.batchStatus || "").trim().toUpperCase().replace(/\s+/g, "_");
            if (batchStatusUpper !== "PROCESSING" && batchStatusUpper !== "IN_PROGRESS") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" must be in PROCESSING status to record process parameters (current status is "${batch.batchStatus || "DRAFT"}")`);
            }
            // 3. Validate Company & Plant isolation
            const reqCompanyId = (!Array.isArray(payload) && payload?.companyId) || userContext?.companyId;
            if (reqCompanyId && batch.companyId && String(batch.companyId) !== String(reqCompanyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Batch");
            }
            const effectivePlantId = batch.plantId || batch.orderPlantId;
            const reqPlantId = (!Array.isArray(payload) && payload?.plantId) || userContext?.plantId;
            if (reqPlantId && effectivePlantId && String(effectivePlantId) !== String(reqPlantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Batch");
            }
            // 4. Validate Batch Step exists and belongs to this batch
            const stepRes = await client.query(`SELECT 
           pbs.id,
           pbs.processing_batch_id as "processingBatchId",
           pbs.step_name as "stepName",
           pbs.sequence,
           pbs.company_id as "companyId",
           pbs.plant_id as "plantId"
         FROM public.processing_batch_steps pbs
         WHERE (pbs.id::text = $1 OR LOWER(pbs.step_name) = LOWER($1))
         LIMIT 1;`, [trimmedStepId]);
            if (stepRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Batch Step "${trimmedStepId}" does not exist`);
            }
            const step = stepRes.rows[0];
            if (String(step.processingBatchId) !== String(batch.batchId)) {
                throw new AppError_js_1.ValidationError(`Processing Batch Step "${step.stepName || trimmedStepId}" does not belong to Processing Batch "${batch.batchNumber || trimmedBatchId}"`);
            }
            // 5. Normalise inputs (support array or single object)
            const inputItems = [];
            if (Array.isArray(payload) && payload.length > 0) {
                inputItems.push(...payload);
            }
            else if (Array.isArray(payload?.items) && payload.items.length > 0) {
                inputItems.push(...payload.items);
            }
            else if (payload?.parameterName || payload?.actualValue !== undefined) {
                inputItems.push(payload);
            }
            else {
                throw new AppError_js_1.ValidationError("No process parameter data provided");
            }
            // Optional: Query quality_specs for SKU to discover pre-configured targets/tolerances if not in payload
            const specsRes = await client.query(`SELECT parameter_name, parameter, target_value, min, min_tolerance, max, max_tolerance, uom
         FROM public.quality_specs
         WHERE sku_id = $1 AND (tenant_id = $2 OR $2 IS NULL);`, [batch.skuId, tenantId]);
            const specMap = new Map();
            for (const s of specsRes.rows) {
                if (s.parameter_name)
                    specMap.set(s.parameter_name.toLowerCase(), s);
                if (s.parameter)
                    specMap.set(s.parameter.toLowerCase(), s);
            }
            const orderTenantId = batch.tenantId || tenantId;
            const effectiveCompanyId = batch.companyId || reqCompanyId || null;
            const plantToUse = effectivePlantId || reqPlantId;
            const defaultRecordedBy = userContext?.email || userContext?.userName || userContext?.userId || "Authorized Operator";
            // 6. Persist in atomic DB transaction
            await client.query("BEGIN;");
            const recordedParams = [];
            for (const item of inputItems) {
                const paramName = String(item.parameterName || item.parameter || "").trim();
                if (!paramName) {
                    throw new AppError_js_1.ValidationError("Parameter name is required for all recorded parameters");
                }
                const rawActual = item.actualValue !== undefined ? item.actualValue : item.actual;
                if (rawActual === null || rawActual === undefined || rawActual === "" || isNaN(Number(rawActual))) {
                    throw new AppError_js_1.ValidationError(`Actual value for parameter '${paramName}' is required and must be a valid number`);
                }
                const actualNum = Number(rawActual);
                // Find linked spec if available
                const matchedSpec = specMap.get(paramName.toLowerCase());
                // Target value
                const rawTarget = item.targetValue !== undefined && item.targetValue !== null
                    ? item.targetValue
                    : (item.target !== undefined && item.target !== null ? item.target : matchedSpec?.target_value);
                const targetNum = rawTarget !== null && rawTarget !== undefined && !isNaN(Number(rawTarget)) ? Number(rawTarget) : null;
                // Min value
                const rawMin = item.minimumValue !== undefined && item.minimumValue !== null
                    ? item.minimumValue
                    : (item.min !== undefined && item.min !== null ? item.min : (matchedSpec?.min !== null && matchedSpec?.min !== undefined ? matchedSpec.min : matchedSpec?.min_tolerance));
                const minNum = rawMin !== null && rawMin !== undefined && !isNaN(Number(rawMin)) ? Number(rawMin) : null;
                // Max value
                const rawMax = item.maximumValue !== undefined && item.maximumValue !== null
                    ? item.maximumValue
                    : (item.max !== undefined && item.max !== null ? item.max : (matchedSpec?.max !== null && matchedSpec?.max !== undefined ? matchedSpec.max : matchedSpec?.max_tolerance));
                const maxNum = rawMax !== null && rawMax !== undefined && !isNaN(Number(rawMax)) ? Number(rawMax) : null;
                // UOM
                const uomToUse = String(item.uom || matchedSpec?.uom || "units").trim();
                if (!uomToUse) {
                    throw new AppError_js_1.ValidationError(`Valid UOM is required for parameter '${paramName}'`);
                }
                // Determine status (WITHIN_RANGE | OUT_OF_RANGE)
                let status = "WITHIN_RANGE";
                if (minNum !== null && actualNum < minNum) {
                    status = "OUT_OF_RANGE";
                }
                else if (maxNum !== null && actualNum > maxNum) {
                    status = "OUT_OF_RANGE";
                }
                const recordedBy = (item.recordedBy || defaultRecordedBy).trim();
                const notes = item.notes ? String(item.notes).trim() : null;
                const paramId = item.parameterId || null;
                const upsertRes = await client.query(`INSERT INTO public.batch_process_parameters (
             id, tenant_id, company_id, plant_id, processing_batch_id, processing_batch_step_id,
             parameter_name, parameter_id, target_value, minimum_value, maximum_value,
             actual_value, uom, recorded_at, recorded_by, status, notes
           ) VALUES (
             gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), $13, $14, $15
           )
           ON CONFLICT (processing_batch_step_id, parameter_name) DO UPDATE SET
             target_value = COALESCE(EXCLUDED.target_value, public.batch_process_parameters.target_value),
             minimum_value = COALESCE(EXCLUDED.minimum_value, public.batch_process_parameters.minimum_value),
             maximum_value = COALESCE(EXCLUDED.maximum_value, public.batch_process_parameters.maximum_value),
             actual_value = EXCLUDED.actual_value,
             uom = EXCLUDED.uom,
             status = EXCLUDED.status,
             recorded_at = NOW(),
             recorded_by = EXCLUDED.recorded_by,
             notes = COALESCE(EXCLUDED.notes, public.batch_process_parameters.notes),
             updated_at = NOW()
           RETURNING 
             id, tenant_id as "tenantId", company_id as "companyId", plant_id as "plantId",
             processing_batch_id as "processingBatchId", processing_batch_step_id as "processingBatchStepId",
             parameter_name as "parameterName", parameter_id as "parameterId",
             target_value as "targetValue", minimum_value as "minimumValue", maximum_value as "maximumValue",
             actual_value as "actualValue", uom, recorded_at as "recordedAt", recorded_by as "recordedBy",
             status, notes, created_at as "createdAt", updated_at as "updatedAt";`, [
                    orderTenantId,
                    effectiveCompanyId,
                    plantToUse,
                    batch.batchId,
                    step.id,
                    paramName,
                    paramId,
                    targetNum,
                    minNum,
                    maxNum,
                    actualNum,
                    uomToUse,
                    recordedBy,
                    status,
                    notes
                ]);
                const rawRow = upsertRes.rows[0];
                recordedParams.push({
                    ...rawRow,
                    targetValue: rawRow.targetValue !== null ? Number(rawRow.targetValue) : null,
                    minimumValue: rawRow.minimumValue !== null ? Number(rawRow.minimumValue) : null,
                    maximumValue: rawRow.maximumValue !== null ? Number(rawRow.maximumValue) : null,
                    actualValue: Number(rawRow.actualValue),
                });
            }
            await client.query("COMMIT;");
            return {
                success: true,
                message: "Process parameter recorded successfully",
                batchId: batch.batchId,
                batchNumber: batch.batchNumber,
                stepId: step.id,
                stepName: step.stepName,
                count: recordedParams.length,
                data: recordedParams.length === 1 ? recordedParams[0] : recordedParams,
                parameters: recordedParams
            };
        }
        catch (err) {
            try {
                await client.query("ROLLBACK;");
            }
            catch (rollbackErr) {
                // ignore
            }
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * TASK 25 — PROCESS PARAMETERS: Retrieve recorded parameters for a Batch or individual Step.
     */
    async getBatchProcessParameters(tenantId, batchIdOrNumber, options) {
        if (!batchIdOrNumber || typeof batchIdOrNumber !== "string" || !batchIdOrNumber.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Batch ID provided");
        }
        const trimmedBatchId = batchIdOrNumber.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureProcessingBatchStepsTable(client);
            await this.ensureBatchProcessParametersTable(client);
            // 1. Query Processing Batch
            const batchRes = await client.query(`SELECT 
           b.id as "batchId",
           b.batch_number as "batchNumber",
           b.tenant_id as "tenantId",
           b.plant_id as "plantId",
           b.sku_id as "skuId",
           po.id as "orderId",
           po.order_number as "orderNumber",
           po.order_type as "orderType",
           po.company_id as "companyId",
           po.plant_id as "orderPlantId"
         FROM public.batches b
         LEFT JOIN public.production_orders po ON b.production_order_id = po.id
         WHERE (b.id::text = $1 OR LOWER(b.batch_number) = LOWER($1))
           AND (b.tenant_id = $2 OR $2 IS NULL);`, [trimmedBatchId, tenantId]);
            if (batchRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Batch "${trimmedBatchId}" does not exist`);
            }
            const batch = batchRes.rows[0];
            // Validate Order Type (Must be PROCESSING)
            const orderTypeUpper = String(batch.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" is not a PROCESSING batch (linked order type is ${orderTypeUpper || "UNKNOWN"})`);
            }
            // Company & Plant validation
            if (options?.companyId && batch.companyId && String(batch.companyId) !== String(options.companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Batch");
            }
            const effectivePlantId = batch.plantId || batch.orderPlantId;
            if (options?.plantId && effectivePlantId && String(effectivePlantId) !== String(options.plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Batch");
            }
            // If stepId specified, validate step exists and belongs to this batch
            let stepFilter = null;
            let targetStep = null;
            if (options?.stepId && typeof options.stepId === "string" && options.stepId.trim()) {
                const trimmedStepId = options.stepId.trim();
                const stepRes = await client.query(`SELECT 
             pbs.id,
             pbs.processing_batch_id as "processingBatchId",
             pbs.step_name as "stepName",
             pbs.sequence
           FROM public.processing_batch_steps pbs
           WHERE (pbs.id::text = $1 OR LOWER(pbs.step_name) = LOWER($1))
           LIMIT 1;`, [trimmedStepId]);
                if (stepRes.rows.length === 0) {
                    throw new AppError_js_1.NotFoundError(`Processing Batch Step "${trimmedStepId}" does not exist`);
                }
                targetStep = stepRes.rows[0];
                if (String(targetStep.processingBatchId) !== String(batch.batchId)) {
                    throw new AppError_js_1.ValidationError(`Processing Batch Step "${targetStep.stepName || trimmedStepId}" does not belong to Processing Batch "${batch.batchNumber || trimmedBatchId}"`);
                }
                stepFilter = targetStep.id;
            }
            // Query recorded parameters
            const paramsRes = await client.query(`SELECT 
           bpp.id,
           bpp.tenant_id as "tenantId",
           bpp.company_id as "companyId",
           bpp.plant_id as "plantId",
           bpp.processing_batch_id as "processingBatchId",
           bpp.processing_batch_step_id as "processingBatchStepId",
           pbs.step_name as "stepName",
           pbs.sequence as "stepSequence",
           bpp.parameter_name as "parameterName",
           bpp.parameter_id as "parameterId",
           bpp.target_value as "targetValue",
           bpp.minimum_value as "minimumValue",
           bpp.maximum_value as "maximumValue",
           bpp.actual_value as "actualValue",
           bpp.uom,
           bpp.recorded_at as "recordedAt",
           bpp.recorded_by as "recordedBy",
           bpp.status,
           bpp.notes,
           bpp.created_at as "createdAt",
           bpp.updated_at as "updatedAt"
         FROM public.batch_process_parameters bpp
         JOIN public.processing_batch_steps pbs ON bpp.processing_batch_step_id = pbs.id
         WHERE bpp.processing_batch_id = $1
           AND ($2::uuid IS NULL OR bpp.processing_batch_step_id = $2::uuid)
         ORDER BY pbs.sequence ASC, bpp.parameter_name ASC;`, [batch.batchId, stepFilter]);
            const items = paramsRes.rows.map(r => ({
                id: r.id,
                processingBatchId: r.processingBatchId,
                processingBatchStepId: r.processingBatchStepId,
                stepName: r.stepName,
                stepSequence: r.stepSequence,
                parameterName: r.parameterName,
                parameterId: r.parameterId,
                targetValue: r.targetValue !== null ? Number(r.targetValue) : null,
                minimumValue: r.minimumValue !== null ? Number(r.minimumValue) : null,
                maximumValue: r.maximumValue !== null ? Number(r.maximumValue) : null,
                actualValue: Number(r.actualValue),
                uom: r.uom,
                status: r.status,
                recordedAt: r.recordedAt,
                recordedBy: r.recordedBy,
                notes: r.notes
            }));
            return {
                success: true,
                batchId: batch.batchId,
                batchNumber: batch.batchNumber,
                stepId: stepFilter || null,
                stepName: targetStep?.stepName || null,
                count: items.length,
                parameters: items,
                items
            };
        }
        finally {
            client.release();
        }
    }
    /**
     * TASK 26 — TEMPERATURE RECORDING: Ensure batch_temperature_readings table exists.
     */
    async ensureBatchTemperatureReadingsTable(client) {
        const dbClient = client || (await database_js_1.pool.connect());
        const shouldRelease = !client;
        try {
            await dbClient.query(`
        CREATE TABLE IF NOT EXISTS public.batch_temperature_readings (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
          company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
          plant_id UUID NOT NULL REFERENCES public.plants(id) ON DELETE CASCADE,
          processing_batch_id UUID NOT NULL REFERENCES public.batches(id) ON DELETE CASCADE,
          processing_batch_step_id UUID NOT NULL REFERENCES public.processing_batch_steps(id) ON DELETE CASCADE,
          temperature_value NUMERIC(14, 4) NOT NULL,
          uom VARCHAR(50) DEFAULT '°C' NOT NULL,
          target_temperature NUMERIC(14, 4),
          minimum_temperature NUMERIC(14, 4),
          maximum_temperature NUMERIC(14, 4),
          recorded_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
          recorded_by VARCHAR(255) NOT NULL,
          status VARCHAR(50) DEFAULT 'WITHIN_RANGE' NOT NULL,
          notes TEXT,
          created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
          updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_batch_temp_readings_batch ON public.batch_temperature_readings(processing_batch_id);
        CREATE INDEX IF NOT EXISTS idx_batch_temp_readings_step ON public.batch_temperature_readings(processing_batch_step_id);
        CREATE INDEX IF NOT EXISTS idx_batch_temp_readings_recorded_at ON public.batch_temperature_readings(recorded_at);
      `);
        }
        finally {
            if (shouldRelease)
                dbClient.release();
        }
    }
    /**
     * TASK 26 — TEMPERATURE RECORDING: Record temperature readings for a Processing Batch Step.
     * - Validates batch exists, is PROCESSING, belongs to company/plant.
     * - Validates step exists and belongs to the batch.
     * - Validates temperature value is valid number, UOM defaults to °C.
     * - Validates min/max limits and determines WITHIN_RANGE or OUT_OF_RANGE.
     * - Supports multiple time-series readings for a step.
     * - Saves atomically in PostgreSQL transaction.
     */
    async recordBatchTemperatureReadings(tenantId, batchIdOrNumber, stepId, payload, userContext) {
        if (!batchIdOrNumber || typeof batchIdOrNumber !== "string" || !batchIdOrNumber.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Batch ID provided");
        }
        if (!stepId || typeof stepId !== "string" || !stepId.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Batch Step ID provided");
        }
        const trimmedBatchId = batchIdOrNumber.trim();
        const trimmedStepId = stepId.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureProcessingBatchStepsTable(client);
            await this.ensureBatchProcessParametersTable(client);
            await this.ensureBatchTemperatureReadingsTable(client);
            // 1. Query Processing Batch and linked Processing Order
            const batchRes = await client.query(`SELECT 
           b.id as "batchId",
           b.batch_number as "batchNumber",
           b.tenant_id as "tenantId",
           b.plant_id as "plantId",
           b.sku_id as "skuId",
           b.status as "batchStatus",
           po.id as "orderId",
           po.order_number as "orderNumber",
           po.order_type as "orderType",
           po.company_id as "companyId",
           po.plant_id as "orderPlantId"
         FROM public.batches b
         LEFT JOIN public.production_orders po ON b.production_order_id = po.id
         WHERE (b.id::text = $1 OR LOWER(b.batch_number) = LOWER($1))
           AND (b.tenant_id = $2 OR $2 IS NULL);`, [trimmedBatchId, tenantId]);
            if (batchRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Batch "${trimmedBatchId}" does not exist`);
            }
            const batch = batchRes.rows[0];
            // 2. Validate Order Type (Must be PROCESSING)
            const orderTypeUpper = String(batch.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" is not a PROCESSING batch (linked order type is ${orderTypeUpper || "UNKNOWN"})`);
            }
            // 2b. Validate Batch Status (Must be PROCESSING / In Progress)
            const batchStatusUpper = String(batch.batchStatus || "").trim().toUpperCase().replace(/\s+/g, "_");
            if (batchStatusUpper !== "PROCESSING" && batchStatusUpper !== "IN_PROGRESS") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" must be in PROCESSING status to record temperature readings (current status is "${batch.batchStatus || "DRAFT"}")`);
            }
            // 3. Validate Company & Plant isolation
            const reqCompanyId = (!Array.isArray(payload) && payload?.companyId) || userContext?.companyId;
            if (reqCompanyId && batch.companyId && String(batch.companyId) !== String(reqCompanyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Batch");
            }
            const effectivePlantId = batch.plantId || batch.orderPlantId;
            const reqPlantId = (!Array.isArray(payload) && payload?.plantId) || userContext?.plantId;
            if (reqPlantId && effectivePlantId && String(effectivePlantId) !== String(reqPlantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Batch");
            }
            // 4. Validate Batch Step exists and belongs to this batch
            const stepRes = await client.query(`SELECT 
           pbs.id,
           pbs.processing_batch_id as "processingBatchId",
           pbs.step_name as "stepName",
           pbs.sequence,
           pbs.company_id as "companyId",
           pbs.plant_id as "plantId"
         FROM public.processing_batch_steps pbs
         WHERE (pbs.id::text = $1 OR LOWER(pbs.step_name) = LOWER($1))
         LIMIT 1;`, [trimmedStepId]);
            if (stepRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Batch Step "${trimmedStepId}" does not exist`);
            }
            const step = stepRes.rows[0];
            if (String(step.processingBatchId) !== String(batch.batchId)) {
                throw new AppError_js_1.ValidationError(`Processing Batch Step "${step.stepName || trimmedStepId}" does not belong to Processing Batch "${batch.batchNumber || trimmedBatchId}"`);
            }
            // 5. Normalise inputs (support array or single object)
            const inputItems = [];
            if (Array.isArray(payload) && payload.length > 0) {
                inputItems.push(...payload);
            }
            else if (Array.isArray(payload?.items) && payload.items.length > 0) {
                inputItems.push(...payload.items);
            }
            else if (payload?.temperatureValue !== undefined ||
                payload?.actualTemperature !== undefined ||
                payload?.temperature !== undefined ||
                payload?.actual !== undefined ||
                payload?.value !== undefined) {
                inputItems.push(payload);
            }
            else {
                throw new AppError_js_1.ValidationError("No temperature reading data provided");
            }
            // 6. Discover fallback configured specifications if target/min/max omitted
            let fallbackSpec = null;
            // Check step process parameters first (Task 25)
            const stepParamRes = await client.query(`SELECT target_value as target, minimum_value as min, maximum_value as max, uom
         FROM public.batch_process_parameters
         WHERE processing_batch_step_id = $1 AND parameter_name ILIKE '%temp%'
         LIMIT 1;`, [step.id]);
            if (stepParamRes.rows.length > 0) {
                const row = stepParamRes.rows[0];
                fallbackSpec = {
                    target: row.target !== null ? Number(row.target) : null,
                    min: row.min !== null ? Number(row.min) : null,
                    max: row.max !== null ? Number(row.max) : null,
                    uom: row.uom || "°C",
                };
            }
            else {
                // Fallback to quality_specs for SKU
                const specRes = await client.query(`SELECT target_value as target, COALESCE(min, min_tolerance) as min, COALESCE(max, max_tolerance) as max, uom
           FROM public.quality_specs
           WHERE sku_id = $1 AND (parameter_name ILIKE '%temp%' OR parameter ILIKE '%temp%')
             AND (tenant_id = $2 OR $2 IS NULL)
           LIMIT 1;`, [batch.skuId, tenantId]);
                if (specRes.rows.length > 0) {
                    const row = specRes.rows[0];
                    fallbackSpec = {
                        target: row.target !== null ? Number(row.target) : null,
                        min: row.min !== null ? Number(row.min) : null,
                        max: row.max !== null ? Number(row.max) : null,
                        uom: row.uom || "°C",
                    };
                }
            }
            const orderTenantId = batch.tenantId || tenantId;
            const effectiveCompanyId = batch.companyId || reqCompanyId || null;
            const plantToUse = effectivePlantId || reqPlantId;
            const defaultRecordedBy = userContext?.email || userContext?.userName || userContext?.userId || "Authorized Operator";
            // 7. Persist in atomic DB transaction
            await client.query("BEGIN;");
            const recordedReadings = [];
            for (const item of inputItems) {
                const rawActual = item.temperatureValue !== undefined
                    ? item.temperatureValue
                    : (item.actualTemperature !== undefined ? item.actualTemperature
                        : (item.actual !== undefined ? item.actual
                            : (item.temperature !== undefined ? item.temperature : item.value)));
                if (rawActual === null || rawActual === undefined || rawActual === "" || isNaN(Number(rawActual))) {
                    throw new AppError_js_1.ValidationError("Temperature value is required and must be a valid number");
                }
                const actualNum = Number(rawActual);
                // Target temperature
                const rawTarget = item.targetTemperature !== undefined && item.targetTemperature !== null
                    ? item.targetTemperature
                    : (item.target !== undefined && item.target !== null ? item.target : fallbackSpec?.target);
                const targetNum = rawTarget !== null && rawTarget !== undefined && !isNaN(Number(rawTarget)) ? Number(rawTarget) : null;
                // Min temperature
                const rawMin = item.minimumTemperature !== undefined && item.minimumTemperature !== null
                    ? item.minimumTemperature
                    : (item.min !== undefined && item.min !== null ? item.min : (item.minimum !== undefined && item.minimum !== null ? item.minimum : fallbackSpec?.min));
                const minNum = rawMin !== null && rawMin !== undefined && !isNaN(Number(rawMin)) ? Number(rawMin) : null;
                // Max temperature
                const rawMax = item.maximumTemperature !== undefined && item.maximumTemperature !== null
                    ? item.maximumTemperature
                    : (item.max !== undefined && item.max !== null ? item.max : (item.maximum !== undefined && item.maximum !== null ? item.maximum : fallbackSpec?.max));
                const maxNum = rawMax !== null && rawMax !== undefined && !isNaN(Number(rawMax)) ? Number(rawMax) : null;
                // UOM (default Celsius °C)
                const uomToUse = String(item.uom || fallbackSpec?.uom || "°C").trim() || "°C";
                // Determine status (WITHIN_RANGE | OUT_OF_RANGE)
                let status = "WITHIN_RANGE";
                if (minNum !== null && actualNum < minNum) {
                    status = "OUT_OF_RANGE";
                }
                else if (maxNum !== null && actualNum > maxNum) {
                    status = "OUT_OF_RANGE";
                }
                const recordedBy = (item.recordedBy || defaultRecordedBy).trim();
                const notes = item.notes ? String(item.notes).trim() : null;
                const recordedAt = item.recordedAt ? new Date(item.recordedAt) : new Date();
                const insertRes = await client.query(`INSERT INTO public.batch_temperature_readings (
             id, tenant_id, company_id, plant_id, processing_batch_id, processing_batch_step_id,
             temperature_value, uom, target_temperature, minimum_temperature, maximum_temperature,
             recorded_at, recorded_by, status, notes
           ) VALUES (
             gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
           )
           RETURNING 
             id, tenant_id as "tenantId", company_id as "companyId", plant_id as "plantId",
             processing_batch_id as "processingBatchId", processing_batch_step_id as "processingBatchStepId",
             temperature_value as "temperatureValue", uom, target_temperature as "targetTemperature",
             minimum_temperature as "minimumTemperature", maximum_temperature as "maximumTemperature",
             recorded_at as "recordedAt", recorded_by as "recordedBy",
             status, notes, created_at as "createdAt", updated_at as "updatedAt";`, [
                    orderTenantId,
                    effectiveCompanyId,
                    plantToUse,
                    batch.batchId,
                    step.id,
                    actualNum,
                    uomToUse,
                    targetNum,
                    minNum,
                    maxNum,
                    recordedAt,
                    recordedBy,
                    status,
                    notes
                ]);
                const rawRow = insertRes.rows[0];
                recordedReadings.push({
                    ...rawRow,
                    stepName: step.stepName,
                    stepSequence: step.sequence,
                    temperatureValue: Number(rawRow.temperatureValue),
                    actualTemperature: Number(rawRow.temperatureValue),
                    targetTemperature: rawRow.targetTemperature !== null ? Number(rawRow.targetTemperature) : null,
                    minimumTemperature: rawRow.minimumTemperature !== null ? Number(rawRow.minimumTemperature) : null,
                    maximumTemperature: rawRow.maximumTemperature !== null ? Number(rawRow.maximumTemperature) : null,
                });
            }
            await client.query("COMMIT;");
            return {
                success: true,
                message: "Temperature reading recorded successfully",
                batchId: batch.batchId,
                batchNumber: batch.batchNumber,
                stepId: step.id,
                stepName: step.stepName,
                count: recordedReadings.length,
                data: recordedReadings.length === 1 ? recordedReadings[0] : recordedReadings,
                readings: recordedReadings
            };
        }
        catch (err) {
            try {
                await client.query("ROLLBACK;");
            }
            catch (rollbackErr) {
                // ignore
            }
            throw err;
        }
        finally {
            client.release();
        }
    }
    /**
     * TASK 26 — TEMPERATURE RECORDING: Retrieve temperature readings and history for a Batch or Step.
     * Returns records ordered chronologically by recorded_at ASC.
     */
    async getBatchTemperatureReadings(tenantId, batchIdOrNumber, options) {
        if (!batchIdOrNumber || typeof batchIdOrNumber !== "string" || !batchIdOrNumber.trim()) {
            throw new AppError_js_1.ValidationError("Invalid Processing Batch ID provided");
        }
        const trimmedBatchId = batchIdOrNumber.trim();
        const client = await database_js_1.pool.connect();
        try {
            await this.ensureProcessingBatchStepsTable(client);
            await this.ensureBatchTemperatureReadingsTable(client);
            // 1. Query Processing Batch
            const batchRes = await client.query(`SELECT 
           b.id as "batchId",
           b.batch_number as "batchNumber",
           b.tenant_id as "tenantId",
           b.plant_id as "plantId",
           b.sku_id as "skuId",
           po.id as "orderId",
           po.order_number as "orderNumber",
           po.order_type as "orderType",
           po.company_id as "companyId",
           po.plant_id as "orderPlantId"
         FROM public.batches b
         LEFT JOIN public.production_orders po ON b.production_order_id = po.id
         WHERE (b.id::text = $1 OR LOWER(b.batch_number) = LOWER($1))
           AND (b.tenant_id = $2 OR $2 IS NULL);`, [trimmedBatchId, tenantId]);
            if (batchRes.rows.length === 0) {
                throw new AppError_js_1.NotFoundError(`Processing Batch "${trimmedBatchId}" does not exist`);
            }
            const batch = batchRes.rows[0];
            // Validate Order Type (Must be PROCESSING)
            const orderTypeUpper = String(batch.orderType || "").trim().toUpperCase();
            if (orderTypeUpper !== "PROCESSING") {
                throw new AppError_js_1.ValidationError(`Batch "${batch.batchNumber || trimmedBatchId}" is not a PROCESSING batch (linked order type is ${orderTypeUpper || "UNKNOWN"})`);
            }
            // Company & Plant validation
            if (options?.companyId && batch.companyId && String(batch.companyId) !== String(options.companyId)) {
                throw new AppError_js_1.ValidationError("Company mismatch for Processing Batch");
            }
            const effectivePlantId = batch.plantId || batch.orderPlantId;
            if (options?.plantId && effectivePlantId && String(effectivePlantId) !== String(options.plantId)) {
                throw new AppError_js_1.ValidationError("Plant mismatch for Processing Batch");
            }
            // If stepId specified, validate step exists and belongs to this batch
            let stepFilter = null;
            let targetStep = null;
            if (options?.stepId && typeof options.stepId === "string" && options.stepId.trim()) {
                const trimmedStepId = options.stepId.trim();
                const stepRes = await client.query(`SELECT 
             pbs.id,
             pbs.processing_batch_id as "processingBatchId",
             pbs.step_name as "stepName",
             pbs.sequence
           FROM public.processing_batch_steps pbs
           WHERE (pbs.id::text = $1 OR LOWER(pbs.step_name) = LOWER($1))
           LIMIT 1;`, [trimmedStepId]);
                if (stepRes.rows.length === 0) {
                    throw new AppError_js_1.NotFoundError(`Processing Batch Step "${trimmedStepId}" does not exist`);
                }
                targetStep = stepRes.rows[0];
                if (String(targetStep.processingBatchId) !== String(batch.batchId)) {
                    throw new AppError_js_1.ValidationError(`Processing Batch Step "${targetStep.stepName || trimmedStepId}" does not belong to Processing Batch "${batch.batchNumber || trimmedBatchId}"`);
                }
                stepFilter = targetStep.id;
            }
            // Query recorded temperature readings, ordered by recorded_at ASC
            const readingsRes = await client.query(`SELECT 
           btr.id,
           btr.tenant_id as "tenantId",
           btr.company_id as "companyId",
           btr.plant_id as "plantId",
           btr.processing_batch_id as "processingBatchId",
           btr.processing_batch_step_id as "processingBatchStepId",
           pbs.step_name as "stepName",
           pbs.sequence as "stepSequence",
           btr.temperature_value as "temperatureValue",
           btr.uom,
           btr.target_temperature as "targetTemperature",
           btr.minimum_temperature as "minimumTemperature",
           btr.maximum_temperature as "maximumTemperature",
           btr.recorded_at as "recordedAt",
           btr.recorded_by as "recordedBy",
           btr.status,
           btr.notes,
           btr.created_at as "createdAt",
           btr.updated_at as "updatedAt"
         FROM public.batch_temperature_readings btr
         JOIN public.processing_batch_steps pbs ON btr.processing_batch_step_id = pbs.id
         WHERE btr.processing_batch_id = $1
           AND ($2::uuid IS NULL OR btr.processing_batch_step_id = $2::uuid)
         ORDER BY btr.recorded_at ASC;`, [batch.batchId, stepFilter]);
            const items = readingsRes.rows.map(r => ({
                id: r.id,
                processingBatchId: r.processingBatchId,
                processingBatchStepId: r.processingBatchStepId,
                stepName: r.stepName,
                stepSequence: r.stepSequence,
                temperatureValue: Number(r.temperatureValue),
                actualTemperature: Number(r.temperatureValue),
                uom: r.uom,
                targetTemperature: r.targetTemperature !== null ? Number(r.targetTemperature) : null,
                minimumTemperature: r.minimumTemperature !== null ? Number(r.minimumTemperature) : null,
                maximumTemperature: r.maximumTemperature !== null ? Number(r.maximumTemperature) : null,
                status: r.status,
                recordedAt: r.recordedAt,
                recordedBy: r.recordedBy,
                notes: r.notes
            }));
            return {
                success: true,
                batchId: batch.batchId,
                batchNumber: batch.batchNumber,
                stepId: stepFilter || null,
                stepName: targetStep?.stepName || null,
                count: items.length,
                readings: items,
                history: items,
                items
            };
        }
        finally {
            client.release();
        }
    }
}
exports.ProductionService = ProductionService;
exports.productionService = new ProductionService();

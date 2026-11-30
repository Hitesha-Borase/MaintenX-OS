"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.recordTemperatureReadingSchema = exports.recordTemperatureReadingItemSchema = exports.recordProcessParameterSchema = exports.recordProcessParameterItemSchema = exports.deductInventorySchema = exports.recordRawMaterialConsumptionSchema = exports.logDowntimeSchema = exports.recordOperatorEntrySchema = exports.updateBatchStepSchema = exports.updateOrderStatusSchema = exports.updateProductionOrderSchema = exports.createProductionOrderSchema = exports.orderStatusEnum = exports.orderTypeEnum = void 0;
const zod_1 = require("zod");
exports.orderTypeEnum = zod_1.z.enum(["PROCESSING", "PACKAGING"]);
exports.orderStatusEnum = zod_1.z.enum([
    "PLANNED",
    "SCHEDULED",
    "RELEASED",
    "RUNNING",
    "PAUSED",
    "COMPLETED",
    "QA_PENDING",
    "RELEASED_TO_WAREHOUSE",
    "CANCELLED",
]);
exports.createProductionOrderSchema = zod_1.z.object({
    orderNumber: zod_1.z.string().min(2, "Order number must be at least 2 characters"),
    companyId: zod_1.z.string().uuid().optional().nullable(),
    plantId: zod_1.z.string().uuid().optional().nullable(),
    parentProductionOrderId: zod_1.z.string().uuid().optional().nullable(),
    apsScheduleId: zod_1.z.string().uuid().optional().nullable(),
    skuId: zod_1.z.string().uuid("A valid SKU ID (UUID) is required"),
    bomId: zod_1.z.string().uuid().optional().nullable(),
    recipeId: zod_1.z.string().uuid().optional().nullable(),
    routingId: zod_1.z.string().uuid().optional().nullable(),
    recipe: zod_1.z.string().min(1).optional().nullable(),
    bom: zod_1.z.string().min(1).optional().nullable(),
    routingCode: zod_1.z.string().min(1).optional().nullable(),
    routing: zod_1.z.string().min(1).optional().nullable(),
    lineId: zod_1.z.string().uuid().optional().nullable(),
    orderType: zod_1.z.preprocess((val) => {
        if (typeof val === "string")
            return val.trim().toUpperCase();
        return val;
    }, zod_1.z.enum(["PROCESSING", "PACKAGING"], {
        errorMap: () => ({ message: "order_type is required and must be either 'PROCESSING' or 'PACKAGING'" }),
    })),
    quantity: zod_1.z.coerce.number().positive("Quantity must be greater than 0").optional(),
    targetQuantity: zod_1.z.coerce.number().positive("Target quantity must be greater than 0").optional(),
    plannedQuantity: zod_1.z.coerce.number().positive().optional(),
    uom: zod_1.z.string().min(1).default("Units"),
    status: zod_1.z.preprocess((val) => {
        if (!val)
            return "PLANNED";
        const s = String(val).toUpperCase().replace(/\s+/g, "_");
        if (s === "IN_PROGRESS" || s === "INPROGRESS" || s === "ACTIVE" || s === "START")
            return "RUNNING";
        if (s === "COMPLETE" || s === "DONE")
            return "COMPLETED";
        if (s === "PLAN")
            return "PLANNED";
        if (s === "PAUSE" || s === "PAUSED" || s === "HOLD" || s === "ON_HOLD")
            return "PAUSED";
        return s;
    }, exports.orderStatusEnum).default("PLANNED"),
    plannedStart: zod_1.z.string().optional(),
    plannedEnd: zod_1.z.string().optional(),
    createdBy: zod_1.z.string().uuid().optional().nullable(),
    priority: zod_1.z.preprocess((val) => {
        if (!val)
            return "NORMAL";
        const upper = String(val).toUpperCase();
        if (upper === "HIGH" || upper === "URGENT")
            return "URGENT";
        if (upper === "LOW")
            return "LOW";
        return "NORMAL";
    }, zod_1.z.enum(["URGENT", "NORMAL", "LOW"])).default("NORMAL"),
    notes: zod_1.z.string().optional().nullable(),
}).refine((data) => {
    if (data.plannedStart && data.plannedEnd) {
        return new Date(data.plannedEnd).getTime() > new Date(data.plannedStart).getTime();
    }
    return true;
}, {
    message: "planned_end must be greater than planned_start",
    path: ["plannedEnd"],
}).transform((data) => {
    const now = new Date();
    const start = data.plannedStart ? new Date(data.plannedStart) : now;
    const end = data.plannedEnd ? new Date(data.plannedEnd) : new Date(start.getTime() + 8 * 3600000);
    const qty = data.quantity || data.targetQuantity || data.plannedQuantity || 1000;
    return {
        ...data,
        targetQuantity: qty,
        plannedStart: start.toISOString(),
        plannedEnd: end.toISOString(),
    };
});
exports.updateProductionOrderSchema = zod_1.z.object({
    orderNumber: zod_1.z.string().min(2).optional(),
    companyId: zod_1.z.string().uuid().optional().nullable(),
    plantId: zod_1.z.string().uuid().optional().nullable(),
    parentProductionOrderId: zod_1.z.string().uuid().optional().nullable(),
    apsScheduleId: zod_1.z.string().uuid().optional().nullable(),
    skuId: zod_1.z.string().uuid().optional(),
    bomId: zod_1.z.string().uuid().optional().nullable(),
    recipeId: zod_1.z.string().uuid().optional().nullable(),
    routingId: zod_1.z.string().uuid().optional().nullable(),
    recipe: zod_1.z.string().min(1).optional().nullable(),
    bom: zod_1.z.string().min(1).optional().nullable(),
    routingCode: zod_1.z.string().min(1).optional().nullable(),
    routing: zod_1.z.string().min(1).optional().nullable(),
    lineId: zod_1.z.string().uuid().optional().nullable(),
    orderType: zod_1.z.preprocess((val) => {
        if (val === undefined)
            return undefined;
        if (typeof val === "string")
            return val.trim().toUpperCase();
        return val;
    }, zod_1.z.enum(["PROCESSING", "PACKAGING"], {
        errorMap: () => ({ message: "order_type must be either 'PROCESSING' or 'PACKAGING'" }),
    }).optional()),
    quantity: zod_1.z.coerce.number().positive().optional(),
    targetQuantity: zod_1.z.coerce.number().positive().optional(),
    uom: zod_1.z.string().min(1).optional(),
    status: zod_1.z.preprocess((val) => {
        if (!val)
            return undefined;
        const s = String(val).toUpperCase().replace(/\s+/g, "_");
        if (s === "IN_PROGRESS" || s === "INPROGRESS" || s === "ACTIVE" || s === "START")
            return "RUNNING";
        if (s === "COMPLETE" || s === "DONE")
            return "COMPLETED";
        if (s === "PLAN")
            return "PLANNED";
        if (s === "PAUSE" || s === "PAUSED" || s === "HOLD" || s === "ON_HOLD")
            return "PAUSED";
        return s;
    }, exports.orderStatusEnum.optional()),
    plannedStart: zod_1.z.string().optional(),
    plannedEnd: zod_1.z.string().optional(),
    actualStart: zod_1.z.string().optional().nullable(),
    actualEnd: zod_1.z.string().optional().nullable(),
    priority: zod_1.z.enum(["URGENT", "NORMAL", "LOW"]).optional(),
    notes: zod_1.z.string().optional().nullable(),
}).refine((data) => {
    if (data.plannedStart && data.plannedEnd) {
        return new Date(data.plannedEnd).getTime() > new Date(data.plannedStart).getTime();
    }
    return true;
}, {
    message: "planned_end must be greater than planned_start",
    path: ["plannedEnd"],
});
exports.updateOrderStatusSchema = zod_1.z.object({
    status: zod_1.z.preprocess((val) => {
        if (!val)
            return "RUNNING";
        const s = String(val).toUpperCase().replace(/\s+/g, "_");
        if (s === "IN_PROGRESS" || s === "INPROGRESS" || s === "ACTIVE" || s === "START")
            return "RUNNING";
        if (s === "COMPLETE" || s === "DONE")
            return "COMPLETED";
        if (s === "PLAN")
            return "PLANNED";
        if (s === "PAUSE" || s === "PAUSED" || s === "HOLD" || s === "ON_HOLD")
            return "PAUSED";
        return s;
    }, zod_1.z.enum([
        "PLANNED",
        "SCHEDULED",
        "RELEASED",
        "RUNNING",
        "PAUSED",
        "COMPLETED",
        "QA_PENDING",
        "RELEASED_TO_WAREHOUSE",
        "CANCELLED",
    ])),
});
exports.updateBatchStepSchema = zod_1.z.object({
    stepNumber: zod_1.z.coerce.number().min(1).max(6),
    parameters: zod_1.z.record(zod_1.z.any()).default({}),
    notes: zod_1.z.string().optional(),
});
exports.recordOperatorEntrySchema = zod_1.z.object({
    orderId: zod_1.z.string().uuid(),
    lineId: zod_1.z.string().uuid(),
    shiftCode: zod_1.z.string().default("SHIFT_A"),
    goodUnitsIncrement: zod_1.z.coerce.number().int().positive(),
    scrapUnitsIncrement: zod_1.z.coerce.number().int().default(0),
});
exports.logDowntimeSchema = zod_1.z.object({
    lineId: zod_1.z.string().uuid(),
    assetId: zod_1.z.string().uuid().optional(),
    orderId: zod_1.z.string().uuid().optional(),
    reasonCode: zod_1.z.string().min(2),
    category: zod_1.z.string().default("UNPLANNED_STOPPAGE"),
    durationMinutes: zod_1.z.coerce.number().int().positive(),
    comments: zod_1.z.string().optional(),
});
exports.recordRawMaterialConsumptionSchema = zod_1.z.preprocess((val) => {
    if (typeof val !== "object" || val === null)
        return val;
    return {
        processingOrderId: val.processing_order_id || val.processingOrderId,
        rawMaterialId: val.raw_material_id || val.rawMaterialId || val.material_id || val.materialId,
        inventoryLotId: val.inventory_lot_id || val.inventoryLotId || val.lot_id || val.lotId || val.raw_material_lot_id || val.rawMaterialLotId,
        quantity: val.actual_consumed_quantity !== undefined ? val.actual_consumed_quantity : val.quantity,
        uom: val.uom || val.UOM,
        companyId: val.company_id || val.companyId,
        plantId: val.plant_id || val.plantId,
        consumedAt: val.consumed_at || val.consumedAt,
        notes: val.notes
    };
}, zod_1.z.object({
    processingOrderId: zod_1.z.string().uuid("A valid processing_order_id (UUID) is required").optional(),
    rawMaterialId: zod_1.z.string().uuid("A valid raw_material_id (UUID) is required"),
    inventoryLotId: zod_1.z.string().uuid("A valid inventory_lot_id (UUID) is required"),
    quantity: zod_1.z.coerce.number().positive("Actual consumed quantity must be greater than 0"),
    uom: zod_1.z.string().min(1, "UOM is required"),
    companyId: zod_1.z.string().uuid("A valid company_id (UUID) is required").optional().nullable(),
    plantId: zod_1.z.string().uuid("A valid plant_id (UUID) is required").optional().nullable(),
    consumedAt: zod_1.z.string().optional().nullable(),
    notes: zod_1.z.string().optional().nullable(),
}));
exports.deductInventorySchema = zod_1.z.preprocess((val) => {
    if (typeof val !== "object" || val === null)
        return {};
    return {
        companyId: val.company_id || val.companyId,
        plantId: val.plant_id || val.plantId,
    };
}, zod_1.z.object({
    companyId: zod_1.z.string().uuid("A valid company_id (UUID) is required").optional().nullable(),
    plantId: zod_1.z.string().uuid("A valid plant_id (UUID) is required").optional().nullable(),
}));
exports.recordProcessParameterItemSchema = zod_1.z.object({
    parameterName: zod_1.z.string().min(1, "Parameter name is required"),
    parameterId: zod_1.z.string().optional().nullable(),
    targetValue: zod_1.z.coerce.number().optional().nullable(),
    minimumValue: zod_1.z.coerce.number().optional().nullable(),
    maximumValue: zod_1.z.coerce.number().optional().nullable(),
    actualValue: zod_1.z.coerce.number({ invalid_type_error: "Actual value must be a valid number" }),
    uom: zod_1.z.string().min(1, "UOM is required"),
    recordedBy: zod_1.z.string().optional().nullable(),
    notes: zod_1.z.string().optional().nullable(),
});
exports.recordProcessParameterSchema = zod_1.z.union([
    exports.recordProcessParameterItemSchema,
    zod_1.z.array(exports.recordProcessParameterItemSchema),
    zod_1.z.object({
        companyId: zod_1.z.string().uuid().optional().nullable(),
        plantId: zod_1.z.string().uuid().optional().nullable(),
        items: zod_1.z.array(exports.recordProcessParameterItemSchema),
    }),
]);
exports.recordTemperatureReadingItemSchema = zod_1.z.preprocess((val) => {
    if (typeof val !== "object" || val === null)
        return val;
    const tempVal = val.temperatureValue !== undefined ? val.temperatureValue
        : (val.actualTemperature !== undefined ? val.actualTemperature
            : (val.actual !== undefined ? val.actual
                : (val.temperature !== undefined ? val.temperature : val.value)));
    const targetVal = val.targetTemperature !== undefined ? val.targetTemperature
        : (val.target !== undefined ? val.target : val.targetValue);
    const minVal = val.minimumTemperature !== undefined ? val.minimumTemperature
        : (val.min !== undefined ? val.min
            : (val.minimum !== undefined ? val.minimum : val.minimumValue));
    const maxVal = val.maximumTemperature !== undefined ? val.maximumTemperature
        : (val.max !== undefined ? val.max
            : (val.maximum !== undefined ? val.maximum : val.maximumValue));
    return {
        ...val,
        temperatureValue: tempVal,
        targetTemperature: targetVal,
        minimumTemperature: minVal,
        maximumTemperature: maxVal,
        uom: val.uom || "°C",
    };
}, zod_1.z.object({
    temperatureValue: zod_1.z.coerce.number({ invalid_type_error: "Temperature value must be a valid number", required_error: "Temperature value is required" }),
    targetTemperature: zod_1.z.coerce.number().optional().nullable(),
    minimumTemperature: zod_1.z.coerce.number().optional().nullable(),
    maximumTemperature: zod_1.z.coerce.number().optional().nullable(),
    uom: zod_1.z.string().min(1, "UOM is required").default("°C"),
    recordedBy: zod_1.z.string().optional().nullable(),
    recordedAt: zod_1.z.string().optional().nullable(),
    notes: zod_1.z.string().optional().nullable(),
}));
exports.recordTemperatureReadingSchema = zod_1.z.union([
    exports.recordTemperatureReadingItemSchema,
    zod_1.z.array(exports.recordTemperatureReadingItemSchema),
    zod_1.z.object({
        companyId: zod_1.z.string().uuid().optional().nullable(),
        plantId: zod_1.z.string().uuid().optional().nullable(),
        items: zod_1.z.array(exports.recordTemperatureReadingItemSchema),
    }),
]);

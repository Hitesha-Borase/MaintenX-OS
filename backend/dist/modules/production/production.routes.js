"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.productionRoutes = productionRoutes;
const production_controller_js_1 = require("./production.controller.js");
const authenticate_js_1 = require("../../middleware/authenticate.js");
const authorize_js_1 = require("../../middleware/authorize.js");
async function productionRoutes(fastify) {
    fastify.addHook("preHandler", authenticate_js_1.authenticate);
    // Dynamic PostgreSQL RBAC Permission Enforcement Hook
    fastify.addHook("preHandler", async (request, reply) => {
        const user = request.user;
        if (!user || user.isMasterAdmin || user.role === "admin" || user.role === "master_admin" || user.role === "super_admin" || user.role === "system_admin") {
            return;
        }
        const url = request.url.split("?")[0];
        const method = request.method.toUpperCase();
        let requiredPerm = null;
        if (url.includes("/orders")) {
            if (method === "POST")
                requiredPerm = "production.create";
            else if (method === "PATCH" || method === "PUT")
                requiredPerm = "production.edit";
            else if (method === "DELETE")
                requiredPerm = "production.delete";
            else if (method === "GET")
                requiredPerm = "production.view";
        }
        else if (url.includes("/qa-release")) {
            requiredPerm = "production.approve";
        }
        if (requiredPerm) {
            await (0, authorize_js_1.authorize)(requiredPerm)(request, reply);
        }
    });
    // Orders & Workflow Boundaries
    fastify.get("/orders", { schema: { tags: ["Production & MES"], summary: "List Production Orders" } }, production_controller_js_1.productionController.getOrders.bind(production_controller_js_1.productionController));
    fastify.get("/orders/:id", { schema: { tags: ["Production & MES"], summary: "Get Production Order Details" } }, production_controller_js_1.productionController.getOrderById.bind(production_controller_js_1.productionController));
    fastify.get("/orders/:id/children", { schema: { tags: ["Production & MES"], summary: "List Child Production Orders" } }, production_controller_js_1.productionController.getChildOrders.bind(production_controller_js_1.productionController));
    fastify.get("/orders/:id/workflow", { schema: { tags: ["Production & MES"], summary: "Identify Order Workflow & Material Flow" } }, production_controller_js_1.productionController.getOrderWorkflow.bind(production_controller_js_1.productionController));
    fastify.get("/orders/:id/raw-material-availability", { schema: { tags: ["Production & MES"], summary: "Check Processing Order Raw Material Availability" } }, production_controller_js_1.productionController.getRawMaterialAvailability.bind(production_controller_js_1.productionController));
    fastify.get("/processing-orders/:id/raw-material-availability", { schema: { tags: ["Production & MES"], summary: "Check Processing Order Raw Material Availability Alias" } }, production_controller_js_1.productionController.getRawMaterialAvailability.bind(production_controller_js_1.productionController));
    fastify.post("/orders/:id/raw-material-allocation", { schema: { tags: ["Production & MES"], summary: "Allocate Raw Material for Processing Order" } }, production_controller_js_1.productionController.allocateRawMaterials.bind(production_controller_js_1.productionController));
    fastify.post("/processing-orders/:id/raw-material-allocation", { schema: { tags: ["Production & MES"], summary: "Allocate Raw Material for Processing Order Alias" } }, production_controller_js_1.productionController.allocateRawMaterials.bind(production_controller_js_1.productionController));
    fastify.get("/orders/:id/raw-material-allocation", { schema: { tags: ["Production & MES"], summary: "Get Raw Material Allocations for Processing Order" } }, production_controller_js_1.productionController.getRawMaterialAllocations.bind(production_controller_js_1.productionController));
    fastify.get("/processing-orders/:id/raw-material-allocation", { schema: { tags: ["Production & MES"], summary: "Get Raw Material Allocations for Processing Order Alias" } }, production_controller_js_1.productionController.getRawMaterialAllocations.bind(production_controller_js_1.productionController));
    fastify.post("/orders/:id/raw-material-reservation", { schema: { tags: ["Production & MES"], summary: "Reserve Raw Material for Processing Order" } }, production_controller_js_1.productionController.reserveRawMaterials.bind(production_controller_js_1.productionController));
    fastify.post("/processing-orders/:id/raw-material-reservation", { schema: { tags: ["Production & MES"], summary: "Reserve Raw Material for Processing Order Alias" } }, production_controller_js_1.productionController.reserveRawMaterials.bind(production_controller_js_1.productionController));
    fastify.get("/orders/:id/raw-material-reservation", { schema: { tags: ["Production & MES"], summary: "Get Raw Material Reservations for Processing Order" } }, production_controller_js_1.productionController.getRawMaterialReservations.bind(production_controller_js_1.productionController));
    fastify.get("/processing-orders/:id/raw-material-reservation", { schema: { tags: ["Production & MES"], summary: "Get Raw Material Reservations for Processing Order Alias" } }, production_controller_js_1.productionController.getRawMaterialReservations.bind(production_controller_js_1.productionController));
    fastify.get("/orders/:id/ingredients", { schema: { tags: ["Production & MES"], summary: "Get BOM/Recipe Ingredients for Processing Order" } }, production_controller_js_1.productionController.getBOMIngredients.bind(production_controller_js_1.productionController));
    fastify.get("/processing-orders/:id/ingredients", { schema: { tags: ["Production & MES"], summary: "Get BOM/Recipe Ingredients for Processing Order Alias" } }, production_controller_js_1.productionController.getBOMIngredients.bind(production_controller_js_1.productionController));
    fastify.post("/orders/:id/ingredients/select", { schema: { tags: ["Production & MES"], summary: "Select BOM/Recipe Ingredients for Processing Order" } }, production_controller_js_1.productionController.selectBOMIngredients.bind(production_controller_js_1.productionController));
    fastify.post("/processing-orders/:id/ingredients/select", { schema: { tags: ["Production & MES"], summary: "Select BOM/Recipe Ingredients for Processing Order Alias" } }, production_controller_js_1.productionController.selectBOMIngredients.bind(production_controller_js_1.productionController));
    fastify.post("/orders/:id/raw-material-consumption", { schema: { tags: ["Production & MES"], summary: "Record Actual Raw-Material Consumption for Processing Order" } }, production_controller_js_1.productionController.recordRawMaterialConsumption.bind(production_controller_js_1.productionController));
    fastify.post("/processing-orders/:id/raw-material-consumption", { schema: { tags: ["Production & MES"], summary: "Record Actual Raw-Material Consumption for Processing Order Alias" } }, production_controller_js_1.productionController.recordRawMaterialConsumption.bind(production_controller_js_1.productionController));
    fastify.get("/orders/:id/raw-material-consumption", { schema: { tags: ["Production & MES"], summary: "Get Actual Raw-Material Consumption for Processing Order" } }, production_controller_js_1.productionController.getRawMaterialConsumption.bind(production_controller_js_1.productionController));
    fastify.get("/processing-orders/:id/raw-material-consumption", { schema: { tags: ["Production & MES"], summary: "Get Actual Raw-Material Consumption for Processing Order Alias" } }, production_controller_js_1.productionController.getRawMaterialConsumption.bind(production_controller_js_1.productionController));
    fastify.get("/orders/:id/raw-material-consumption/summary", { schema: { tags: ["Production & MES"], summary: "Get Actual Raw-Material Consumption Summary for Processing Order" } }, production_controller_js_1.productionController.getRawMaterialConsumptionSummary.bind(production_controller_js_1.productionController));
    fastify.get("/processing-orders/:id/raw-material-consumption/summary", { schema: { tags: ["Production & MES"], summary: "Get Actual Raw-Material Consumption Summary for Processing Order Alias" } }, production_controller_js_1.productionController.getRawMaterialConsumptionSummary.bind(production_controller_js_1.productionController));
    fastify.get("/orders/:id/raw-material-lots", { schema: { tags: ["Production & MES"], summary: "Get Available Lots for Raw Material Selection" } }, production_controller_js_1.productionController.getRawMaterialLots.bind(production_controller_js_1.productionController));
    fastify.get("/processing-orders/:id/raw-material-lots", { schema: { tags: ["Production & MES"], summary: "Get Available Lots for Raw Material Selection Alias" } }, production_controller_js_1.productionController.getRawMaterialLots.bind(production_controller_js_1.productionController));
    fastify.post("/orders/:id/raw-material-consumption/:consumptionId/deduct-inventory", { schema: { tags: ["Production & MES"], summary: "Deduct Inventory Quantity for Actual Raw-Material Consumption" } }, production_controller_js_1.productionController.deductInventoryForConsumption.bind(production_controller_js_1.productionController));
    fastify.post("/processing-orders/:id/raw-material-consumption/:consumptionId/deduct-inventory", { schema: { tags: ["Production & MES"], summary: "Deduct Inventory Quantity for Actual Raw-Material Consumption Alias" } }, production_controller_js_1.productionController.deductInventoryForConsumption.bind(production_controller_js_1.productionController));
    fastify.post("/orders/:id/deduct-inventory", { schema: { tags: ["Production & MES"], summary: "Deduct Inventory Quantity for All Pending Consumptions" } }, production_controller_js_1.productionController.deductAllInventory.bind(production_controller_js_1.productionController));
    fastify.post("/processing-orders/:id/deduct-inventory", { schema: { tags: ["Production & MES"], summary: "Deduct Inventory Quantity for All Pending Consumptions Alias" } }, production_controller_js_1.productionController.deductAllInventory.bind(production_controller_js_1.productionController));
    fastify.get("/orders/:id/inventory-transactions", { schema: { tags: ["Production & MES"], summary: "Get Inventory Transactions for Processing Order" } }, production_controller_js_1.productionController.getInventoryTransactionsForOrder.bind(production_controller_js_1.productionController));
    fastify.get("/processing-orders/:id/inventory-transactions", { schema: { tags: ["Production & MES"], summary: "Get Inventory Transactions for Processing Order Alias" } }, production_controller_js_1.productionController.getInventoryTransactionsForOrder.bind(production_controller_js_1.productionController));
    fastify.get("/orders/:id/raw-material-lots/selection-priority", { schema: { tags: ["Production & MES"], summary: "Get FIFO / FEFO Raw-Material Lot Selection Priority" } }, production_controller_js_1.productionController.getRawMaterialLotSelectionPriority.bind(production_controller_js_1.productionController));
    fastify.get("/processing-orders/:id/raw-material-lots/selection-priority", { schema: { tags: ["Production & MES"], summary: "Get FIFO / FEFO Raw-Material Lot Selection Priority Alias" } }, production_controller_js_1.productionController.getRawMaterialLotSelectionPriority.bind(production_controller_js_1.productionController));
    fastify.post("/orders/:id/execute-processing", { schema: { tags: ["Production & MES"], summary: "Execute Processing Order Workflow" } }, production_controller_js_1.productionController.executeProcessingWorkflow.bind(production_controller_js_1.productionController));
    fastify.post("/orders/:id/execute-packaging", { schema: { tags: ["Production & MES"], summary: "Execute Packaging Order Workflow (Boundary check)" } }, production_controller_js_1.productionController.executePackagingWorkflow.bind(production_controller_js_1.productionController));
    fastify.post("/orders/processing", { schema: { tags: ["Production & MES"], summary: "Create Processing Order" } }, production_controller_js_1.productionController.createProcessingOrder.bind(production_controller_js_1.productionController));
    fastify.post("/orders", { schema: { tags: ["Production & MES"], summary: "Create Production Order" } }, production_controller_js_1.productionController.createOrder.bind(production_controller_js_1.productionController));
    fastify.put("/orders/:id", { schema: { tags: ["Production & MES"], summary: "Update Production Order" } }, production_controller_js_1.productionController.updateOrder.bind(production_controller_js_1.productionController));
    fastify.patch("/orders/:id/status", { schema: { tags: ["Production & MES"], summary: "Advance Production Order Status" } }, production_controller_js_1.productionController.updateOrderStatus.bind(production_controller_js_1.productionController));
    fastify.delete("/orders/:id", { schema: { tags: ["Production & MES"], summary: "Delete Production Order" } }, production_controller_js_1.productionController.deleteOrder.bind(production_controller_js_1.productionController));
    // Batches / eBR
    fastify.get("/batches", { schema: { tags: ["Production & MES"], summary: "List 6-Step eBR Batches" } }, production_controller_js_1.productionController.getBatches.bind(production_controller_js_1.productionController));
    fastify.post("/batches/:id/steps", { schema: { tags: ["Production & MES"], summary: "Complete eBR Batch Step" } }, production_controller_js_1.productionController.advanceBatchStep.bind(production_controller_js_1.productionController));
    fastify.post("/batches/:id/verify-lot", { schema: { tags: ["Production & MES"], summary: "Verify Lot Barcode" } }, production_controller_js_1.productionController.verifyLot.bind(production_controller_js_1.productionController));
    fastify.patch("/batches/:id/complete", { schema: { tags: ["Production & MES"], summary: "Complete eBR Batch" } }, production_controller_js_1.productionController.completeBatch.bind(production_controller_js_1.productionController));
    fastify.post("/batches/:id/qa-release", { schema: { tags: ["Production & MES"], summary: "Release Batch to QA" } }, production_controller_js_1.productionController.qaReleaseBatch.bind(production_controller_js_1.productionController));
    // Processing Batch Steps (Task 22)
    fastify.post("/processing-batches/:batchId/steps/generate", { schema: { tags: ["Production & MES"], summary: "Generate Processing Batch Steps from Routing" } }, production_controller_js_1.productionController.generateProcessingBatchSteps.bind(production_controller_js_1.productionController));
    fastify.get("/processing-batches/:batchId/steps", { schema: { tags: ["Production & MES"], summary: "Get Processing Batch Steps" } }, production_controller_js_1.productionController.getProcessingBatchSteps.bind(production_controller_js_1.productionController));
    fastify.post("/batches/:batchId/steps/generate", { schema: { tags: ["Production & MES"], summary: "Generate Batch Steps from Routing Alias" } }, production_controller_js_1.productionController.generateProcessingBatchSteps.bind(production_controller_js_1.productionController));
    fastify.get("/batches/:batchId/steps", { schema: { tags: ["Production & MES"], summary: "Get Batch Steps Alias" } }, production_controller_js_1.productionController.getProcessingBatchSteps.bind(production_controller_js_1.productionController));
    // Recipe Execution (Task 23)
    fastify.post("/processing-batches/:batchId/recipe-execution/start", { schema: { tags: ["Production & MES"], summary: "Start Recipe Execution for Processing Batch" } }, production_controller_js_1.productionController.startRecipeExecution.bind(production_controller_js_1.productionController));
    fastify.get("/processing-batches/:batchId/recipe-execution", { schema: { tags: ["Production & MES"], summary: "Get Recipe Execution for Processing Batch" } }, production_controller_js_1.productionController.getRecipeExecution.bind(production_controller_js_1.productionController));
    fastify.post("/batches/:batchId/recipe-execution/start", { schema: { tags: ["Production & MES"], summary: "Start Recipe Execution Alias" } }, production_controller_js_1.productionController.startRecipeExecution.bind(production_controller_js_1.productionController));
    fastify.get("/batches/:batchId/recipe-execution", { schema: { tags: ["Production & MES"], summary: "Get Recipe Execution Alias" } }, production_controller_js_1.productionController.getRecipeExecution.bind(production_controller_js_1.productionController));
    // Weighing (Task 24)
    fastify.post("/processing-batches/:batchId/weighing", { schema: { tags: ["Production & MES"], summary: "Record Actual Weighed Quantity for Recipe Components" } }, production_controller_js_1.productionController.recordBatchWeighing.bind(production_controller_js_1.productionController));
    fastify.get("/processing-batches/:batchId/weighing", { schema: { tags: ["Production & MES"], summary: "Get Actual Weighed Records for Processing Batch" } }, production_controller_js_1.productionController.getBatchWeighings.bind(production_controller_js_1.productionController));
    fastify.post("/batches/:batchId/weighing", { schema: { tags: ["Production & MES"], summary: "Record Actual Weighed Quantity Alias" } }, production_controller_js_1.productionController.recordBatchWeighing.bind(production_controller_js_1.productionController));
    fastify.get("/batches/:batchId/weighing", { schema: { tags: ["Production & MES"], summary: "Get Actual Weighed Records Alias" } }, production_controller_js_1.productionController.getBatchWeighings.bind(production_controller_js_1.productionController));
    // Process Parameters (Task 25)
    fastify.get("/processing-batches/:batchId/process-parameters", { schema: { tags: ["Production & MES"], summary: "Get Process Parameters for Processing Batch" } }, production_controller_js_1.productionController.getBatchProcessParameters.bind(production_controller_js_1.productionController));
    fastify.get("/processing-batches/:batchId/steps/:stepId/process-parameters", { schema: { tags: ["Production & MES"], summary: "Get Process Parameters for Batch Step" } }, production_controller_js_1.productionController.getBatchProcessParameters.bind(production_controller_js_1.productionController));
    fastify.post("/processing-batches/:batchId/steps/:stepId/process-parameters", { schema: { tags: ["Production & MES"], summary: "Record Process Parameters for Batch Step" } }, production_controller_js_1.productionController.recordBatchProcessParameters.bind(production_controller_js_1.productionController));
    fastify.get("/batches/:batchId/process-parameters", { schema: { tags: ["Production & MES"], summary: "Get Process Parameters Alias" } }, production_controller_js_1.productionController.getBatchProcessParameters.bind(production_controller_js_1.productionController));
    fastify.get("/batches/:batchId/steps/:stepId/process-parameters", { schema: { tags: ["Production & MES"], summary: "Get Process Parameters for Step Alias" } }, production_controller_js_1.productionController.getBatchProcessParameters.bind(production_controller_js_1.productionController));
    fastify.post("/batches/:batchId/steps/:stepId/process-parameters", { schema: { tags: ["Production & MES"], summary: "Record Process Parameters Alias" } }, production_controller_js_1.productionController.recordBatchProcessParameters.bind(production_controller_js_1.productionController));
    // Temperature Recording (Task 26)
    fastify.get("/processing-batches/:batchId/temperature-readings", { schema: { tags: ["Production & MES"], summary: "Get Temperature Readings for Processing Batch" } }, production_controller_js_1.productionController.getBatchTemperatureReadings.bind(production_controller_js_1.productionController));
    fastify.get("/processing-batches/:batchId/steps/:stepId/temperature-readings", { schema: { tags: ["Production & MES"], summary: "Get Temperature Readings for Batch Step" } }, production_controller_js_1.productionController.getBatchTemperatureReadings.bind(production_controller_js_1.productionController));
    fastify.post("/processing-batches/:batchId/steps/:stepId/temperature-readings", { schema: { tags: ["Production & MES"], summary: "Record Temperature Readings for Batch Step" } }, production_controller_js_1.productionController.recordBatchTemperatureReadings.bind(production_controller_js_1.productionController));
    fastify.get("/batches/:batchId/temperature-readings", { schema: { tags: ["Production & MES"], summary: "Get Temperature Readings Alias" } }, production_controller_js_1.productionController.getBatchTemperatureReadings.bind(production_controller_js_1.productionController));
    fastify.get("/batches/:batchId/steps/:stepId/temperature-readings", { schema: { tags: ["Production & MES"], summary: "Get Temperature Readings for Step Alias" } }, production_controller_js_1.productionController.getBatchTemperatureReadings.bind(production_controller_js_1.productionController));
    fastify.post("/batches/:batchId/steps/:stepId/temperature-readings", { schema: { tags: ["Production & MES"], summary: "Record Temperature Readings Alias" } }, production_controller_js_1.productionController.recordBatchTemperatureReadings.bind(production_controller_js_1.productionController));
    // HMI & Downtime
    fastify.post("/hmi/entry", { schema: { tags: ["Production & MES"], summary: "Record Operator HMI Good/Scrap Units" } }, production_controller_js_1.productionController.recordOperatorEntry.bind(production_controller_js_1.productionController));
    fastify.get("/downtime", { schema: { tags: ["Production & MES"], summary: "List Downtime Events" } }, production_controller_js_1.productionController.getDowntime.bind(production_controller_js_1.productionController));
    fastify.post("/downtime", { schema: { tags: ["Production & MES"], summary: "Log Downtime / Stoppage Event" } }, production_controller_js_1.productionController.logDowntime.bind(production_controller_js_1.productionController));
    // Plant Manager Extended Endpoints
    fastify.get("/hb-logs", { schema: { tags: ["Production & MES"], summary: "List Pitch Hour Logs" } }, production_controller_js_1.productionController.getHbLogs.bind(production_controller_js_1.productionController));
    fastify.post("/hb-logs", { schema: { tags: ["Production & MES"], summary: "Create Pitch Hour Log" } }, production_controller_js_1.productionController.createHbLog.bind(production_controller_js_1.productionController));
    fastify.get("/oee", { schema: { tags: ["Production & MES"], summary: "Get Plant & Line OEE Breakdown" } }, production_controller_js_1.productionController.getOEE.bind(production_controller_js_1.productionController));
    fastify.get("/performance", { schema: { tags: ["Production & MES"], summary: "Get SMED & Micro-Stops Performance" } }, production_controller_js_1.productionController.getPerformance.bind(production_controller_js_1.productionController));
    fastify.get("/machines", { schema: { tags: ["Production & MES"], summary: "List Floor Machines Telemetry" } }, production_controller_js_1.productionController.getMachines.bind(production_controller_js_1.productionController));
    fastify.patch("/machines/:id/status", { schema: { tags: ["Production & MES"], summary: "Toggle Machine Status" } }, production_controller_js_1.productionController.updateMachineStatus.bind(production_controller_js_1.productionController));
    fastify.get("/shift-handoffs", { schema: { tags: ["Production & MES"], summary: "List Shift Handoff Logs" } }, production_controller_js_1.productionController.getShiftHandoffs.bind(production_controller_js_1.productionController));
    fastify.post("/shift-handoffs", { schema: { tags: ["Production & MES"], summary: "Create Shift Handoff Log" } }, production_controller_js_1.productionController.createShiftHandoff.bind(production_controller_js_1.productionController));
    fastify.get("/shift-performance", { schema: { tags: ["Production & MES"], summary: "Get Multi-Shift Output Performance" } }, production_controller_js_1.productionController.getShiftPerformance.bind(production_controller_js_1.productionController));
}

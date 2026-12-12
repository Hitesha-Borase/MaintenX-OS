import React, { useState, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useApp } from "../../context/AppContext";
import planningService from "../../services/planningService";
import {
  ShoppingBag,
  LineChart,
  AlertTriangle,
  Factory,
  CalendarRange,
  Truck,
  RefreshCw,
  ArrowRight
} from "lucide-react";
import { Card } from "../../components/common/Card";
import { StatCard } from "../../components/common/StatCard";
import { Badge } from "../../components/common/Badge";
import { Button } from "../../components/common/Button";

function getStatusVariant(status) {
  const s = (status || "").toString().toUpperCase();
  if (["FULFILLED", "COMPLETED", "DISPATCHED", "DELIVERED", "COVERED", "RELEASED_TO_WAREHOUSE"].includes(s)) return "emerald";
  if (["CRITICAL", "SHORTAGE_ALERT", "CANCELLED", "OVERLOADED"].includes(s)) return "rose";
  if (["RUNNING", "IN_PRODUCTION", "IN PRODUCTION", "SCHEDULED", "STAGED", "ALLOCATED", "HIGH"].includes(s)) return "amber";
  return "cyan";
}

function formatStatusLabel(status) {
  if (!status) return "Unknown";
  return status
    .toString()
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

const tableHeaderStyle = {
  textAlign: "left",
  padding: "10px 12px",
  fontSize: "11px",
  fontWeight: 700,
  textTransform: "uppercase",
  letterSpacing: "0.04em",
  color: "var(--text-muted)",
  borderBottom: "1px solid #E8DDCF",
  whiteSpace: "nowrap"
};

const tableCellStyle = {
  padding: "10px 12px",
  fontSize: "13px",
  color: "var(--text-primary)",
  borderBottom: "1px solid #F2ECE1",
  verticalAlign: "middle"
};

export function PlannerDashboard() {
  const navigate = useNavigate();
  const { addToast } = useApp();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [dashboard, setDashboard] = useState(null);

  const fetchDashboardData = useCallback(async (showToast = false) => {
    try {
      setLoading(true);
      setError(null);
      const res = await planningService.getDashboardSummary();
      if (res && res.metrics) {
        setDashboard(res);
        if (showToast) {
          addToast("Production Planning Dashboard refreshed from database.", "success");
        }
      } else {
        setDashboard(null);
      }
    } catch (err) {
      setError(err?.message || "Failed to load planning dashboard data.");
      if (showToast) {
        addToast("Failed to refresh dashboard from backend.", "error");
      }
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    fetchDashboardData(false);
  }, [fetchDashboardData]);

  const metrics = dashboard?.metrics || {};
  const customerDemandSummary = Array.isArray(dashboard?.customerDemandSummary) ? dashboard.customerDemandSummary : [];
  const materialShortageAlerts = Array.isArray(dashboard?.materialShortageAlerts) ? dashboard.materialShortageAlerts : [];
  const scheduleLines = Array.isArray(dashboard?.productionScheduleOverview?.lines) ? dashboard.productionScheduleOverview.lines : [];
  const scheduleRuns = Array.isArray(dashboard?.productionScheduleOverview?.schedules) ? dashboard.productionScheduleOverview.schedules : [];
  const productionOrderStatus = Array.isArray(dashboard?.productionOrderStatus) ? dashboard.productionOrderStatus : [];
  const shipmentStatus = Array.isArray(dashboard?.shipmentStatus) ? dashboard.shipmentStatus : [];

  const openDemandVolume = Number(metrics.openDemandVolume) || 0;
  const openOrdersCount = Number(metrics.openOrdersCount) || 0;
  const totalOrdersCount = Number(metrics.totalOrdersCount) || 0;
  const ordersUom = metrics.ordersUom || "Units";

  const totalForecastVolume = Number(metrics.totalForecastVolume) || 0;
  const forecastsCount = Number(metrics.forecastsCount) || 0;
  const forecastUom = metrics.forecastUom || "Units";

  const shortagesCount = Number(metrics.shortagesCount) || 0;
  const totalShortageQty = Number(metrics.totalShortageQty) || 0;
  const shortageUom = metrics.shortageUom || "Units";

  const productionOrdersCount = Number(metrics.productionOrdersCount) || 0;
  const activeProductionOrdersCount = Number(metrics.activeProductionOrdersCount) || 0;

  const avgLineUtil = Number(metrics.avgLineUtil) || 0;
  const totalPlannedHours = Number(metrics.totalPlannedHours) || 0;
  const totalAvailableHours = Number(metrics.totalAvailableHours) || 0;

  const pendingShipmentsCount = Number(metrics.pendingShipmentsCount) || 0;
  const pendingShipmentsQty = Number(metrics.pendingShipmentsQty) || 0;
  const pendingShipmentsUom = metrics.pendingShipmentsUom || "Units";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px", width: "100%", maxWidth: "1600px", margin: "0 auto", minWidth: 0, paddingBottom: "40px" }}>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "16px" }}>
        <div>
          <h1 style={{ fontSize: "clamp(18px, 4vw, 24px)", fontWeight: 800, color: "var(--text-primary)", letterSpacing: "-0.3px", lineHeight: 1.2, margin: 0 }}>
            Production Planning Dashboard
          </h1>
          <p style={{ fontSize: "13px", color: "var(--text-muted)", margin: "4px 0 0 0" }}>
            Live demand, MRP material shortages, APS schedule capacity, production orders, and outbound shipments
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          icon={RefreshCw}
          onClick={() => fetchDashboardData(true)}
          loading={loading}
        >
          Refresh
        </Button>
      </div>

      {error && (
        <Card style={{ padding: "14px 18px", borderRadius: "12px", background: "rgba(220, 38, 38, 0.08)", border: "1px solid rgba(220, 38, 38, 0.25)", color: "#B91C1C", fontSize: "13px" }}>
          {error}
        </Card>
      )}

      {/* 1. Planning Overview (6 Core KPIs) */}
      <section aria-label="Planning Overview">
        <div
          className="kpi-grid-responsive grid-3"
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
            gap: "14px",
            width: "100%",
            minWidth: 0
          }}
        >
          <div onClick={() => navigate("/planner/demand/customer-orders")} style={{ cursor: "pointer" }}>
            <StatCard
              title="CUSTOMER ORDERS"
              value={`${openDemandVolume.toLocaleString()} ${ordersUom}`}
              description={`${openOrdersCount} open of ${totalOrdersCount} total orders`}
              icon={ShoppingBag}
              colorVariant="cyan"
            />
          </div>

          <div onClick={() => navigate("/planner/forecast/overrides")} style={{ cursor: "pointer" }}>
            <StatCard
              title="DEMAND FORECAST"
              value={`${totalForecastVolume.toLocaleString()} ${forecastUom}`}
              description={forecastsCount > 0 ? `${forecastsCount} active forecast entries` : "No forecasts recorded"}
              icon={LineChart}
              colorVariant="emerald"
            />
          </div>

          <div onClick={() => navigate("/planner/mrp/shortages")} style={{ cursor: "pointer" }}>
            <StatCard
              title="MATERIAL SHORTAGES"
              value={`${shortagesCount} Items`}
              description={shortagesCount > 0 ? `${totalShortageQty.toLocaleString()} ${shortageUom} net deficit` : "All materials covered"}
              icon={AlertTriangle}
              colorVariant={shortagesCount > 0 ? "rose" : "emerald"}
            />
          </div>

          <div onClick={() => navigate("/planner/production-orders")} style={{ cursor: "pointer" }}>
            <StatCard
              title="PRODUCTION ORDERS"
              value={productionOrdersCount.toString()}
              description={`${activeProductionOrdersCount} active orders`}
              icon={Factory}
              colorVariant="emerald"
            />
          </div>

          <div onClick={() => navigate("/planner/aps/capacity")} style={{ cursor: "pointer" }}>
            <StatCard
              title="PRODUCTION CAPACITY UTILIZATION"
              value={`${avgLineUtil}%`}
              description={`${totalPlannedHours} / ${totalAvailableHours} scheduled hrs`}
              icon={CalendarRange}
              colorVariant={avgLineUtil > 100 ? "rose" : "amber"}
            />
          </div>

          <div onClick={() => navigate("/planner/demand/shipments")} style={{ cursor: "pointer" }}>
            <StatCard
              title="PENDING SHIPMENTS"
              value={`${pendingShipmentsCount}`}
              description={pendingShipmentsCount > 0 ? `${pendingShipmentsQty.toLocaleString()} ${pendingShipmentsUom} pending dispatch` : "No pending shipments"}
              icon={Truck}
              colorVariant={pendingShipmentsCount > 0 ? "amber" : "cyan"}
            />
          </div>
        </div>
      </section>

      {/* 2. Customer Demand Summary */}
      <Card style={{ padding: "20px", borderRadius: "16px", background: "white", border: "1px solid #E8DDCF", display: "flex", flexDirection: "column", gap: "14px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
          <h2 style={{ fontSize: "16px", fontWeight: 700, color: "var(--text-primary)", margin: 0, display: "flex", alignItems: "center", gap: "8px" }}>
            <ShoppingBag size={18} color="#8B6914" /> Customer Demand Summary
          </h2>
          <Button variant="secondary" size="sm" onClick={() => navigate("/planner/demand/customer-orders")}>
            View All Orders <ArrowRight size={14} style={{ marginLeft: "4px" }} />
          </Button>
        </div>

        {customerDemandSummary.length > 0 ? (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={tableHeaderStyle}>Order #</th>
                  <th style={tableHeaderStyle}>Customer</th>
                  <th style={tableHeaderStyle}>SKU / Product</th>
                  <th style={tableHeaderStyle}>Quantity</th>
                  <th style={tableHeaderStyle}>Requested Date</th>
                  <th style={tableHeaderStyle}>Priority</th>
                  <th style={tableHeaderStyle}>Status</th>
                </tr>
              </thead>
              <tbody>
                {customerDemandSummary.map((order) => (
                  <tr key={order.id}>
                    <td style={{ ...tableCellStyle, fontWeight: 600 }}>{order.orderNumber}</td>
                    <td style={tableCellStyle}>{order.customerName}</td>
                    <td style={tableCellStyle}>
                      <div style={{ fontWeight: 600 }}>{order.productName}</div>
                      <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>{order.skuCode}</div>
                    </td>
                    <td style={{ ...tableCellStyle, fontWeight: 700 }}>
                      {Number(order.quantity || 0).toLocaleString()} {order.uom}
                    </td>
                    <td style={tableCellStyle}>{order.requestedDate || "-"}</td>
                    <td style={tableCellStyle}>{order.priority || "Normal"}</td>
                    <td style={tableCellStyle}>
                      <Badge variant={getStatusVariant(order.status)}>{formatStatusLabel(order.status)}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ padding: "20px", textAlign: "center", color: "var(--text-muted)", fontSize: "13px", background: "#FAF8F5", borderRadius: "10px" }}>
            No customer orders found in the database. Create a customer order to start demand planning.
          </div>
        )}
      </Card>

      {/* 3. Material Shortage Alerts */}
      <Card style={{ padding: "20px", borderRadius: "16px", background: "white", border: "1px solid #E8DDCF", display: "flex", flexDirection: "column", gap: "14px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
          <h2 style={{ fontSize: "16px", fontWeight: 700, color: "var(--text-primary)", margin: 0, display: "flex", alignItems: "center", gap: "8px" }}>
            <AlertTriangle size={18} color="#8B6914" /> Material Shortage Alerts
          </h2>
          <Button variant="secondary" size="sm" onClick={() => navigate("/planner/mrp/shortages")}>
            Open MRP Shortages <ArrowRight size={14} style={{ marginLeft: "4px" }} />
          </Button>
        </div>

        {materialShortageAlerts.length > 0 ? (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={tableHeaderStyle}>Material / SKU</th>
                  <th style={tableHeaderStyle}>Gross Req</th>
                  <th style={tableHeaderStyle}>On-Hand</th>
                  <th style={tableHeaderStyle}>Reserved</th>
                  <th style={tableHeaderStyle}>Incoming</th>
                  <th style={tableHeaderStyle}>Safety Stock</th>
                  <th style={tableHeaderStyle}>Net Shortage</th>
                  <th style={tableHeaderStyle}>Status</th>
                </tr>
              </thead>
              <tbody>
                {materialShortageAlerts.map((item) => (
                  <tr key={item.skuId || item.skuCode}>
                    <td style={tableCellStyle}>
                      <div style={{ fontWeight: 600 }}>{item.materialName}</div>
                      <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>{item.skuCode}</div>
                    </td>
                    <td style={tableCellStyle}>{Number(item.grossRequirement || 0).toLocaleString()} {item.uom}</td>
                    <td style={tableCellStyle}>{Number(item.availableStock || 0).toLocaleString()} {item.uom}</td>
                    <td style={tableCellStyle}>{Number(item.reservedStock || 0).toLocaleString()} {item.uom}</td>
                    <td style={tableCellStyle}>{Number(item.scheduledReceipts || 0).toLocaleString()} {item.uom}</td>
                    <td style={tableCellStyle}>{Number(item.safetyStock || 0).toLocaleString()} {item.uom}</td>
                    <td style={{ ...tableCellStyle, fontWeight: 700, color: "#DC2626" }}>
                      {Number(item.netShortage || 0).toLocaleString()} {item.uom}
                    </td>
                    <td style={tableCellStyle}>
                      <Badge variant={getStatusVariant(item.status)}>{formatStatusLabel(item.status)}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ padding: "20px", textAlign: "center", color: "var(--text-muted)", fontSize: "13px", background: "#FAF8F5", borderRadius: "10px" }}>
            No material shortages detected. Current on-hand, reserved, and incoming stock satisfy active demand and safety stock levels.
          </div>
        )}
      </Card>

      {/* 4. Production Schedule Overview */}
      <Card style={{ padding: "20px", borderRadius: "16px", background: "white", border: "1px solid #E8DDCF", display: "flex", flexDirection: "column", gap: "14px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
          <h2 style={{ fontSize: "16px", fontWeight: 700, color: "var(--text-primary)", margin: 0, display: "flex", alignItems: "center", gap: "8px" }}>
            <CalendarRange size={18} color="#8B6914" /> Production Schedule Overview
          </h2>
          <Button variant="secondary" size="sm" onClick={() => navigate("/planner/aps/scheduler")}>
            Open APS Scheduler <ArrowRight size={14} style={{ marginLeft: "4px" }} />
          </Button>
        </div>

        {scheduleLines.length > 0 ? (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={tableHeaderStyle}>Production Line</th>
                  <th style={tableHeaderStyle}>Scheduled Runs</th>
                  <th style={tableHeaderStyle}>Planned Hours</th>
                  <th style={tableHeaderStyle}>Available Hours</th>
                  <th style={tableHeaderStyle}>Utilization</th>
                  <th style={tableHeaderStyle}>Status</th>
                </tr>
              </thead>
              <tbody>
                {scheduleLines.map((line) => (
                  <tr key={line.lineId}>
                    <td style={{ ...tableCellStyle, fontWeight: 600 }}>
                      <div>{line.name}</div>
                      <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>{line.lineCode}</div>
                    </td>
                    <td style={tableCellStyle}>{line.assignedOrdersCount}</td>
                    <td style={tableCellStyle}>{line.plannedHours} hrs</td>
                    <td style={tableCellStyle}>{line.availableHours} hrs</td>
                    <td style={{ ...tableCellStyle, fontWeight: 700, color: line.utilizationPercent > 100 ? "#DC2626" : "var(--text-primary)" }}>
                      {line.utilizationPercent}%
                    </td>
                    <td style={tableCellStyle}>
                      <Badge variant={getStatusVariant(line.status)}>{formatStatusLabel(line.status)}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ padding: "20px", textAlign: "center", color: "var(--text-muted)", fontSize: "13px", background: "#FAF8F5", borderRadius: "10px" }}>
            No production lines configured yet.
          </div>
        )}

        {scheduleRuns.length > 0 && (
          <div style={{ fontSize: "12px", color: "var(--text-muted)", paddingTop: "4px" }}>
            {scheduleRuns.length} APS schedule block(s) currently planned.
          </div>
        )}
      </Card>

      {/* 5. Production Order Status & 6. Shipment Status */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))", gap: "16px" }}>
        {/* 5. Production Order Status */}
        <Card style={{ padding: "20px", borderRadius: "16px", background: "white", border: "1px solid #E8DDCF", display: "flex", flexDirection: "column", gap: "14px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
            <h2 style={{ fontSize: "16px", fontWeight: 700, color: "var(--text-primary)", margin: 0, display: "flex", alignItems: "center", gap: "8px" }}>
              <Factory size={18} color="#8B6914" /> Production Order Status
            </h2>
            <Button variant="secondary" size="sm" onClick={() => navigate("/planner/production-orders")}>
              Manage Orders <ArrowRight size={14} style={{ marginLeft: "4px" }} />
            </Button>
          </div>

          {productionOrderStatus.length > 0 ? (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <th style={tableHeaderStyle}>Order #</th>
                    <th style={tableHeaderStyle}>Product</th>
                    <th style={tableHeaderStyle}>Target Qty</th>
                    <th style={tableHeaderStyle}>Line</th>
                    <th style={tableHeaderStyle}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {productionOrderStatus.map((po) => (
                    <tr key={po.id}>
                      <td style={{ ...tableCellStyle, fontWeight: 600 }}>{po.orderNumber}</td>
                      <td style={tableCellStyle}>
                        <div>{po.productName}</div>
                        <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>{po.skuCode} • {po.orderType}</div>
                      </td>
                      <td style={{ ...tableCellStyle, fontWeight: 600 }}>
                        {Number(po.targetQuantity || 0).toLocaleString()} {po.uom}
                      </td>
                      <td style={tableCellStyle}>{po.lineName}</td>
                      <td style={tableCellStyle}>
                        <Badge variant={getStatusVariant(po.status)}>{formatStatusLabel(po.status)}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div style={{ padding: "20px", textAlign: "center", color: "var(--text-muted)", fontSize: "13px", background: "#FAF8F5", borderRadius: "10px" }}>
              No production orders created yet.
            </div>
          )}
        </Card>

        {/* 6. Shipment Status */}
        <Card style={{ padding: "20px", borderRadius: "16px", background: "white", border: "1px solid #E8DDCF", display: "flex", flexDirection: "column", gap: "14px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
            <h2 style={{ fontSize: "16px", fontWeight: 700, color: "var(--text-primary)", margin: 0, display: "flex", alignItems: "center", gap: "8px" }}>
              <Truck size={18} color="#8B6914" /> Shipment Status
            </h2>
            <Button variant="secondary" size="sm" onClick={() => navigate("/planner/demand/shipments")}>
              View Shipments <ArrowRight size={14} style={{ marginLeft: "4px" }} />
            </Button>
          </div>

          {shipmentStatus.length > 0 ? (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <th style={tableHeaderStyle}>Shipment #</th>
                    <th style={tableHeaderStyle}>Customer / Ref</th>
                    <th style={tableHeaderStyle}>Quantity</th>
                    <th style={tableHeaderStyle}>Date</th>
                    <th style={tableHeaderStyle}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {shipmentStatus.map((ship) => (
                    <tr key={ship.id}>
                      <td style={{ ...tableCellStyle, fontWeight: 600 }}>{ship.shipmentNumber}</td>
                      <td style={tableCellStyle}>
                        <div>{ship.customerName}</div>
                        <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>Ref: {ship.orderRef}</div>
                      </td>
                      <td style={{ ...tableCellStyle, fontWeight: 600 }}>
                        {Number(ship.quantity || 0).toLocaleString()} {ship.uom}
                      </td>
                      <td style={tableCellStyle}>{ship.scheduledDate}</td>
                      <td style={tableCellStyle}>
                        <Badge variant={getStatusVariant(ship.status)}>{formatStatusLabel(ship.status)}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div style={{ padding: "20px", textAlign: "center", color: "var(--text-muted)", fontSize: "13px", background: "#FAF8F5", borderRadius: "10px" }}>
              No outbound shipments scheduled yet.
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

export default PlannerDashboard;

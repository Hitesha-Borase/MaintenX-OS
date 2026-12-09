import React, { useState, useEffect, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import {
  SearchCode,
  ChevronRight,
  Plus,
  Download,
  AlertOctagon,
  CheckCircle2,
  Clock,
  ExternalLink,
  Layers,
  ArrowRight,
  Sparkles,
  Search,
  Filter,
  Eye,
  FileText,
  X,
  Wrench,
  RefreshCw,
  Pencil,
  Trash2
} from "lucide-react";
import { Card } from "../../../components/common/Card";
import { Button } from "../../../components/common/Button";
import { Badge } from "../../../components/common/Badge";
import { StatCard } from "../../../components/common/StatCard";
import { useCI } from "../../../context/CIContext";
import { useCMMS } from "../../../context/CMMSContext";
import { useApp } from "../../../context/AppContext";
import { ciService } from "../../../services/ciService";
import { maintenanceService } from "../../../services/maintenanceService";

export function Investigations() {
  const navigate = useNavigate();
  const { addToast } = useApp();
  const { assets = [] } = useCMMS();
  const {
    investigations = [],
    openRcaCount,
    advanceRcaPhase,
    initiateRCA,
    updateRCA,
    deleteRCA,
    refreshInvestigations,
    availableAssets = [],
    availableLines = []
  } = useCI();

  const [searchQuery, setSearchQuery] = useState("");
  const [severityFilter, setSeverityFilter] = useState("ALL");
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [selectedRcaDetail, setSelectedRcaDetail] = useState(null);
  const [editingRca, setEditingRca] = useState(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [summaryData, setSummaryData] = useState(null);
  const tableRef = useRef(null);
  const scrollToTable = () => {
    setTimeout(() => tableRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };

  const [newTitle, setNewTitle] = useState("");
  const [newAssetId, setNewAssetId] = useState("");
  const [newLineId, setNewLineId] = useState("");
  const [newSeverity, setNewSeverity] = useState("High");
  const [stageFilter, setStageFilter] = useState("ALL"); // ALL | PROCESSING | PACKAGING
  const [newStage, setNewStage] = useState("PROCESSING"); // PROCESSING | PACKAGING
  useEffect(() => {
    const list = (assets && assets.length > 0) ? assets : availableAssets;
    if (list && list.length > 0 && !newAssetId) {
      setNewAssetId(list[0].assetCode || list[0].id);
    }
  }, [assets, availableAssets, newAssetId]);

  const phases = ["Event", "Evidence", "Hypothesis & Tests", "Occurrence Cause", "Escape Cause", "CAPA", "Verification", "Closed"];

  const loadData = async () => {
    try {
      if (refreshInvestigations) await refreshInvestigations();
      ciService.getInvestigations().catch(() => {});
      maintenanceService.getRCAInvestigations().catch(() => {});
      const res = await ciService.getRCASummary();
      const summary = res?.data || res;
      if (summary) setSummaryData(summary);
    } catch (err) {
      console.warn("RCA data sync warning:", err.message);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    try {
      await loadData();
      addToast("RCA Investigations synchronized with backend REST API.", "success");
    } catch (err) {
      addToast("Failed to synchronize with backend.", "error");
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!newTitle.trim()) {
      addToast("Please enter an investigation title.", "warning");
      return;
    }

    const assetPool = [...(assets || []), ...(availableAssets || [])];
    const selectedAsset = assetPool.find((a) => a.id === newAssetId || a.assetCode === newAssetId) || assetPool[0] || {};
    const selectedLine = (availableLines || []).find((l) => l.id === newLineId || l.code === newLineId) || {};

    const assetCode = selectedAsset.assetCode || selectedAsset.id || newAssetId || "";
    const assetName = selectedAsset.name || selectedAsset.assetName || "";
    const lineId = selectedLine.code || selectedLine.id || selectedAsset.lineId || newLineId || "";
    const lineName = selectedLine.name || selectedAsset.lineName || "";

    try {
      await maintenanceService.createRCAInvestigation({
        assetId: assetCode,
        assetName,
        lineId,
        lineName,
        title: newTitle.trim(),
        severity: newSeverity,
        stage: newStage,
      }).catch(() => {});

      await initiateRCA({
        title: newTitle.trim(),
        assetId: assetCode,
        assetName,
        lineId,
        lineName,
        severity: newSeverity,
        problemStatement: newTitle.trim(),
        stage: newStage,
      });
      setNewTitle("");
      setNewAssetId("");
      setNewLineId("");
      setIsCreateModalOpen(false);
      await loadData();
      addToast("RCA Investigation successfully initiated.", "success");
    } catch (err) {
      addToast("Failed to initiate RCA investigation.", "error");
    }
  };

  const handleAdvancePhase = async (id, nextPhase) => {
    try {
      await advanceRcaPhase(id, nextPhase);
      await loadData();
    } catch (err) {
      addToast("Failed to advance RCA phase.", "error");
    }
  };

  const handleOpenEdit = (inv) => {
    setEditingRca({
      id: inv.id,
      title: inv.title || "",
      severity: inv.severity || "High",
      stage: inv.stage || "PACKAGING",
      status: inv.status || "Open",
      problemStatement: inv.problemStatement || "",
      lineName: inv.lineName || "",
      assetName: inv.assetName || ""
    });
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editingRca) return;
    try {
      await updateRCA(editingRca.id, {
        title: editingRca.title.trim(),
        severity: editingRca.severity,
        stage: editingRca.stage,
        status: editingRca.status,
        problemStatement: editingRca.problemStatement
      });
      setEditingRca(null);
      await loadData();
      addToast(`Investigation ${editingRca.id} updated successfully.`, "success");
    } catch (err) {
      addToast(`Failed to update investigation: ${err.message}`, "error");
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm(`Are you sure you want to delete investigation ${id}? This action cannot be undone.`)) {
      return;
    }
    try {
      await deleteRCA(id);
      await loadData();
    } catch (err) {
      addToast(`Failed to delete investigation: ${err.message}`, "error");
    }
  };

  const handleExportCSV = () => {
    const headers = "Investigation ID,Title,Asset ID,Asset Name,Line,Plant,Phase,Status,Severity,Lead Investigator,Days Active\n";
    const rows = filteredInvestigations
      .map((inv) => `"${inv.id}","${inv.title}","${inv.assetId}","${inv.assetName}","${inv.lineName}","${inv.plantId}","${inv.currentPhase}","${inv.status}","${inv.severity}","${inv.leadInvestigator}",${inv.daysActive}`)
      .join("\n");
    const blob = new Blob([headers + rows], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `RCA_Investigations_${new Date().toISOString().substring(0, 10)}.csv`;
    a.click();
    addToast("RCA investigations exported to CSV.", "info");
  };

  const getPhaseRoute = (phase) => {
    switch (phase) {
      case "Evidence":
        return "/ci/rca/evidence";
      case "Hypothesis & Tests":
        return "/ci/rca/hypothesis";
      case "Occurrence Cause":
        return "/ci/rca/occurrence";
      case "Escape Cause":
        return "/ci/rca/escape";
      case "CAPA":
        return "/ci/capa/corrective";
      case "Verification":
        return "/ci/capa/verification";
      default:
        return "/ci/rca/investigations";
    }
  };

  const filteredInvestigations = useMemo(() => {
    return investigations.filter((inv) => {
      const matchesSeverity = severityFilter === "ALL" || inv.severity === severityFilter;
      const matchesStage = stageFilter === "ALL" || (inv.stage || "PACKAGING") === stageFilter;
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        !q ||
        inv.title?.toLowerCase().includes(q) ||
        inv.id?.toLowerCase().includes(q) ||
        inv.assetName?.toLowerCase().includes(q) ||
        inv.leadInvestigator?.toLowerCase().includes(q);

      return matchesSeverity && matchesStage && matchesSearch;
    });
  }, [investigations, searchQuery, severityFilter, stageFilter]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px", width: "100%", maxWidth: "1600px", margin: "0 auto", minWidth: 0 }}>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "12px", width: "100%" }}>
        <div style={{ minWidth: "240px", flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <h1 style={{ fontSize: "clamp(18px, 4vw, 24px)", fontWeight: 800, color: "var(--text-primary)", letterSpacing: "-0.3px", lineHeight: 1.2 }}>
              RCA 2.0 — Investigations Hub
            </h1>
            <Badge variant="cyan">{investigations.length} ACTIVE INVESTIGATIONS</Badge>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <Button variant="secondary" icon={RefreshCw} onClick={handleManualRefresh} style={{ fontSize: "12px", padding: "7px 12px" }}>
            {isRefreshing ? "Syncing..." : "Sync API"}
          </Button>
          <Button variant="secondary" icon={Download} onClick={handleExportCSV} style={{ fontSize: "12px", padding: "7px 12px" }}>
            Export CSV
          </Button>
          <Button variant="secondary" onClick={() => navigate("/ci/rca/evidence")} style={{ fontSize: "12px", padding: "7px 12px" }}>
            Evidence Locker
          </Button>
          <Button variant="primary" icon={Plus} onClick={() => setIsCreateModalOpen(true)} style={{ fontSize: "12px", padding: "7px 12px" }}>
            Create Investigation
          </Button>
        </div>
      </div>

      {/* KPI Tickers */}
      <div
        className="kpi-grid-responsive grid-4"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: "12px",
          width: "100%",
          minWidth: 0
        }}
      >
        <StatCard
          title="Open Issues"
          value={(summaryData?.activeCount !== undefined ? summaryData.activeCount : openRcaCount).toString()}
          unit="In Progress"
          icon={SearchCode}
          colorVariant="rose"
          onClick={() => { setSeverityFilter("ALL"); scrollToTable(); }}
        />
        <StatCard
          title="Causes Confirmed"
          value={(summaryData?.validatedCount !== undefined ? summaryData.validatedCount : investigations.filter((i) => i.status.includes("Validated")).length).toString()}
          unit="Verified"
          icon={CheckCircle2}
          colorVariant="emerald"
          onClick={() => scrollToTable()}
        />
        <StatCard
          title="Analysis Method"
          value={summaryData?.methodology || "5-Why + 8D"}
          unit="Standard"
          icon={Layers}
          colorVariant="cyan"
          onClick={() => navigate("/ci/rca/occurrence")}
        />
        <StatCard
          title="Avg. Response Time"
          value={summaryData?.meanTimeToContain || "0 hrs"}
          unit="To Control"
          icon={Clock}
          colorVariant="emerald"
          onClick={() => scrollToTable()}
        />
      </div>

      {/* Main Table Card */}
      <div ref={tableRef}>
      <Card
        style={{
          backgroundColor: "#FFFFFF",
          border: "1px solid var(--border-subtle)",
          borderRadius: "14px",
          overflow: "hidden"
        }}
      >
        {/* Controls Bar */}
        <div
          style={{
            padding: "16px 20px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "12px",
            backgroundColor: "var(--bg-card-subtle)"
          }}
        >
          <div style={{ position: "relative", minWidth: "240px", flex: 1 }}>
            <Search
              size={15}
              style={{
                position: "absolute",
                left: "12px",
                top: "50%",
                transform: "translateY(-50%)",
                color: "var(--text-muted)"
              }}
            />
            <input
              type="text"
              placeholder="Search RCA title, ID, asset or investigator..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="form-input"
              style={{
                paddingLeft: "36px",
                backgroundColor: "#FFFFFF",
                fontSize: "12px",
                width: "100%"
              }}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value)}
              className="form-input"
              style={{ fontSize: "12px", padding: "6px 10px", width: "auto", backgroundColor: "#FFFFFF", fontWeight: 700 }}
            >
              <option value="ALL">All Stages</option>
              <option value="PROCESSING">Processing Hall</option>
              <option value="PACKAGING">Packaging Lines</option>
            </select>
            <select
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value)}
              className="form-input"
              style={{ fontSize: "12px", padding: "6px 10px", width: "auto", backgroundColor: "#FFFFFF" }}
            >
              <option value="ALL">All Severities</option>
              <option value="Critical">Critical</option>
              <option value="High">High</option>
              <option value="Medium">Medium</option>
            </select>
          </div>
        </div>

        {/* Table View */}
        <div style={{ overflowX: "auto", width: "100%" }}>
          <table className="data-table" style={{ width: "100%", borderCollapse: "collapse", textAlign: "left" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-card-subtle)" }}>
                <th style={{ padding: "12px 16px", fontSize: "11px", fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase" }}>RCA Details</th>
                <th style={{ padding: "12px 16px", fontSize: "11px", fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase" }}>Linked Asset & Line</th>
                <th style={{ padding: "12px 16px", fontSize: "11px", fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase" }}>Source Breakdown</th>
                <th style={{ padding: "12px 16px", fontSize: "11px", fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase" }}>Current 8D Phase</th>
                <th style={{ padding: "12px 16px", fontSize: "11px", fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase" }}>Investigation Status</th>
                <th style={{ padding: "12px 16px", fontSize: "11px", fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredInvestigations.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: "36px 16px", textAlign: "center", color: "var(--text-muted)", fontSize: "13px" }}>
                    No Root Cause Investigations recorded. Click <strong>"Initiate RCA 2.0"</strong> to log an incident.
                  </td>
                </tr>
              ) : (
                filteredInvestigations.map((inv) => (
                  <tr key={inv.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                  <td style={{ padding: "12px 16px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      <span style={{ fontWeight: 800, color: "var(--text-primary)", fontSize: "13px" }}>{inv.title}</span>
                      <Badge variant={inv.stage === "PROCESSING" ? "amber" : "cyan"}>
                        {inv.stage || "PACKAGING"}
                      </Badge>
                    </div>
                    <div style={{ fontSize: "11px", color: "var(--text-muted)", fontFamily: "var(--font-mono)", marginTop: "2px" }}>
                      {inv.id} • Lead: {inv.leadInvestigator}
                    </div>
                  </td>
                  <td style={{ padding: "12px 16px", fontSize: "12px", color: "var(--text-secondary)" }}>
                    <div style={{ fontWeight: 700, color: "var(--text-primary)" }}>{inv.assetName}</div>
                    <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>{inv.lineName}</div>
                  </td>
                  <td style={{ padding: "12px 16px", fontFamily: "var(--font-mono)", fontSize: "12px", color: "#8C5B23", fontWeight: 700 }}>
                    {inv.sourceBreakdownId || "Direct Trigger"}
                  </td>
                  <td style={{ padding: "12px 16px" }}>
                    <div
                      onClick={() => {
                        if (inv.currentPhase === "Event" || inv.currentPhase === "Closed") {
                          setSelectedRcaDetail(inv);
                        } else {
                          navigate(getPhaseRoute(inv.currentPhase));
                        }
                      }}
                      title={`Open ${inv.currentPhase} details`}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        cursor: "pointer",
                        padding: "4px 8px",
                        borderRadius: "6px",
                        backgroundColor: "var(--bg-card-subtle)",
                        border: "1px solid var(--border-subtle)",
                        fontSize: "12px",
                        fontWeight: 700,
                        color: "#8C5B23"
                      }}
                    >
                      <span>{inv.currentPhase}</span>
                      <ExternalLink size={11} />
                    </div>
                  </td>
                  <td style={{ padding: "12px 16px" }}>
                    <Badge variant={inv.status.includes("Validated") || inv.status === "Closed" ? "emerald" : inv.severity === "Critical" ? "rose" : "amber"}>
                      {inv.status}
                    </Badge>
                  </td>
                  <td style={{ padding: "12px 16px", textAlign: "right" }}>
                    <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                      <button
                        onClick={() => setSelectedRcaDetail(inv)}
                        title="View 5-Why & 8D Dossier"
                        style={{
                          width: "30px",
                          height: "30px",
                          borderRadius: "6px",
                          backgroundColor: "var(--bg-card-subtle)",
                          color: "var(--text-primary)",
                          border: "1px solid var(--border-subtle)",
                          cursor: "pointer",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center"
                        }}
                      >
                        <Eye size={13} />
                      </button>
                      <button
                        onClick={() => handleOpenEdit(inv)}
                        title="Edit Investigation"
                        style={{
                          width: "30px",
                          height: "30px",
                          borderRadius: "6px",
                          backgroundColor: "rgba(2, 132, 199, 0.08)",
                          color: "#0284C7",
                          border: "1px solid rgba(2, 132, 199, 0.25)",
                          cursor: "pointer",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center"
                        }}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        onClick={async () => {
                          if (inv.currentPhase === "Closed" || inv.status?.includes("Closed")) {
                            addToast(`Investigation ${inv.id} is already completed & verified.`, "info");
                            return;
                          }
                          const currIdx = phases.indexOf(inv.currentPhase);
                          const nextPhase = currIdx !== -1 && currIdx < phases.length - 1
                            ? phases[currIdx + 1]
                            : "Closed";
                          await handleAdvancePhase(inv.id, nextPhase);
                        }}
                        title={
                          inv.currentPhase === "Closed"
                            ? "Investigation Closed & Completed"
                            : inv.currentPhase === "Verification"
                            ? "Complete & Close Investigation"
                            : "Advance Investigation Phase"
                        }
                        style={{
                          width: "30px",
                          height: "30px",
                          borderRadius: "6px",
                          backgroundColor: "var(--bg-card-subtle)",
                          color: inv.currentPhase === "Closed" ? "#10B981" : "#059669",
                          border: "1px solid var(--border-subtle)",
                          cursor: inv.currentPhase === "Closed" ? "default" : "pointer",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center"
                        }}
                      >
                        {inv.currentPhase === "Closed" ? (
                          <CheckCircle2 size={14} color="#10B981" />
                        ) : (
                          <ChevronRight size={14} />
                        )}
                      </button>
                      <button
                        onClick={() => handleDelete(inv.id)}
                        title="Delete Investigation"
                        style={{
                          width: "30px",
                          height: "30px",
                          borderRadius: "6px",
                          backgroundColor: "rgba(239, 68, 68, 0.08)",
                          color: "#EF4444",
                          border: "1px solid rgba(239, 68, 68, 0.25)",
                          cursor: "pointer",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center"
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              )))}
            </tbody>
          </table>
        </div>
      </Card>
      </div>

      {/* CREATE RCA MODAL */}
      {isCreateModalOpen && (
        <div className="modal-backdrop" onClick={() => setIsCreateModalOpen(false)}>
          <div className="modal-content" style={{ maxWidth: "500px", margin: "16px" }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "16px 20px", borderBottom: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-card-subtle)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <SearchCode size={18} color="#C89547" />
                <h2 style={{ fontSize: "16px", fontWeight: 800, color: "var(--text-primary)", margin: 0 }}>
                  Initiate RCA 2.0 Investigation
                </h2>
              </div>
              <button onClick={() => setIsCreateModalOpen(false)} style={{ background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer" }}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreate} style={{ padding: "20px", display: "flex", flexDirection: "column", gap: "14px" }}>
              <div>
                <label className="form-label">Problem Statement / Failure Title *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Flash Pasteurizer Divert Valve Seal Failure"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="form-input"
                  style={{ backgroundColor: "#FFFFFF" }}
                />
              </div>

              <div>
                <label className="form-label">Source Asset / Equipment</label>
                <select
                  value={newAssetId}
                  onChange={(e) => setNewAssetId(e.target.value)}
                  className="form-input"
                  style={{ backgroundColor: "#FFFFFF" }}
                >
                  <option value="">-- Select Target Equipment --</option>
                  {(availableAssets && availableAssets.length > 0 ? availableAssets : (assets || [])).map((ast) => {
                    const code = ast.asset_code || ast.assetCode || ast.tag || ast.id;
                    const name = ast.name || ast.asset_name || ast.assetName || "Asset";
                    return (
                      <option key={ast.id || code} value={code}>
                        {code} — {name} {ast.lineName ? `(${ast.lineName})` : ""}
                      </option>
                    );
                  })}
                  {(!availableAssets || availableAssets.length === 0) && (!assets || assets.length === 0) && (
                    <option value="FM-001">FM-001 — Rotary Filling Machine 48-Valve</option>
                  )}
                </select>
              </div>

              <div>
                <label className="form-label">Production Line</label>
                <select
                  value={newLineId}
                  onChange={(e) => setNewLineId(e.target.value)}
                  className="form-input"
                  style={{ backgroundColor: "#FFFFFF" }}
                >
                  <option value="">-- Select Production Line --</option>
                  {(availableLines || []).map((line) => (
                    <option key={line.id || line.code} value={line.code || line.id}>
                      {line.name || line.line_name || line.code || line.id}
                    </option>
                  ))}
                  {(!availableLines || availableLines.length === 0) && (
                    <option value="Line 1 — Production">Line 1 — Production</option>
                  )}
                </select>
              </div>

              <div>
                <label className="form-label">Operational Stage</label>
                <select
                  value={newStage}
                  onChange={(e) => setNewStage(e.target.value)}
                  className="form-input"
                  style={{ backgroundColor: "#FFFFFF", fontWeight: 700 }}
                >
                  <option value="PROCESSING">Processing Hall (Mixers, Pasteurizers, Silos, Tanks)</option>
                  <option value="PACKAGING">Packaging Lines (Blow-molder, Filler, Capper, Packer)</option>
                </select>
              </div>

              <div>
                <label className="form-label">Severity Level</label>
                <select
                  value={newSeverity}
                  onChange={(e) => setNewSeverity(e.target.value)}
                  className="form-input"
                  style={{ backgroundColor: "#FFFFFF" }}
                >
                  <option value="Critical">Critical (CCP / Safety / Regulatory Impact)</option>
                  <option value="High">High (Extended Breakdown / High Scrap)</option>
                  <option value="Medium">Medium (Speed / Performance Degradation)</option>
                </select>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "8px", borderTop: "1px solid var(--border-subtle)", paddingTop: "14px" }}>
                <Button variant="secondary" onClick={() => setIsCreateModalOpen(false)}>
                  Cancel
                </Button>
                <Button variant="primary" type="submit">
                  Launch Investigation
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT RCA MODAL */}
      {editingRca && (
        <div className="modal-backdrop" onClick={() => setEditingRca(null)}>
          <div className="modal-content" style={{ maxWidth: "520px", margin: "16px" }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "16px 20px", borderBottom: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-card-subtle)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <Pencil size={18} color="#0284C7" />
                <h2 style={{ fontSize: "16px", fontWeight: 800, color: "var(--text-primary)", margin: 0 }}>
                  Edit Investigation {editingRca.id}
                </h2>
              </div>
              <button onClick={() => setEditingRca(null)} style={{ background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer" }}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} style={{ padding: "20px", display: "flex", flexDirection: "column", gap: "14px" }}>
              <div>
                <label className="form-label">Problem Statement / Failure Title *</label>
                <input
                  type="text"
                  required
                  value={editingRca.title}
                  onChange={(e) => setEditingRca({ ...editingRca, title: e.target.value })}
                  className="form-input"
                  style={{ backgroundColor: "#FFFFFF" }}
                />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
                <div>
                  <label className="form-label">Operational Stage</label>
                  <select
                    value={editingRca.stage}
                    onChange={(e) => setEditingRca({ ...editingRca, stage: e.target.value })}
                    className="form-select"
                    style={{ backgroundColor: "#FFFFFF" }}
                  >
                    <option value="PROCESSING">Processing Hall</option>
                    <option value="PACKAGING">Packaging Lines</option>
                  </select>
                </div>

                <div>
                  <label className="form-label">Severity Level</label>
                  <select
                    value={editingRca.severity}
                    onChange={(e) => setEditingRca({ ...editingRca, severity: e.target.value })}
                    className="form-select"
                    style={{ backgroundColor: "#FFFFFF" }}
                  >
                    <option value="Critical">Critical</option>
                    <option value="High">High</option>
                    <option value="Medium">Medium</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="form-label">Investigation Status</label>
                <select
                  value={editingRca.status}
                  onChange={(e) => setEditingRca({ ...editingRca, status: e.target.value })}
                  className="form-select"
                  style={{ backgroundColor: "#FFFFFF" }}
                >
                  <option value="Open">Open</option>
                  <option value="In Progress">In Progress</option>
                  <option value="Root Cause Validated">Root Cause Validated</option>
                  <option value="Closed">Closed</option>
                </select>
              </div>

              <div>
                <label className="form-label">Detailed Failure Description / Statement</label>
                <textarea
                  rows={4}
                  value={editingRca.problemStatement}
                  onChange={(e) => setEditingRca({ ...editingRca, problemStatement: e.target.value })}
                  className="form-textarea"
                  style={{ backgroundColor: "#FFFFFF" }}
                />
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "8px", borderTop: "1px solid var(--border-subtle)", paddingTop: "14px" }}>
                <Button variant="secondary" onClick={() => setEditingRca(null)}>
                  Cancel
                </Button>
                <Button variant="primary" type="submit">
                  Save Changes
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 5-WHY & 8D DETAIL MODAL */}
      {selectedRcaDetail && (
        <div className="modal-backdrop" onClick={() => setSelectedRcaDetail(null)}>
          <div className="modal-content" style={{ maxWidth: "700px", margin: "16px", maxHeight: "85vh", overflowY: "auto" }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "16px 20px", borderBottom: "1px solid var(--border-subtle)", backgroundColor: "var(--bg-card-subtle)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <FileText size={18} color="#C89547" />
                <h2 style={{ fontSize: "16px", fontWeight: 800, color: "var(--text-primary)", margin: 0 }}>
                  {selectedRcaDetail.id} — 5-Why & 8D Dossier
                </h2>
              </div>
              <button onClick={() => setSelectedRcaDetail(null)} style={{ background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer" }}>
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: "20px", display: "flex", flexDirection: "column", gap: "16px" }}>
              <div style={{ backgroundColor: "var(--bg-card-subtle)", padding: "12px", borderRadius: "8px", border: "1px solid var(--border-subtle)" }}>
                <div style={{ fontSize: "11px", fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase" }}>Problem Definition</div>
                <div style={{ fontSize: "13px", fontWeight: 700, color: "var(--text-primary)", marginTop: "4px" }}>{selectedRcaDetail.problemStatement}</div>
              </div>

              {/* 5-Why Tree */}
              <div>
                <h3 style={{ fontSize: "13px", fontWeight: 800, color: "var(--text-primary)", marginBottom: "8px" }}>
                  5-Why Causal Tree
                </h3>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {selectedRcaDetail.whyTree?.map((w, idx) => (
                    <div key={w.id} style={{ padding: "8px 12px", borderRadius: "6px", backgroundColor: idx === 4 ? "rgba(5, 150, 105, 0.08)" : "var(--bg-card-subtle)", border: idx === 4 ? "1px solid rgba(5, 150, 105, 0.3)" : "1px solid var(--border-subtle)" }}>
                      <div style={{ fontSize: "11px", fontWeight: 800, color: idx === 4 ? "#059669" : "#8C5B23" }}>
                        Why #{idx + 1}: {w.question}
                      </div>
                      <div style={{ fontSize: "12px", color: "var(--text-primary)", marginTop: "2px" }}>
                        <strong>Answer:</strong> {w.answer || "Investigation in progress"}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* 8D Summary */}
              {selectedRcaDetail.eightD && (
                <div>
                  <h3 style={{ fontSize: "13px", fontWeight: 800, color: "var(--text-primary)", marginBottom: "8px" }}>
                    8D Containment & Permanent Action Summary
                  </h3>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", fontSize: "12px" }}>
                    <div style={{ padding: "8px", backgroundColor: "var(--bg-card-subtle)", borderRadius: "6px" }}>
                      <strong style={{ color: "#8C5B23" }}>D3 Containment:</strong>
                      <div style={{ color: "var(--text-secondary)", marginTop: "2px" }}>{selectedRcaDetail.eightD.d3Containment || "Line stopped; interim containment active."}</div>
                    </div>
                    <div style={{ padding: "8px", backgroundColor: "rgba(5, 150, 105, 0.08)", borderRadius: "6px", border: "1px solid rgba(5, 150, 105, 0.25)" }}>
                      <strong style={{ color: "#059669" }}>D4 Validated Root Cause:</strong>
                      <div style={{ color: "var(--text-primary)", marginTop: "2px", fontWeight: 700 }}>
                        {selectedRcaDetail.eightD?.d4RootCause || selectedRcaDetail.problemStatement || "Root cause validation in progress"}
                      </div>
                    </div>
                    <div style={{ padding: "8px", backgroundColor: "var(--bg-card-subtle)", borderRadius: "6px", gridColumn: "span 2" }}>
                      <strong style={{ color: "#0284C7" }}>D5 Corrective Action (CAPA):</strong>
                      <div style={{ color: "var(--text-secondary)", marginTop: "2px" }}>{selectedRcaDetail.eightD.d5CorrectiveAction || "CAPA action item formulation pending."}</div>
                    </div>
                  </div>
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "8px", borderTop: "1px solid var(--border-subtle)", paddingTop: "14px" }}>
                <Button variant="secondary" onClick={() => setSelectedRcaDetail(null)}>
                  Close Dossier
                </Button>
                {selectedRcaDetail.currentPhase && selectedRcaDetail.currentPhase !== "Event" && selectedRcaDetail.currentPhase !== "Closed" && (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      const r = getPhaseRoute(selectedRcaDetail.currentPhase);
                      setSelectedRcaDetail(null);
                      navigate(r);
                    }}
                  >
                    Go to {selectedRcaDetail.currentPhase}
                  </Button>
                )}
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSelectedRcaDetail(null);
                    navigate("/ci/rca/occurrence");
                  }}
                >
                  Edit 5-Why Answers
                </Button>
                <Button variant="primary" onClick={() => { setSelectedRcaDetail(null); navigate("/ci/capa/corrective"); }}>
                  View CAPA Actions
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { buildApp } from "../src/app.js";
import type { FastifyInstance } from "fastify";

describe("Executive Role Security & Tenant Isolation", () => {
  let app: FastifyInstance;
  const tenantA = "0bf4f354-4e0e-41f3-9974-e24de98d25ff";
  const emptyTenantB = "00000000-0000-4000-8000-000000000099";

  const signToken = (role: string, tenantId = tenantA, isMasterAdmin = false) =>
    app.jwt.sign({
      id: `test-${role}`,
      email: `${role}@maintenx.com`,
      role,
      tenantId,
      isMasterAdmin,
    });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("allows executive, plant_manager, admin, and master_admin to access Executive APIs", async () => {
    for (const role of ["executive", "plant_manager", "admin", "master_admin"]) {
      const token = signToken(role, tenantA, role === "master_admin");
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/executive/dashboard",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.payload);
      expect(body.success).toBe(true);
      expect(body.data).toHaveProperty("productionAttainment");
    }
  });

  it("blocks operator and warehouse from Executive APIs with 403 Forbidden", async () => {
    for (const role of ["operator", "warehouse"]) {
      const token = signToken(role, tenantA, false);
      for (const url of [
        "/api/v1/executive/dashboard",
        "/api/v1/executive/enterprise/kpis",
        "/api/v1/executive/finance/manufacturing",
      ]) {
        const res = await app.inject({
          method: "GET",
          url,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(res.statusCode).toBe(403);
      }
    }
  });

  it("isolates multi-plant KPIs so an empty tenant does not receive another tenant's plants", async () => {
    const tokenB = signToken("executive", emptyTenantB, false);
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/executive/enterprise/kpis",
      headers: {
        authorization: `Bearer ${tokenB}`,
        "x-tenant-id": emptyTenantB,
      },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload);
    expect(body.data.plants).toEqual([]);
  });

  it("preserves AI briefing, reports, notifications, and profile responses for executive", async () => {
    const token = signToken("executive", tenantA, false);
    for (const url of [
      "/api/v1/executive/ai/briefing",
      "/api/v1/executive/reports",
      "/api/v1/executive/notifications",
      "/api/v1/executive/profile",
    ]) {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
    }
  });
});

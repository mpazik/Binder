import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { createMockRuntimeContextWithDb } from "../runtime.mock.ts";
import { createHttpApp } from "./server.ts";
import { findShadowedRoutes } from "./serverModule.ts";

describe("findShadowedRoutes", () => {
  it("every built-in API route is reported as shadowed when a server module has the same routes", async () => {
    const builtInApp = createHttpApp(
      { port: 0, host: "127.0.0.1", staticDir: null },
      await createMockRuntimeContextWithDb(),
    );
    const apiRoutes = builtInApp.routes
      .filter(({ path }) => path.startsWith("/api/"))
      .map(({ method, path }) => ({ method, path }));
    const serverModuleApp = new Hono();
    for (const { method, path } of apiRoutes)
      serverModuleApp.on(method, path, (c) => c.text("custom"));

    expect(apiRoutes).toContainEqual({
      method: "GET",
      path: "/api/transactions/:ref",
    });
    expect(findShadowedRoutes(serverModuleApp)).toEqual(apiRoutes);
  });
});

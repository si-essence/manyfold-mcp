import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXCLUSIONS, OPERATIONS, SOURCE_VERSION, toolNames } from "../src/operations.js";

interface InventoryFile {
  path: string;
  sha256: string;
}

interface InventoryRoute {
  method: string;
  path: string;
  operationId: string;
}

interface Inventory {
  project: string;
  version: string;
  license: string;
  sourceSha256: string;
  routeTreeSha256: string;
  files: InventoryFile[];
  routes: InventoryRoute[];
}

function loadInventory(): Inventory {
  return JSON.parse(
    readFileSync(new URL("../spec/api-inventory.json", import.meta.url), "utf8"),
  ) as Inventory;
}

function treeHash(files: InventoryFile[], routes: InventoryRoute[]): string {
  const lines = [
    ...files.map((file) => `${file.path} ${file.sha256}`),
    ...routes.map((route) => `${route.method} ${route.path} ${route.operationId}`),
  ];
  return createHash("sha256")
    .update(`${lines.join("\n")}\n`)
    .digest("hex");
}

describe("Manyfold inventory", () => {
  const inventory = loadInventory();

  it("pins Manyfold 0.154.3 AGPL and a self-consistent route tree", () => {
    expect(inventory.project).toBe("manyfold3d/manyfold");
    expect(inventory.version).toBe("0.154.3");
    expect(inventory.license).toBe("AGPL-3.0");
    expect(SOURCE_VERSION).toBe("0.154.3");
    expect(inventory.routeTreeSha256).toBe(treeHash(inventory.files, inventory.routes));
    expect(inventory.routes).toHaveLength(36);
    expect(OPERATIONS).toHaveLength(30);
    expect(EXCLUSIONS).toHaveLength(6);
    expect(OPERATIONS.filter((row) => row.write)).toHaveLength(18);
  });

  it("maps or excludes every inventory route exactly once", () => {
    const mapped = new Set(OPERATIONS.map((row) => `${row.method} ${row.path}`));
    const excluded = new Set(EXCLUSIONS.map((row) => `${row.method} ${row.path}`));
    for (const route of inventory.routes) {
      const key = `${route.method} ${route.path}`;
      const inMap = mapped.has(key);
      const inEx = excluded.has(key);
      expect(inMap || inEx, key).toBe(true);
      expect(inMap && inEx, key).toBe(false);
    }
    expect(mapped.size + excluded.size).toBe(inventory.routes.length);
    for (const row of EXCLUSIONS) expect(row.reason.length).toBeGreaterThan(20);
  });

  it("publishes six tools and gates every write", () => {
    expect(toolNames()).toEqual([
      "manyfold_collections",
      "manyfold_creators",
      "manyfold_files",
      "manyfold_groups",
      "manyfold_models",
      "manyfold_uploads",
    ]);
    for (const operation of OPERATIONS) {
      expect(operation.summary.length).toBeGreaterThan(20);
      if (operation.write) expect(operation.warnings[0]).toContain("MANYFOLD_ALLOW_WRITES");
    }
  });
});

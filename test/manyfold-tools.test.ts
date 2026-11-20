import { describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { fillPath } from "../src/json.js";
import { OPERATIONS, type Operation } from "../src/operations.js";
import { REDACTED } from "../src/redact.js";
import { WRITES_DISABLED } from "../src/write-gate.js";
import {
  API_TOKEN,
  CLIENT_SECRET,
  VENDOR,
  bearerHeader,
  jsonFetch,
  jsonResponse,
  runtimeFor,
} from "./harness.js";
import { connectServer } from "./mcp.js";
import { readToolText } from "./result.js";

const TOOL_NAMES = [
  "manyfold_collections",
  "manyfold_creators",
  "manyfold_files",
  "manyfold_groups",
  "manyfold_models",
  "manyfold_uploads",
];
const WRITE_TOOLS = new Set(
  OPERATIONS.filter((operation) => operation.write).map((operation) => operation.tool),
);
const WRITES = OPERATIONS.filter((operation) => operation.write);
const STL = Buffer.from("solid cube\nendsolid cube\n").toString("base64");

function sample(name: string): unknown {
  if (
    name === "id" ||
    name === "creator_id" ||
    name === "model_id" ||
    name === "creatorId" ||
    name === "parentId" ||
    name === "previewFileId"
  ) {
    return "abc123";
  }
  if (name === "filename") return "cube.stl";
  if (name === "name") return "Cube";
  if (name === "contentBase64") return STL;
  if (name === "contentType") return "model/stl";
  if (name === "uploadLength") return 84;
  if (name === "uploadOffset") return 0;
  if (name === "files") return [{ id: "upload1", name: "cube.stl", type: "model/stl", size: 84 }];
  if (name === "collectionIds" || name === "keywords" || name === "addMembers" || name === "tag") {
    return ["dragon"];
  }
  if (name === "sensitive" || name === "presupported" || name === "previewable") return false;
  if (name === "up") return "+z";
  if (name === "page") return 2;
  if (name === "order") return "name";
  return "x";
}

function requiredArgs(operation: Operation): Record<string, unknown> {
  const args: Record<string, unknown> = { action: operation.action };
  for (const field of [...operation.fields, ...operation.bodyFields, ...operation.headerFields]) {
    if (!field.required) continue;
    args[field.name] = sample(field.name);
  }
  if (operation.operationId === "createCollection" || operation.operationId === "createCreator") {
    args["name"] = "Cube";
  }
  return args;
}

async function withClient(
  fetchImpl: typeof fetch,
  extra: NodeJS.ProcessEnv,
  run: (client: Client) => Promise<void>,
): Promise<void> {
  const runtime = runtimeFor(fetchImpl, extra);
  const connected = await connectServer(runtime);
  try {
    await run(connected.client);
  } finally {
    await connected.close();
  }
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ text: string; isError: boolean; json: Record<string, unknown> | null }> {
  const result = readToolText(await client.callTool({ name, arguments: args }));
  expect(result.text).not.toContain(API_TOKEN);
  expect(result.text).not.toContain(encodeURIComponent(API_TOKEN));
  expect(result.text).not.toContain(CLIENT_SECRET);
  if (result.isError) return { ...result, json: null };
  return { ...result, json: JSON.parse(result.text) as Record<string, unknown> };
}

describe("manyfold tools", () => {
  it("publishes every tool with confirm only on write tools", async () => {
    const { fetchImpl } = jsonFetch(() => jsonResponse({}));
    await withClient(fetchImpl, {}, async (client) => {
      const listed = await client.listTools();
      const names = listed.tools.map((tool) => tool.name).sort();
      expect(names).toEqual(TOOL_NAMES);
      for (const tool of listed.tools) {
        expect((tool.description ?? "").trim().length).toBeGreaterThan(40);
        const schema = JSON.stringify(tool.inputSchema);
        expect(schema).toContain("action");
        if (WRITE_TOOLS.has(tool.name)) expect(schema).toContain("confirm");
        else expect(schema).not.toContain("confirm");
      }
    });
  });

  it("sends the vendor type and list filters, and returns Hydra page links", async () => {
    const { fetchImpl, calls } = jsonFetch((captured) => {
      expect(captured.authorization).toBe(bearerHeader());
      expect(captured.accept).toBe(VENDOR);
      expect(captured.redirect).toBe("manual");
      if (captured.url.includes("/models?")) {
        return jsonResponse({
          "@type": "hydra:Collection",
          totalItems: 2,
          member: [{ "@id": "/models/abc123", name: "Cube" }],
          view: {
            "@id": "https://manyfold.test/models?page=2",
            "@type": "hydra:PartialCollectionView",
            first: "https://manyfold.test/models?page=1",
            next: "https://manyfold.test/models?page=3",
            last: "https://manyfold.test/models?page=4",
          },
        });
      }
      return jsonResponse({ "@id": "/models/abc123", name: "Cube" });
    });
    await withClient(fetchImpl, {}, async (client) => {
      const list = await call(client, "manyfold_models", {
        action: "list",
        page: 2,
        order: "updated",
        q: "wing",
        tag: ["dragon", "mini"],
        creator: "maker1",
      });
      expect(list.isError).toBe(false);
      expect(list.json).toMatchObject({ totalItems: 2 });
      const view = list.json?.["view"] as { next?: string };
      expect(view.next).toContain("page=3");
      const got = await call(client, "manyfold_models", { action: "get", id: "abc123" });
      expect(got.json).toMatchObject({ name: "Cube" });
    });
    const listCall = calls.find((item) => item.url.includes("/models?"));
    expect(listCall?.url).toContain("page=2");
    expect(listCall?.url).toContain("order=updated");
    expect(listCall?.url).toContain("q=wing");
    expect(listCall?.url).toContain("tag=dragon");
    expect(listCall?.url).toContain("tag=mini");
    expect(listCall?.url).toContain("creator=maker1");
    expect(calls.some((item) => item.url.includes("/oauth/token"))).toBe(false);
  });

  it("previews every write and sends it only when confirm and MANYFOLD_ALLOW_WRITES are both true", async () => {
    const { fetchImpl, calls } = jsonFetch((captured) => {
      expect(captured.authorization).toBe(bearerHeader());
      if (
        captured.method === "DELETE" ||
        captured.method === "HEAD" ||
        captured.method === "OPTIONS"
      ) {
        return jsonResponse(null, captured.method === "DELETE" ? 204 : 204, {
          location: "https://manyfold.test/upload/upload1",
          "upload-offset": "84",
          "tus-version": "1.0.0",
        });
      }
      if (captured.url.includes("/raw/")) {
        return jsonResponse(Buffer.from("solid cube\n"), 200, { "content-type": "model/stl" });
      }
      return jsonResponse(
        { "@id": "/models/abc123", name: "Cube", location: "/models/abc123" },
        201,
      );
    });
    await withClient(fetchImpl, { MANYFOLD_ALLOW_WRITES: "false" }, async (client) => {
      expect(WRITES.length).toBe(18);
      for (const operation of WRITES) {
        const before = calls.length;
        const preview = await call(client, operation.tool, requiredArgs(operation));
        expect(preview.isError, operation.operationId).toBe(false);
        expect(preview.json).toMatchObject({ executed: false, dry_run: true, blocked: false });
        expect(calls.length, operation.operationId).toBe(before);
        const denied = await call(client, operation.tool, {
          ...requiredArgs(operation),
          confirm: true,
        });
        expect(denied.json).toMatchObject({ executed: false, blocked: true });
        expect(String(denied.json?.["reason"])).toContain(WRITES_DISABLED);
        expect(calls.length, `${operation.operationId} denied`).toBe(before);
      }
    });

    const allowed = jsonFetch((captured) => {
      expect(captured.url).not.toContain(API_TOKEN);
      if (captured.method === "POST" && captured.url.endsWith("/collections")) {
        expect(captured.contentType).toBe(VENDOR);
        expect(captured.body).toMatchObject({ name: "Cube" });
      }
      if (captured.method === "POST" && captured.url.endsWith("/models")) {
        const body = captured.body as { files?: { id: string }[]; keywords?: string[] };
        expect(body.files?.[0]?.id).toBe("upload1");
      }
      if (captured.method === "PUT" && captured.url.includes("/raw/")) {
        expect(captured.contentType).toBe("model/stl");
        expect(captured.accept).toBe(VENDOR);
        expect(new URL(captured.url).pathname).toContain("/raw/cube.stl.manyfold_api_v0");
      }
      if (captured.method === "POST" && captured.url.endsWith("/upload")) {
        expect(captured.headers.get("tus-resumable")).toBe("1.0.0");
        expect(captured.headers.get("upload-length")).toBe("84");
        return jsonResponse(null, 201, { location: "https://manyfold.test/upload/upload1" });
      }
      if (captured.method === "PATCH" && captured.url.includes("/upload/")) {
        expect(captured.contentType).toBe("application/offset+octet-stream");
        expect(captured.headers.get("upload-offset")).toBe("0");
        return jsonResponse(null, 204, { "upload-offset": "84" });
      }
      if (captured.method === "DELETE") return jsonResponse(null, 204);
      return jsonResponse({ "@id": "/collections/abc123", name: "Cube" });
    });
    await withClient(allowed.fetchImpl, { MANYFOLD_ALLOW_WRITES: "true" }, async (client) => {
      for (const operation of WRITES) {
        const args = { ...requiredArgs(operation), confirm: true };
        const result = await call(client, operation.tool, args);
        expect(result.isError, operation.operationId).toBe(false);
        expect(result.json?.["executed"], operation.operationId).toBe(true);
        expect(result.json?.["dry_run"]).toBe(false);
      }
      const paths = allowed.calls.map((item) => `${item.method} ${new URL(item.url).pathname}`);
      for (const operation of WRITES) {
        const path = fillPath(operation.path, {
          id: "abc123",
          creator_id: "abc123",
          model_id: "abc123",
          filename: "cube.stl",
        });
        const suffix = operation.operationId === "replaceRawFile" ? ".manyfold_api_v0" : "";
        expect(paths).toContain(
          `${operation.method} ${`/${path}`.replace(/\/+/g, "/")}${suffix}`,
        );
      }
    });
    expect(allowed.calls).toHaveLength(WRITES.length);
  });

  it("blocks confirmed writes when the allow flag is not the literal true", async () => {
    const { fetchImpl, calls } = jsonFetch(() => jsonResponse({}));
    await withClient(fetchImpl, { MANYFOLD_ALLOW_WRITES: "false" }, async (client) => {
      const result = await call(client, "manyfold_models", {
        action: "delete",
        id: "abc123",
        confirm: true,
      });
      expect(result.json).toMatchObject({ executed: false, blocked: true });
      expect(calls).toHaveLength(0);
    });
  });

  it("rejects unknown fields and the string confirm", async () => {
    const { fetchImpl, calls } = jsonFetch(() => jsonResponse({}));
    await withClient(fetchImpl, {}, async (client) => {
      const unknown = await call(client, "manyfold_models", { action: "list", nope: true });
      expect(unknown.isError).toBe(true);
      expect(unknown.text).toContain("nope");
      const confirm = await call(client, "manyfold_models", {
        action: "delete",
        id: "abc123",
        confirm: "true",
      });
      expect(confirm.isError).toBe(true);
      expect(calls).toHaveLength(0);
    });
  });

  it("surfaces 401, 403, 404, 422, and 429 without leaking the token", async () => {
    const encoded = encodeURIComponent(API_TOKEN);
    const cases = [
      { status: 401, code: "unauthorized" },
      { status: 403, code: "forbidden" },
      { status: 404, code: "not_found" },
      { status: 422, code: "input" },
      { status: 429, code: "rate_limit" },
    ];
    for (const item of cases) {
      const { fetchImpl, calls } = jsonFetch(() =>
        jsonResponse(
          `SIMULATED ${API_TOKEN} ${encoded} ${JSON.stringify(API_TOKEN)}`,
          item.status,
          {
            "retry-after": "2",
          },
        ),
      );
      await withClient(fetchImpl, {}, async (client) => {
        const result = await call(client, "manyfold_models", { action: "get", id: "missing" });
        expect(result.isError).toBe(true);
        expect(result.text).toContain(String(item.status));
        expect(result.text).not.toContain(API_TOKEN);
        expect(result.text).not.toContain(encoded);
        expect(calls).toHaveLength(1);
      });
    }
  });

  it("redacts a password echoed in a successful payload", async () => {
    const password = "mf_echo_password_99";
    const { fetchImpl } = jsonFetch(() =>
      jsonResponse({
        name: "Cube",
        password,
        note: `see ${API_TOKEN}`,
        link: `https://alice:${password}@manyfold.example/models/abc123`,
      }),
    );
    await withClient(fetchImpl, {}, async (client) => {
      const result = await call(client, "manyfold_models", { action: "get", id: "abc123" });
      expect(result.isError).toBe(false);
      expect(result.text).not.toContain(password);
      expect(result.text).not.toContain(API_TOKEN);
      expect(result.text).toContain(REDACTED);
      expect(result.text).toContain("Cube");
    });
  });

  it("downloads a small raw file as base64 and does not send a write for raw", async () => {
    const bytes = Buffer.from("solid cube\n");
    const { fetchImpl, calls } = jsonFetch(() =>
      jsonResponse(bytes, 200, { "content-type": "model/stl" }),
    );
    await withClient(fetchImpl, {}, async (client) => {
      const result = await call(client, "manyfold_files", {
        action: "raw",
        model_id: "abc123",
        filename: "cube.stl",
      });
      expect(result.isError).toBe(false);
      expect(result.json).toMatchObject({
        contentType: "model/stl",
        truncated: false,
        base64: bytes.toString("base64"),
      });
      expect(calls[0]?.accept).toBe("*/*");
      expect(calls[0]?.url).toContain("/models/abc123/raw/cube.stl");
    });
  });
});

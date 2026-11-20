import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ConnectorError } from "../src/errors.js";
import { VENDOR_MEDIA } from "../src/constants.js";
import {
  API_TOKEN,
  CLIENT_ID,
  CLIENT_SECRET,
  MINTED_TOKEN,
  bearerHeader,
  jsonResponse,
  requestUrl,
  runtimeFor,
} from "./harness.js";

describe("HttpClient", () => {
  it("sends the vendor Accept header and a bearer token, never in the URL", async () => {
    const fetchImpl = vi.fn<typeof fetch>((input, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe(bearerHeader());
      expect(headers.get("accept")).toBe(VENDOR_MEDIA);
      expect(requestUrl(input)).not.toContain(API_TOKEN);
      expect(requestUrl(input)).not.toContain(encodeURIComponent(API_TOKEN));
      expect(init?.redirect).toBe("manual");
      return Promise.resolve(jsonResponse({ name: "Cube" }));
    });
    const runtime = runtimeFor(fetchImpl);
    const body = await runtime.client.getJson(
      { path: "models", query: undefined, ttlSec: 0 },
      z.object({ name: z.string() }),
    );
    expect(body.name).toBe("Cube");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("maps 400, 401, 403, 404, 406, 422, 429, and 500 without retry for a static token", async () => {
    const encoded = encodeURIComponent(API_TOKEN);
    const escaped = JSON.stringify(API_TOKEN).slice(1, -1);
    const cases: { status: number; body: unknown; code: string }[] = [
      { status: 400, body: { message: "SIMULATED bad" }, code: "input" },
      { status: 401, body: `SIMULATED unauthorized ${API_TOKEN}`, code: "unauthorized" },
      { status: 403, body: { message: `SIMULATED forbidden ${encoded}` }, code: "forbidden" },
      { status: 404, body: `SIMULATED missing ${escaped}`, code: "not_found" },
      { status: 406, body: "SIMULATED not acceptable", code: "not_acceptable" },
      { status: 422, body: { message: "SIMULATED invalid" }, code: "input" },
      { status: 429, body: `SIMULATED slow ${API_TOKEN}`, code: "rate_limit" },
      { status: 503, body: "SIMULATED down", code: "upstream" },
    ];
    for (const item of cases) {
      const fetchImpl = vi.fn<typeof fetch>(() =>
        Promise.resolve(
          jsonResponse(
            item.body,
            item.status,
            item.status === 429 ? { "retry-after": "3" } : undefined,
          ),
        ),
      );
      const runtime = runtimeFor(fetchImpl);
      try {
        await runtime.client.getJson({ path: "models", query: undefined, ttlSec: 0 }, z.unknown());
        throw new Error(`expected ${item.code}`);
      } catch (error) {
        expect(error).toBeInstanceOf(ConnectorError);
        if (!(error instanceof ConnectorError)) throw error;
        expect(error.code).toBe(item.code);
        expect(error.message).toContain(String(item.status === 503 ? 503 : item.status));
        expect(error.message).not.toContain(API_TOKEN);
        expect(error.message).not.toContain(encoded);
        expect(error.message).not.toContain(escaped);
        if (item.status === 429) expect(error.message).toContain("retry after 3s");
      }
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it("exchanges client credentials and retries once after 401", async () => {
    let apiCalls = 0;
    const fetchImpl = vi.fn<typeof fetch>((input, init) => {
      const url = requestUrl(input);
      if (url.endsWith("/oauth/token")) {
        const headers = new Headers(init?.headers);
        expect(headers.get("content-type")).toContain("application/x-www-form-urlencoded");
        const rawBody = init?.body;
        const body = typeof rawBody === "string" ? rawBody : "";
        expect(body).toContain("grant_type=client_credentials");
        expect(body).toContain("scope=");
        return Promise.resolve(
          jsonResponse({ access_token: MINTED_TOKEN, token_type: "Bearer", expires_in: 7200 }),
        );
      }
      apiCalls += 1;
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe(`Bearer ${MINTED_TOKEN}`);
      expect(url).not.toContain(CLIENT_SECRET);
      expect(url).not.toContain(MINTED_TOKEN);
      if (apiCalls === 1) return Promise.resolve(jsonResponse(`expired ${MINTED_TOKEN}`, 401));
      return Promise.resolve(jsonResponse({ "@id": "/models/abc123", name: "Cube" }));
    });
    const runtime = runtimeFor(fetchImpl, {
      MANYFOLD_TOKEN: undefined,
      MANYFOLD_CLIENT_ID: CLIENT_ID,
      MANYFOLD_CLIENT_SECRET: CLIENT_SECRET,
    });
    const body = await runtime.client.getJson(
      { path: "models/abc123", query: undefined, ttlSec: 0 },
      z.object({ name: z.string() }),
    );
    expect(body.name).toBe("Cube");
    expect(apiCalls).toBe(2);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("redacts the client secret when the token endpoint rejects the grant", async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse(`denied ${CLIENT_SECRET}`, 401)),
    );
    const runtime = runtimeFor(fetchImpl, {
      MANYFOLD_TOKEN: undefined,
      MANYFOLD_CLIENT_ID: CLIENT_ID,
      MANYFOLD_CLIENT_SECRET: CLIENT_SECRET,
    });
    try {
      await runtime.client.getJson({ path: "models", query: undefined, ttlSec: 0 }, z.unknown());
      throw new Error("expected token failure");
    } catch (error) {
      expect(error).toBeInstanceOf(ConnectorError);
      if (!(error instanceof ConnectorError)) throw error;
      expect(error.message).not.toContain(CLIENT_SECRET);
      expect(error.message).not.toContain(encodeURIComponent(CLIENT_SECRET));
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

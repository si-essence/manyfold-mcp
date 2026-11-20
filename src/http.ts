import type { ZodType } from "zod";
import type { TokenSource } from "./auth.js";
import type { BaseUrl } from "./brand.js";
import { TtlCache } from "./cache.js";
import { VENDOR_MEDIA } from "./constants.js";
import { ConnectorError } from "./errors.js";
import type { Logger } from "./log.js";
import type { RateLimiter } from "./rate-limit.js";
import {
  createSecretScope,
  currentSecretScope,
  redact,
  redactUnknown,
  redactUpstream,
  runWithSecretScope,
  type SecretScope,
} from "./redact.js";

const MAX_BODY = 1_000_000;

export type QueryPrimitive = string | number | boolean;
export type QueryValue = QueryPrimitive | readonly QueryPrimitive[];
export type QueryMap = Readonly<Record<string, QueryValue>>;

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

export interface JsonGet {
  path: string;
  query: QueryMap | undefined;
  ttlSec: number;
}

export interface JsonWrite {
  path: string;
  query: QueryMap | undefined;
  body: unknown;
  headers: Readonly<Record<string, string>> | undefined;
}

export interface RawCall {
  method: HttpMethod;
  path: string;
  query: QueryMap | undefined;
  jsonBody: unknown;
  rawBody: Uint8Array | undefined;
  headers: Readonly<Record<string, string>> | undefined;
  accept: string;
  contentType: string | undefined;
}

export interface RawResult {
  status: number;
  headers: Readonly<Record<string, string>>;
  json: unknown;
  bytes: Uint8Array;
}

export interface HttpClientOptions {
  baseUrl: BaseUrl;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  secrets: string[];
  cache: TtlCache;
  limiter: RateLimiter;
  userAgent: string;
  logger: Logger;
  tokens: TokenSource;
  label: string;
  scope: SecretScope;
}

const HEADER_NAMES = [
  "location",
  "upload-offset",
  "upload-length",
  "tus-version",
  "tus-extension",
  "tus-resumable",
  "tus-max-size",
  "content-type",
  "content-length",
];

export class HttpClient {
  private readonly baseUrl: BaseUrl;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly secrets: string[];
  private readonly cache: TtlCache;
  private readonly limiter: RateLimiter;
  private readonly userAgent: string;
  private readonly logger: Logger;
  private readonly tokens: TokenSource;
  private readonly label: string;
  private readonly fallbackScope: SecretScope;

  constructor(options: HttpClientOptions) {
    this.baseUrl = options.baseUrl;
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = options.timeoutMs;
    this.secrets = options.secrets;
    this.cache = options.cache;
    this.limiter = options.limiter;
    this.userAgent = options.userAgent;
    this.logger = options.logger;
    this.tokens = options.tokens;
    this.label = options.label;
    this.fallbackScope = options.scope;
  }

  remember(value: string): void {
    if (value.length === 0 || this.secrets.includes(value)) return;
    this.secrets.push(value);
  }

  async getJson<T>(request: JsonGet, schema: ZodType<T>): Promise<T> {
    return this.withRequest([request.query], async (scope) => {
      const url = this.buildUrl(request.path, request.query);
      const cacheKey = `GET ${url.origin}${url.pathname}${url.search}`;
      if (request.ttlSec > 0) {
        const cached = this.readCache(cacheKey, schema);
        if (cached !== undefined) return cached;
      }
      const result = await this.perform({
        method: "GET",
        path: request.path,
        query: request.query,
        jsonBody: undefined,
        rawBody: undefined,
        headers: undefined,
        accept: VENDOR_MEDIA,
        contentType: undefined,
      });
      return this.accept(cacheKey, request.ttlSec, schema, result.json, scope);
    });
  }

  async postJson<T>(request: JsonWrite, schema: ZodType<T>): Promise<T> {
    return this.sendJson("POST", request, schema);
  }

  async putJson<T>(request: JsonWrite, schema: ZodType<T>): Promise<T> {
    return this.sendJson("PUT", request, schema);
  }

  async patchJson<T>(request: JsonWrite, schema: ZodType<T>): Promise<T> {
    return this.sendJson("PATCH", request, schema);
  }

  async deleteJson<T>(request: JsonWrite, schema: ZodType<T>): Promise<T> {
    return this.sendJson("DELETE", request, schema);
  }

  async exchange(request: RawCall): Promise<RawResult> {
    return this.withRequest([request.query, request.jsonBody, request.headers], async () => {
      return this.perform(request);
    });
  }

  private async sendJson<T>(
    method: HttpMethod,
    request: JsonWrite,
    schema: ZodType<T>,
  ): Promise<T> {
    return this.withRequest([request.body, request.headers, request.query], async (scope) => {
      const result = await this.perform({
        method,
        path: request.path,
        query: request.query,
        jsonBody: request.body,
        rawBody: undefined,
        headers: request.headers,
        accept: VENDOR_MEDIA,
        contentType: request.body === undefined ? undefined : VENDOR_MEDIA,
      });
      const accepted = this.accept(`${method} ${request.path}`, 0, schema, result.json, scope);
      this.cache.clear();
      return accepted;
    });
  }

  private async perform(request: RawCall): Promise<RawResult> {
    const firstToken = await this.tokens.getAccessToken();
    this.remember(firstToken);
    const firstScope = this.adopt(firstToken);
    return runWithSecretScope(firstScope, async () => {
      const first = await this.dispatch(request, firstToken);
      if (first.status !== 401) return this.finish(first, request);
      const renewed = await this.tokens.refresh();
      if (renewed) await first.body?.cancel().catch(() => undefined);
      if (!renewed) return this.finish(first, request);
      const nextToken = await this.tokens.getAccessToken();
      this.remember(nextToken);
      const nextScope = this.adopt(nextToken);
      return runWithSecretScope(nextScope, async () => {
        const second = await this.dispatch(request, nextToken);
        return this.finish(second, request);
      });
    });
  }

  private adopt(token: string): SecretScope {
    this.remember(token);
    return createSecretScope(this.activeScope().all, token);
  }

  private async withRequest<T>(
    extra: readonly unknown[],
    run: (scope: SecretScope) => Promise<T>,
  ): Promise<T> {
    const scope = this.requestScope(extra);
    return runWithSecretScope(scope, () => run(scope));
  }

  private requestScope(extra: readonly unknown[]): SecretScope {
    const active = currentSecretScope(this.fallbackScope);
    if (extra.length === 0) return active;
    return createSecretScope(active.all, ...extra);
  }

  private activeScope(): SecretScope {
    return currentSecretScope(this.fallbackScope);
  }

  private async dispatch(request: RawCall, token: string): Promise<Response> {
    this.limiter.acquire();
    const url = this.buildUrl(request.path, request.query);
    const headers = new Headers();
    headers.set("accept", request.accept);
    headers.set("user-agent", this.userAgent);
    headers.set("authorization", `Bearer ${token}`);
    if (request.contentType !== undefined) headers.set("content-type", request.contentType);
    let body: BodyInit | undefined;
    if (request.rawBody !== undefined) {
      body = Buffer.from(request.rawBody);
      headers.set("content-length", String(request.rawBody.byteLength));
    } else if (request.jsonBody !== undefined) {
      body = this.serializeBody(request.jsonBody);
    }
    if (request.headers !== undefined) {
      for (const [key, value] of Object.entries(request.headers)) {
        if (key.toLowerCase() === "authorization") {
          throw new ConnectorError("input", "authorization cannot be overridden.");
        }
        this.assertNoSecret(value, "Refusing to place a secret in the request.");
        headers.set(key, value);
      }
    }
    try {
      return await this.fetchImpl(url, {
        method: request.method,
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        ...(body === undefined ? {} : { body }),
      });
    } catch (error) {
      if (error instanceof ConnectorError) throw error;
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        const seconds = Math.max(1, Math.round(this.timeoutMs / 1000));
        throw new ConnectorError("timeout", `${this.label} request timed out after ${seconds}s.`);
      }
      const raw = error instanceof Error ? error.message : "network error";
      const safe = redactUpstream(raw, this.activeScope());
      this.logger.error(`${this.label} request failed: ${safe}`);
      throw new ConnectorError("network", `${this.label} request failed: ${safe}`);
    }
  }

  private async finish(response: Response, request: RawCall): Promise<RawResult> {
    if (response.status >= 300 && response.status < 400) {
      throw new ConnectorError(
        "upstream",
        `${this.label} HTTP ${response.status}: refused to follow a redirect.`,
      );
    }
    const bytes = await readLimited(response, this.label);
    const text = Buffer.from(bytes).toString("utf8");
    if (!response.ok) throw this.httpError(response, text);
    if (request.accept === VENDOR_MEDIA) this.rejectHtml(text, response.status);
    const json =
      request.accept === VENDOR_MEDIA ? parseFlexibleBody(text, response.status, this.label) : null;
    const headers = pickHeaders(response);
    let payload = json;
    if (request.accept === VENDOR_MEDIA && headers["location"] !== undefined) {
      if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
        payload = { ...(payload as Record<string, unknown>), location: headers["location"] };
      } else {
        payload = { ok: true, status: response.status, location: headers["location"] };
      }
    }
    return { status: response.status, headers, json: payload, bytes };
  }

  private serializeBody(body: unknown): string {
    let text: string;
    try {
      text = JSON.stringify(body);
    } catch {
      throw new ConnectorError("input", "Request body could not be serialized as JSON.");
    }
    if (text.length > MAX_BODY) {
      throw new ConnectorError("input", "Request body was too large.");
    }
    this.assertNoSecret(text, "Refusing to place a secret in the request.");
    return text;
  }

  private readCache<T>(cacheKey: string, schema: ZodType<T>): T | undefined {
    const cached = this.cache.get(cacheKey);
    if (cached === undefined) return undefined;
    const parsed = schema.safeParse(cached);
    if (parsed.success) return parsed.data;
    this.cache.delete(cacheKey);
    return undefined;
  }

  private accept<T>(
    cacheKey: string,
    ttlSec: number,
    schema: ZodType<T>,
    json: unknown,
    scope: SecretScope,
  ): T {
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new ConnectorError(
        "upstream",
        `${this.label} response did not match the expected shape.`,
      );
    }
    if (ttlSec > 0) {
      const safe = schema.safeParse(redactUnknown(parsed.data, scope));
      if (!safe.success) {
        throw new ConnectorError(
          "upstream",
          `${this.label} response could not be returned safely.`,
        );
      }
      this.cache.set(cacheKey, safe.data, ttlSec);
      return safe.data;
    }
    return parsed.data;
  }

  private rejectHtml(text: string, status: number): void {
    if (/<!doctype html|<html[\s>]/i.test(text)) {
      throw new ConnectorError(
        "upstream",
        `${this.label} HTTP ${status}: the service returned an error page instead of JSON.`,
      );
    }
  }

  private buildUrl(path: string, query: QueryMap | undefined): URL {
    if (
      path.length === 0 ||
      path.startsWith("/") ||
      path.includes("?") ||
      path.includes("#") ||
      path.includes("\\") ||
      path.includes("..")
    ) {
      throw new ConnectorError("input", "Request path must be a relative path.");
    }
    this.assertNoSecret(path, "Refusing to place a secret in the request URL.");
    const base = new URL(`${this.baseUrl}/`);
    const url = new URL(path, base);
    if (url.origin !== base.origin) {
      throw new ConnectorError("input", "Request path must stay on the configured base URL.");
    }
    if (query !== undefined) {
      for (const key of Object.keys(query).sort()) {
        const value = query[key];
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const item of value) {
            const text = String(item);
            this.assertNoSecret(text, "Refusing to place a secret in the request URL.");
            url.searchParams.append(key, text);
          }
        } else {
          const text = String(value);
          this.assertNoSecret(text, "Refusing to place a secret in the request URL.");
          url.searchParams.set(key, text);
        }
      }
    }
    return url;
  }

  private assertNoSecret(value: string, message: string): void {
    for (const secret of this.secrets) {
      if (
        secret.length >= 8 &&
        (value.includes(secret) || value.includes(encodeURIComponent(secret)))
      ) {
        this.logger.error(message);
        throw new ConnectorError("config", message);
      }
    }
  }

  private httpError(response: Response, text: string): ConnectorError {
    const snippet = redactUpstream(text, this.activeScope());
    const detail = snippet.length > 0 ? `: ${snippet}` : "";
    const status = response.status;
    if (status === 400 || status === 422) {
      return new ConnectorError("input", `${this.label} HTTP ${status}${detail}`);
    }
    if (status === 401) {
      return new ConnectorError("unauthorized", `${this.label} HTTP 401${detail}`);
    }
    if (status === 403) {
      return new ConnectorError("forbidden", `${this.label} HTTP 403${detail}`);
    }
    if (status === 404) {
      return new ConnectorError("not_found", `${this.label} HTTP 404${detail}`);
    }
    if (status === 406) {
      return new ConnectorError("not_acceptable", `${this.label} HTTP 406${detail}`);
    }
    if (status === 409) {
      return new ConnectorError("conflict", `${this.label} HTTP 409${detail}`);
    }
    if (status === 429) {
      const retry = retryAfterSeconds(response);
      const wait = retry === null ? "" : ` retry after ${retry}s`;
      return new ConnectorError("rate_limit", `${this.label} HTTP 429${detail}${wait}`, retry);
    }
    if (status >= 500) {
      this.logger.error(`${this.label} HTTP ${status}${detail}`);
      return new ConnectorError("upstream", `${this.label} HTTP ${status} server error${detail}`);
    }
    this.logger.error(`${this.label} HTTP ${status}${detail}`);
    return new ConnectorError("upstream", `${this.label} HTTP ${status}${detail}`);
  }
}

function pickHeaders(response: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of HEADER_NAMES) {
    const value = response.headers.get(name);
    if (value !== null && value.length > 0) out[name] = value;
  }
  return out;
}

function parseFlexibleBody(text: string, status: number, label: string): unknown {
  if (text.trim().length === 0) {
    return { ok: true, status };
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ConnectorError("upstream", `${label} returned non-JSON (HTTP ${status}).`);
  }
}

async function readLimited(response: Response, label: string): Promise<Uint8Array> {
  const declared = response.headers.get("content-length");
  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > MAX_BODY) {
    await response.body?.cancel().catch(() => undefined);
    throw new ConnectorError("upstream", `${label} response was too large to parse.`);
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new ConnectorError("upstream", `${label} response could not be read.`);
  }
  if (bytes.byteLength > MAX_BODY) {
    throw new ConnectorError("upstream", `${label} response was too large to parse.`);
  }
  return bytes;
}

function retryAfterSeconds(response: Response): number | null {
  const raw = response.headers.get("retry-after");
  if (raw === null) return null;
  if (/^[0-9]+$/.test(raw)) {
    const seconds = Number(raw);
    return seconds > 0 ? seconds : null;
  }
  const when = Date.parse(raw);
  if (Number.isNaN(when)) return null;
  return Math.max(1, Math.ceil((when - Date.now()) / 1000));
}

export function redactText(text: string, scope: SecretScope): string {
  return redact(text, scope.maskable);
}

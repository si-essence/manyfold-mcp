import { loadConfig } from "../src/config.js";
import { createRuntime, type Runtime } from "../src/runtime.js";

export const API_TOKEN = 'mf_"secret/key+value=99';
export const CLIENT_ID = "mf_client_id_000099";
export const CLIENT_SECRET = "mf_client_secret_00099";
export const MINTED_TOKEN = "mf_minted_token_000099";
export const BASE = "https://manyfold.test";

export function env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    MANYFOLD_URL: BASE,
    MANYFOLD_TOKEN: API_TOKEN,
    MANYFOLD_CACHE_TTL_SEC: "0",
    MANYFOLD_ALLOW_WRITES: "true",
    ...extra,
  };
}

export function runtimeFor(
  fetchImpl: typeof fetch,
  extra: NodeJS.ProcessEnv = {},
  now?: () => number,
): Runtime {
  return createRuntime(loadConfig(env(extra), []), {
    fetchImpl,
    ...(now === undefined ? {} : { now }),
  });
}

export function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

export interface CapturedRequest {
  method: string;
  url: string;
  authorization: string | null;
  accept: string | null;
  contentType: string | null;
  redirect: RequestRedirect | undefined;
  body: unknown;
  headers: Headers;
}

export function capturedFrom(input: RequestInfo | URL, init?: RequestInit): CapturedRequest {
  const headers = new Headers(init?.headers);
  let body: unknown;
  if (init?.body === undefined) body = undefined;
  else if (typeof init.body === "string") {
    try {
      body = JSON.parse(init.body) as unknown;
    } catch {
      body = init.body;
    }
  } else if (init.body instanceof Uint8Array) {
    body = Buffer.from(init.body).toString("base64");
  } else body = init.body;
  return {
    method: init?.method ?? "GET",
    url: requestUrl(input),
    authorization: headers.get("authorization"),
    accept: headers.get("accept"),
    contentType: headers.get("content-type"),
    redirect: init?.redirect,
    body,
    headers,
  };
}

export function jsonFetch(impl: (captured: CapturedRequest) => Response | Promise<Response>): {
  fetchImpl: typeof fetch;
  calls: CapturedRequest[];
} {
  const calls: CapturedRequest[] = [];
  const fetchImpl: typeof fetch = (input, init) => {
    const captured = capturedFrom(input, init);
    calls.push(captured);
    return Promise.resolve(impl(captured));
  };
  return { fetchImpl, calls };
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  const extra = headers ?? {};
  if (body === null || body === undefined) {
    return new Response(null, { status, headers: extra });
  }
  if (typeof body === "string") {
    return new Response(body, {
      status,
      headers: { "content-type": "text/plain", ...extra },
    });
  }
  if (body instanceof Uint8Array) {
    return new Response(Buffer.from(body), { status, headers: extra });
  }
  return Response.json(body, { status, headers: extra });
}

export function bearerHeader(token = API_TOKEN): string {
  return `Bearer ${token}`;
}

export const VENDOR = "application/vnd.manyfold.v0+json";

import { readFileSync } from "node:fs";
import { z } from "zod";
import { brandBaseUrl, brandSecret, type BaseUrl, type Secret } from "./brand.js";
import { CONNECTOR_NAME, CONNECTOR_VERSION, DEFAULT_SCOPES } from "./constants.js";
import { ConnectorError } from "./errors.js";
import { MIN_CONFIG_SECRET } from "./redact.js";
import { fixedError } from "./zod-messages.js";

const invalid = fixedError("invalid");

const secretField = z
  .string({ error: invalid })
  .min(MIN_CONFIG_SECRET, { error: invalid })
  .max(4096, { error: invalid });

const EnvSchema = z.object({
  MANYFOLD_URL: z.url({ error: invalid }),
  MANYFOLD_TOKEN: secretField.optional(),
  MANYFOLD_CLIENT_ID: z
    .string({ error: invalid })
    .min(1, { error: invalid })
    .max(256, { error: invalid })
    .optional(),
  MANYFOLD_CLIENT_SECRET: secretField.optional(),
  MANYFOLD_SCOPES: z
    .string({ error: invalid })
    .trim()
    .min(1, { error: invalid })
    .max(200, { error: invalid })
    .optional(),
  MANYFOLD_ALLOW_WRITES: z.string({ error: invalid }).optional(),
  MANYFOLD_PER_MINUTE: z
    .string({ error: invalid })
    .regex(/^[0-9]+$/, { error: invalid })
    .optional(),
  MANYFOLD_TIMEOUT_MS: z
    .string({ error: invalid })
    .regex(/^[0-9]+$/, { error: invalid })
    .optional(),
  MANYFOLD_CONTACT: z
    .string({ error: invalid })
    .trim()
    .min(1, { error: invalid })
    .max(120, { error: invalid })
    .optional(),
  MCP_TRANSPORT: z.enum(["stdio", "http"], { error: invalid }).optional(),
  PORT: z
    .string({ error: invalid })
    .regex(/^[0-9]+$/, { error: invalid })
    .optional(),
  MANYFOLD_CACHE_TTL_SEC: z
    .string({ error: invalid })
    .regex(/^[0-9]+$/, { error: invalid })
    .optional(),
});

export interface Config {
  secret: Secret;
  extraSecrets: readonly string[];
  baseUrl: BaseUrl;
  staticToken: Secret | undefined;
  clientId: string | undefined;
  clientSecret: Secret | undefined;
  scopes: string;
  allowWrites: boolean;
  perMinute: number;
  timeoutMs: number;
  contact: string;
  transport: "stdio" | "http";
  port: number;
  cacheTtlSec: number;
  userAgent: string;
}

function hasControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function blank(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function read(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return blank(env[name]);
}

function issueSummary(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path =
        issue.path.length === 0 ? "(root)" : issue.path.map((part) => String(part)).join(".");
      return `${path} (${issue.code})`;
    })
    .join("; ");
}

function boundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  field: string,
): number {
  if (raw === undefined) return fallback;
  const parsed = z.number().int().min(min).max(max).safeParse(Number(raw));
  if (!parsed.success) {
    throw new ConnectorError("config", `Invalid environment: ${field} (out_of_range).`);
  }
  return parsed.data;
}

function userAgentFor(contact: string): string {
  const clean = contact
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 120);
  return `${CONNECTOR_NAME}/${CONNECTOR_VERSION} (${clean.length > 0 ? clean : "contact@example.com"})`;
}

function normalizeBaseUrl(value: string): BaseUrl {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConnectorError("config", "Invalid environment: MANYFOLD_URL (invalid_url).");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConnectorError("config", "Invalid environment: MANYFOLD_URL (invalid_url).");
  }
  if (url.username !== "" || url.password !== "") {
    throw new ConnectorError("config", "Invalid environment: MANYFOLD_URL (userinfo).");
  }
  if (url.search !== "" || url.hash !== "") {
    throw new ConnectorError("config", "Invalid environment: MANYFOLD_URL (query_or_hash).");
  }
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path !== "/") {
    throw new ConnectorError(
      "config",
      "Invalid environment: MANYFOLD_URL (origin_only). Pass the origin only. The client adds paths such as /models.",
    );
  }
  return brandBaseUrl(url.origin);
}

function readSecretFile(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const filePath = read(env, name);
  if (filePath === undefined) return undefined;
  try {
    const text = readFileSync(filePath, "utf8").trim();
    return text.length === 0 ? undefined : text;
  } catch {
    throw new ConnectorError("config", `Invalid environment: ${name} (unreadable).`);
  }
}

export function loadConfig(env: NodeJS.ProcessEnv, argv: readonly string[]): Config {
  const urlRaw = read(env, "MANYFOLD_URL");
  if (urlRaw === undefined) {
    throw new ConnectorError(
      "config",
      "Invalid environment: MANYFOLD_URL (required). Set it to the Manyfold origin, for example http://127.0.0.1:3214.",
    );
  }
  const token = read(env, "MANYFOLD_TOKEN") ?? readSecretFile(env, "MANYFOLD_TOKEN_FILE");
  const clientId = read(env, "MANYFOLD_CLIENT_ID");
  const clientSecret =
    read(env, "MANYFOLD_CLIENT_SECRET") ?? readSecretFile(env, "MANYFOLD_CLIENT_SECRET_FILE");
  if ((clientId === undefined) !== (clientSecret === undefined)) {
    throw new ConnectorError(
      "config",
      "Invalid environment: MANYFOLD_CLIENT_ID and MANYFOLD_CLIENT_SECRET must be set together.",
    );
  }
  if (token === undefined && (clientId === undefined || clientSecret === undefined)) {
    throw new ConnectorError(
      "config",
      "Invalid environment: MANYFOLD_TOKEN (required). MANYFOLD_TOKEN_FILE is accepted. Or set MANYFOLD_CLIENT_ID and MANYFOLD_CLIENT_SECRET (or MANYFOLD_CLIENT_SECRET_FILE) for the client_credentials grant.",
    );
  }

  const parsed = EnvSchema.safeParse({
    MANYFOLD_URL: urlRaw,
    MANYFOLD_TOKEN: token,
    MANYFOLD_CLIENT_ID: clientId,
    MANYFOLD_CLIENT_SECRET: clientSecret,
    MANYFOLD_SCOPES: read(env, "MANYFOLD_SCOPES"),
    MANYFOLD_ALLOW_WRITES: read(env, "MANYFOLD_ALLOW_WRITES"),
    MANYFOLD_PER_MINUTE: read(env, "MANYFOLD_PER_MINUTE"),
    MANYFOLD_TIMEOUT_MS: read(env, "MANYFOLD_TIMEOUT_MS"),
    MANYFOLD_CONTACT: read(env, "MANYFOLD_CONTACT"),
    MCP_TRANSPORT: read(env, "MCP_TRANSPORT"),
    PORT: read(env, "PORT"),
    MANYFOLD_CACHE_TTL_SEC: read(env, "MANYFOLD_CACHE_TTL_SEC"),
  });
  if (!parsed.success) {
    throw new ConnectorError("config", `Invalid environment: ${issueSummary(parsed.error)}.`);
  }
  const data = parsed.data;
  const scopes = data.MANYFOLD_SCOPES ?? DEFAULT_SCOPES;
  if (hasControlChar(scopes) || scopes.split(/\s+/).some((part) => part.length === 0)) {
    throw new ConnectorError("config", "Invalid environment: MANYFOLD_SCOPES (invalid).");
  }
  for (const [field, value] of [
    ["MANYFOLD_TOKEN", token],
    ["MANYFOLD_CLIENT_ID", clientId],
    ["MANYFOLD_CLIENT_SECRET", clientSecret],
  ] as const) {
    if (value !== undefined && hasControlChar(value)) {
      throw new ConnectorError("config", `Invalid environment: ${field} (control_character).`);
    }
  }
  const primary = token ?? clientSecret;
  if (primary === undefined) {
    throw new ConnectorError("config", "Invalid environment: MANYFOLD_TOKEN (required).");
  }
  const secret = brandSecret(primary);
  const baseUrl = normalizeBaseUrl(data.MANYFOLD_URL);
  const contact = data.MANYFOLD_CONTACT ?? "contact@example.com";
  if (hasControlChar(contact)) {
    throw new ConnectorError(
      "config",
      "Invalid environment: MANYFOLD_CONTACT (control_character).",
    );
  }
  const userAgent = userAgentFor(contact);
  const extraSecrets: string[] = [];
  if (token !== undefined && token !== secret) extraSecrets.push(token);
  if (clientSecret !== undefined) extraSecrets.push(clientSecret);
  if (clientId !== undefined && clientId.length >= MIN_CONFIG_SECRET) extraSecrets.push(clientId);
  const banned = [secret, ...extraSecrets];
  if (banned.some((value) => baseUrl.includes(value))) {
    throw new ConnectorError("config", "Invalid environment: MANYFOLD_URL (contains_secret).");
  }
  if (banned.some((value) => contact.includes(value) || userAgent.includes(value))) {
    throw new ConnectorError("config", "Invalid environment: MANYFOLD_CONTACT (contains_secret).");
  }
  const envTransport = data.MCP_TRANSPORT ?? "stdio";
  const transport = argv.includes("--http") ? "http" : envTransport;
  return {
    secret,
    extraSecrets,
    baseUrl,
    staticToken: token === undefined ? undefined : brandSecret(token),
    clientId,
    clientSecret: clientSecret === undefined ? undefined : brandSecret(clientSecret),
    scopes,
    allowWrites: data.MANYFOLD_ALLOW_WRITES === "true",
    perMinute: boundedInt(data.MANYFOLD_PER_MINUTE, 30, 1, 10_000, "MANYFOLD_PER_MINUTE"),
    timeoutMs: boundedInt(data.MANYFOLD_TIMEOUT_MS, 20_000, 100, 120_000, "MANYFOLD_TIMEOUT_MS"),
    contact,
    transport,
    port: boundedInt(data.PORT, 3214, 1, 65_535, "PORT"),
    cacheTtlSec: boundedInt(data.MANYFOLD_CACHE_TTL_SEC, 0, 0, 86_400, "MANYFOLD_CACHE_TTL_SEC"),
    userAgent,
  };
}

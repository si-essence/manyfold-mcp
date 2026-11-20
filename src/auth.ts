import { z } from "zod";
import type { BaseUrl, Secret } from "./brand.js";
import { TOKEN_PATH } from "./constants.js";
import { ConnectorError } from "./errors.js";
import type { Logger } from "./log.js";
import { redactUpstream, type SecretScope } from "./redact.js";

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().optional(),
  scope: z.unknown().optional(),
  created_at: z.number().optional(),
});

export interface TokenSource {
  getAccessToken(): Promise<Secret>;
  /** Mint a replacement bearer after HTTP 401. False when the credential cannot be renewed. */
  refresh(): Promise<boolean>;
}

export interface OAuthClientOptions {
  baseUrl: BaseUrl;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  userAgent: string;
  logger: Logger;
  scopeText: string;
  staticToken: Secret | undefined;
  clientId: string | undefined;
  clientSecret: Secret | undefined;
  onSecret: (value: string) => void;
  secretScope: () => SecretScope;
}

/**
 * Bearer token, or OAuth2 client_credentials against /oauth/token.
 * A pre-issued token is used first. On 401, client credentials mint a new token once.
 */
export class OAuthClient implements TokenSource {
  private readonly baseUrl: BaseUrl;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly userAgent: string;
  private readonly logger: Logger;
  private readonly scopeText: string;
  private readonly staticToken: Secret | undefined;
  private readonly clientId: string | undefined;
  private readonly clientSecret: Secret | undefined;
  private readonly onSecret: (value: string) => void;
  private readonly secretScope: () => SecretScope;
  private accessToken: Secret | undefined;
  private fromExchange = false;
  private inflight: Promise<Secret> | undefined;

  constructor(options: OAuthClientOptions) {
    this.baseUrl = options.baseUrl;
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = options.timeoutMs;
    this.userAgent = options.userAgent;
    this.logger = options.logger;
    this.scopeText = options.scopeText;
    this.staticToken = options.staticToken;
    this.clientId = options.clientId;
    this.clientSecret = options.clientSecret;
    this.onSecret = options.onSecret;
    this.secretScope = options.secretScope;
    if (options.staticToken !== undefined) {
      this.accessToken = options.staticToken;
      this.onSecret(options.staticToken);
    }
  }

  async getAccessToken(): Promise<Secret> {
    if (this.accessToken !== undefined) return this.accessToken;
    if (this.inflight !== undefined) return this.inflight;
    this.inflight = this.exchange();
    try {
      return await this.inflight;
    } finally {
      this.inflight = undefined;
    }
  }

  async refresh(): Promise<boolean> {
    if (this.clientId === undefined || this.clientSecret === undefined) return false;
    if (this.inflight !== undefined) {
      try {
        await this.inflight;
        return this.fromExchange;
      } catch {
        return false;
      }
    }
    this.accessToken = undefined;
    this.inflight = this.exchange();
    try {
      await this.inflight;
      return true;
    } catch (error) {
      this.logger.error(
        error instanceof Error
          ? `Manyfold token refresh failed: ${error.message}`
          : "token refresh failed",
      );
      return false;
    } finally {
      this.inflight = undefined;
    }
  }

  private async exchange(): Promise<Secret> {
    if (this.clientId === undefined || this.clientSecret === undefined) {
      if (this.staticToken !== undefined) return this.staticToken;
      throw new ConnectorError(
        "config",
        "Manyfold has no access token. Set MANYFOLD_TOKEN or MANYFOLD_CLIENT_ID and MANYFOLD_CLIENT_SECRET.",
      );
    }
    const body = new URLSearchParams();
    body.set("grant_type", "client_credentials");
    body.set("client_id", this.clientId);
    body.set("client_secret", this.clientSecret);
    body.set("scope", this.scopeText);
    const url = new URL(TOKEN_PATH, `${this.baseUrl}/`);
    if (url.origin !== new URL(`${this.baseUrl}/`).origin) {
      throw new ConnectorError("config", "OAuth token path must stay on the configured base URL.");
    }
    const headers = new Headers();
    headers.set("accept", "application/json");
    headers.set("content-type", "application/x-www-form-urlencoded");
    headers.set("user-agent", this.userAgent);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: body.toString(),
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        const seconds = Math.max(1, Math.round(this.timeoutMs / 1000));
        throw new ConnectorError("timeout", `Manyfold token request timed out after ${seconds}s.`);
      }
      const raw = error instanceof Error ? error.message : "network error";
      throw new ConnectorError(
        "network",
        `Manyfold token request failed: ${redactUpstream(raw, this.secretScope())}`,
      );
    }
    if (response.status >= 300 && response.status < 400) {
      throw new ConnectorError("upstream", "Manyfold token request refused a redirect.");
    }
    const text = await response.text();
    if (!response.ok) {
      const detail = redactUpstream(text, this.secretScope());
      const suffix = detail.length > 0 ? `: ${detail}` : "";
      if (response.status === 401 || response.status === 403) {
        throw new ConnectorError(
          "unauthorized",
          `Manyfold HTTP ${response.status} on token${suffix}`,
        );
      }
      throw new ConnectorError("upstream", `Manyfold HTTP ${response.status} on token${suffix}`);
    }
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      throw new ConnectorError("upstream", "Manyfold token response was not JSON.");
    }
    const parsed = tokenResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new ConnectorError(
        "upstream",
        "Manyfold token response did not include an access token.",
      );
    }
    const token = parsed.data.access_token as Secret;
    this.accessToken = token;
    this.fromExchange = true;
    this.onSecret(token);
    return token;
  }
}

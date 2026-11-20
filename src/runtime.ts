import { OAuthClient } from "./auth.js";
import { TtlCache } from "./cache.js";
import type { Config } from "./config.js";
import { CONNECTOR_NAME } from "./constants.js";
import { HttpClient } from "./http.js";
import { bindLogger, createLogger, type Logger } from "./log.js";
import { SlidingWindowLimiter } from "./rate-limit.js";
import { createSecretScope, currentSecretScope, type SecretScope } from "./redact.js";

export interface Runtime {
  config: Config;
  client: HttpClient;
  secrets: readonly string[];
  scope: SecretScope;
  logger: Logger;
  cacheTtlSec: number;
}

export interface RuntimeOverrides {
  fetchImpl?: typeof fetch;
  now?: () => number;
  logger?: Logger;
}

export function createRuntime(config: Config, overrides: RuntimeOverrides = {}): Runtime {
  const now = overrides.now ?? Date.now;
  const secrets: string[] = [config.secret, ...config.extraSecrets];
  const scope = createSecretScope(secrets);
  const logger = overrides.logger ? bindLogger(overrides.logger, scope) : createLogger(scope);
  const fetchImpl = overrides.fetchImpl ?? fetch;
  const tokens = new OAuthClient({
    baseUrl: config.baseUrl,
    fetchImpl,
    timeoutMs: config.timeoutMs,
    userAgent: config.userAgent,
    logger,
    scopeText: config.scopes,
    staticToken: config.staticToken,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    onSecret: (value) => {
      if (value.length > 0 && !secrets.includes(value)) secrets.push(value);
    },
    secretScope: () => currentSecretScope(scope),
  });
  const client = new HttpClient({
    baseUrl: config.baseUrl,
    fetchImpl,
    timeoutMs: config.timeoutMs,
    secrets,
    cache: new TtlCache(now),
    limiter: new SlidingWindowLimiter(config.perMinute, 60_000, now),
    userAgent: config.userAgent,
    logger,
    tokens,
    label: CONNECTOR_NAME,
    scope,
  });
  return {
    config,
    client,
    secrets,
    scope,
    logger,
    cacheTtlSec: config.cacheTtlSec,
  };
}

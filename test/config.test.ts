import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { ConnectorError } from "../src/errors.js";

const base = {
  MANYFOLD_URL: "http://127.0.0.1:3214",
  MANYFOLD_TOKEN: "mf_throwawaytoken99",
};

describe("loadConfig", () => {
  it("requires an origin and a token or client credentials", () => {
    expect(() => loadConfig({}, [])).toThrow(/MANYFOLD_URL/);
    expect(() => loadConfig({ MANYFOLD_URL: base.MANYFOLD_URL }, [])).toThrow(/MANYFOLD_TOKEN/);
  });

  it("rejects userinfo, a path, and non-literal write flags", () => {
    expect(() =>
      loadConfig({ ...base, MANYFOLD_URL: "http://user:pass@127.0.0.1:3214" }, []),
    ).toThrow(/userinfo/);
    expect(() => loadConfig({ ...base, MANYFOLD_URL: "http://127.0.0.1:3214/api" }, [])).toThrow(
      /origin_only/,
    );
    expect(loadConfig({ ...base, MANYFOLD_ALLOW_WRITES: "TRUE" }, []).allowWrites).toBe(false);
    expect(loadConfig({ ...base, MANYFOLD_ALLOW_WRITES: "true" }, []).allowWrites).toBe(true);
  });

  it("reads MANYFOLD_TOKEN_FILE when MANYFOLD_TOKEN is unset", () => {
    const dir = mkdtempSync(join(tmpdir(), "manyfold-token-"));
    const file = join(dir, "token");
    writeFileSync(file, "mf_filetoken000099\n", { mode: 0o600 });
    const config = loadConfig({ MANYFOLD_URL: base.MANYFOLD_URL, MANYFOLD_TOKEN_FILE: file }, []);
    expect(config.staticToken).toBe("mf_filetoken000099");
    expect(config.secret).toBe("mf_filetoken000099");
    expect(config.baseUrl).toBe("http://127.0.0.1:3214");
  });

  it("reads a client secret file and keeps both credentials", () => {
    const dir = mkdtempSync(join(tmpdir(), "manyfold-secret-"));
    const file = join(dir, "secret");
    writeFileSync(file, "mf_client_secret_file99\n", { mode: 0o600 });
    const config = loadConfig(
      {
        MANYFOLD_URL: base.MANYFOLD_URL,
        MANYFOLD_CLIENT_ID: "mf_client_id_000099",
        MANYFOLD_CLIENT_SECRET_FILE: file,
      },
      [],
    );
    expect(config.clientId).toBe("mf_client_id_000099");
    expect(config.clientSecret).toBe("mf_client_secret_file99");
    expect(config.staticToken).toBeUndefined();
    expect(config.scopes).toContain("write");
    expect(config.extraSecrets).toContain("mf_client_secret_file99");
  });

  it("rejects a client id without a secret", () => {
    expect(() =>
      loadConfig({ MANYFOLD_URL: base.MANYFOLD_URL, MANYFOLD_CLIENT_ID: "only-id" }, []),
    ).toThrow(/together/);
  });

  it("does not echo a rejected token", () => {
    try {
      loadConfig({ ...base, MANYFOLD_TOKEN: "bad\ntoken" }, []);
      throw new Error("expected config error");
    } catch (error) {
      expect(error).toBeInstanceOf(ConnectorError);
      if (!(error instanceof ConnectorError)) throw error;
      expect(error.message).not.toContain("bad");
      expect(error.message).toContain("control_character");
    }
  });
});

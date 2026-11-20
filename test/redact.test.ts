import { describe, expect, it } from "vitest";
import { createSecretScope, redact, redactUnknown, REDACTED } from "../src/redact.js";
import { API_TOKEN, CLIENT_SECRET } from "./harness.js";

describe("config secret redaction", () => {
  it("redacts tokens, client secrets, passwords, and URL userinfo", () => {
    const payload = {
      name: "Cube",
      password: "mf_password_value_99",
      client_secret: CLIENT_SECRET,
      note: `token ${API_TOKEN}`,
      link: `https://alice-owner:${CLIENT_SECRET}@manyfold.example/models`,
    };
    const scope = createSecretScope([API_TOKEN, CLIENT_SECRET], payload);
    const shown = JSON.stringify(redactUnknown(payload, scope));
    expect(shown).not.toContain(API_TOKEN);
    expect(shown).not.toContain(CLIENT_SECRET);
    expect(shown).not.toContain("mf_password_value_99");
    expect(shown).toContain("Cube");
    const parsed = JSON.parse(shown) as { password: string; client_secret: string; link: string };
    expect(parsed.password).toBe(REDACTED);
    expect(parsed.client_secret).toBe(REDACTED);
    expect(parsed.link).toContain(`${REDACTED}@`);
  });

  it("masks exact, percent-encoded, and JSON-escaped forms", () => {
    const scope = createSecretScope([API_TOKEN, CLIENT_SECRET]);
    const escaped = JSON.stringify(API_TOKEN).slice(1, -1);
    const text = `exact ${API_TOKEN} enc ${encodeURIComponent(CLIENT_SECRET)} json ${escaped} user https://token:${API_TOKEN}@manyfold.example/oauth/token`;
    const shown = redact(text, scope.maskable);
    expect(shown).not.toContain(API_TOKEN);
    expect(shown).not.toContain(encodeURIComponent(CLIENT_SECRET));
    expect(shown).not.toContain(escaped);
    expect(shown).toContain(`${REDACTED}@`);
  });
});

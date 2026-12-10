import { expect, test } from "bun:test";
import { redactSensitiveText, redactStructuredText, sanitizeStructuredValue } from "../src/state/redaction";

test("structured redaction replaces sensitive key values without matching harmless fields", () => {
  const value = {
    password: "example-custom-password",
    token: "custom-secret-value",
    nested: { client_secret: "dummy-value", safe_name: "Example" },
    items: [{ api_key: "synthetic-key", status: "ready" }],
    note: "A normal status message",
    token_count: 42,
  };
  expect(sanitizeStructuredValue(value)).toEqual({
    password: "[REDACTED]",
    token: "[REDACTED]",
    nested: { client_secret: "[REDACTED]", safe_name: "Example" },
    items: [{ api_key: "[REDACTED]", status: "ready" }],
    note: "A normal status message",
    token_count: 42,
  });
});

test("quoted JSON MCP text is parsed and redacted while credential patterns remain covered", () => {
  expect(redactStructuredText('{"Token":"custom-value","token_count":42,"note":"A normal status"}'))
    .toBe('{"Token":"[REDACTED]","token_count":42,"note":"A normal status"}');
  expect(redactSensitiveText("Authorization: Bearer abcdefghijklmnop"))
    .toContain("[REDACTED]");
  expect(redactSensitiveText("-----BEGIN PRIVATE KEY-----\nsynthetic\n-----END PRIVATE KEY-----"))
    .toContain("[REDACTED_PRIVATE_KEY]");
});

test("structured redaction bounds depth, node count, and total characters", () => {
  let deep: Record<string, unknown> = { password: "synthetic" };
  for (let index = 0; index < 40; index += 1) deep = { next: deep };
  const bounded = sanitizeStructuredValue({ deep, values: Array.from({ length: 20_000 }, (_, index) => `value-${index}`) });
  expect(JSON.stringify(bounded).length).toBeLessThan(120_000);
  expect(JSON.stringify(bounded)).toContain("[TRUNCATED]");
  expect(Buffer.byteLength(redactStructuredText("é".repeat(200_000)))).toBeLessThanOrEqual(100_000);
});

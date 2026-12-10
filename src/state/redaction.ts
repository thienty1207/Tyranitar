const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const AUTHORIZATION = /\b(authorization|proxy-authorization)\s*[:=]\s*(?:Bearer|Basic)\s+[^\s,;]+/gi;
const BEARER_TOKEN = /\bBearer\s+[A-Za-z0-9._~+\/-]{8,}={0,2}/gi;
const NAMED_SECRET = /\b([A-Z0-9_.-]*(?:API[_-]?KEY|ACCESS[_-]?KEY|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN|AWS[_-]?SECRET[_-]?ACCESS[_-]?KEY|SECRET[_-]?ACCESS[_-]?KEY|CLIENT[_-]?SECRET|AUTHORIZATION|PASSWORD|PASSWD|SECRET|TOKEN))\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
const COMMON_TOKEN = /\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;
const JWT = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi;

const MAX_STRUCTURED_DEPTH = 16;
const MAX_STRUCTURED_NODES = 10_000;
const MAX_STRUCTURED_CHARS = 100_000;
const SENSITIVE_KEYS = new Set([
  "password", "passwd", "passphrase", "secret", "clientsecret", "apisecret",
  "apikey", "accesskey", "secretaccesskey", "awssecretaccesskey", "accesstoken",
  "refreshtoken", "idtoken", "authtoken", "token", "authorization", "proxyauthorization",
  "privatekey", "cookie", "setcookie",
]);

function sensitiveKey(key: string): boolean {
  const normalized = key.toLocaleLowerCase("en-US").replace(/[^a-z0-9]/g, "");
  return SENSITIVE_KEYS.has(normalized);
}

/** Redacts secret-named fields and free text with strict recursion and size bounds. */
export function sanitizeStructuredValue(value: unknown, limits: { maxDepth?: number; maxNodes?: number; maxChars?: number } = {}): unknown {
  const maxDepth = Math.min(MAX_STRUCTURED_DEPTH, Math.max(1, limits.maxDepth ?? MAX_STRUCTURED_DEPTH));
  let nodes = Math.min(MAX_STRUCTURED_NODES, Math.max(1, limits.maxNodes ?? MAX_STRUCTURED_NODES));
  let chars = Math.min(MAX_STRUCTURED_CHARS, Math.max(0, limits.maxChars ?? MAX_STRUCTURED_CHARS));
  const visit = (item: unknown, depth: number): unknown => {
    nodes -= 1;
    if (nodes < 0 || depth > maxDepth || chars <= 0) return "[TRUNCATED]";
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.length <= chars && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (parsed && typeof parsed === "object") {
            const safe = JSON.stringify(visit(parsed, depth + 1));
            const maxBytes = Math.max(0, chars - 1);
            const bounded = Buffer.byteLength(safe) <= maxBytes ? safe : `${new TextDecoder().decode(new TextEncoder().encode(safe).slice(0, Math.max(0, maxBytes - 3)))}…`;
            chars -= Buffer.byteLength(bounded) + 1;
            return bounded;
          }
        } catch {
          // Treat malformed JSON-looking text as free text below.
        }
      }
      const safe = redactSensitiveText(item);
      const maxBytes = Math.max(0, chars - 3);
      const bounded = Buffer.byteLength(safe) <= maxBytes
        ? safe
        : `${new TextDecoder().decode(new TextEncoder().encode(safe).slice(0, Math.max(0, maxBytes - 3)))}…`;
      chars -= Buffer.byteLength(bounded) + 2;
      return bounded;
    }
    if (Array.isArray(item)) {
      const output: unknown[] = [];
      for (const entry of item) {
        if (nodes <= 0 || chars <= 0) { output.push("[TRUNCATED]"); break; }
        if (output.length) chars -= 1;
        output.push(visit(entry, depth + 1));
      }
      return output;
    }
    if (item && typeof item === "object") {
      const output: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(item)) {
        if (nodes <= 0 || chars <= 0) { output.tyrant_truncated = true; break; }
        const safeKey = key.slice(0, Math.min(key.length, 512));
        chars = Math.max(0, chars - Buffer.byteLength(JSON.stringify(safeKey)) - 1 - (Object.keys(output).length ? 1 : 0));
        output[safeKey] = sensitiveKey(key) ? "[REDACTED]" : visit(entry, depth + 1);
      }
      return output;
    }
    const scalarBytes = item === null ? 4 : Buffer.byteLength(JSON.stringify(item) ?? "");
    chars = Math.max(0, chars - scalarBytes);
    return item;
  };
  return visit(value, 0);
}

/** Redacts JSON-encoded strings structurally, then applies pattern redaction to other text. */
export function redactStructuredText(text: string): string {
  const safe = sanitizeStructuredValue(text);
  return typeof safe === "string" ? safe : JSON.stringify(safe);
}

/** Redacts common credential formats before any free-form text reaches persistent state. */
export function redactSensitiveText(text: string): string {
  return text
    .replace(PRIVATE_KEY, "[REDACTED_PRIVATE_KEY]")
    .replace(AUTHORIZATION, "$1: [REDACTED]")
    .replace(BEARER_TOKEN, "Bearer [REDACTED]")
    .replace(NAMED_SECRET, "$1=[REDACTED]")
    .replace(COMMON_TOKEN, "[REDACTED_CREDENTIAL]")
    .replace(JWT, "[REDACTED_CREDENTIAL]")
    .replace(URL_CREDENTIALS, "$1[REDACTED]@");
}

export function redactTextArray(values: string[]): string[] {
  return values.map(redactSensitiveText);
}

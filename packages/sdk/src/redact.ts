// Redaction runs inside the customer's server, before any event leaves it.

const SECRET_KEY = /pass(word)?|secret|token|api[_-]?key|authorization|auth|cookie|session[_-]?id|private[_-]?key|otp|pin|cvv|cvc/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){11,30}\b/g;
const CARD_CANDIDATE = /\b(?:\d[ -]?){13,19}\b/g;

export const MASK = "[redacted]";

function luhnOk(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function redactString(s: string): string {
  let out = s.replace(EMAIL, "[email]");
  out = out.replace(CARD_CANDIDATE, (m) => {
    const digits = m.replace(/[ -]/g, "");
    if (digits.length < 13 || digits.length > 19 || !luhnOk(digits)) return m;
    return "[card]" + m.slice(m.replace(/[ -]+$/, "").length); // the pattern can swallow the separator after the number
  });
  out = out.replace(IBAN, "[iban]");
  return out;
}

const isSecretKey = (k: string, extraKeys: RegExp[]) => SECRET_KEY.test(k) || extraKeys.some((re) => re.test(k));

/** The raw values `redact` masks by key, so they can be masked inside error text too (a validation error quotes its input). */
export function secretValues(value: unknown, extraKeys: RegExp[] = [], depth = 0): string[] {
  if (depth > 12 || !value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((v) => secretValues(v, extraKeys, depth + 1));
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
    isSecretKey(k, extraKeys) ? leaves(v) : secretValues(v, extraKeys, depth + 1),
  );
}

function leaves(value: unknown): string[] {
  if (value === null || value === undefined || typeof value === "boolean") return [];
  if (typeof value === "object") return Object.values(value as object).flatMap(leaves);
  return [String(value)];
}

/** Replaces each value in the text with the mask, longest first. Values under 3 characters would mask noise. */
export function maskValues(text: string, values: string[]): string {
  const unique = [...new Set(values.filter((v) => v.length >= 3))].sort((a, b) => b.length - a.length);
  return unique.reduce((out, v) => out.split(v).join(MASK), text);
}

export type Redactor = (value: unknown) => unknown;

/** Masks values under secret-looking keys, and emails, card numbers and IBANs inside strings. */
export function redact(value: unknown, extraKeys: RegExp[] = [], depth = 0): unknown {
  if (depth > 12) return MASK;
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.map((v) => redact(v, extraKeys, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSecretKey(k, extraKeys) ? MASK : redact(v, extraKeys, depth + 1);
    }
    return out;
  }
  return value;
}

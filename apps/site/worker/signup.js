// Design partner sign-ups for the agenttrail landing page.
// POST JSON { name, email, company, agents } -> stored in KV namespace SIGNUPS, returns JSON.
// Not deployed yet. See wrangler.toml for the placeholders to fill in.

const LIMITS = { name: 120, email: 200, company: 160, agents: 2000 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function cors(origin, allowed) {
  const ok = allowed.includes("*") || allowed.includes(origin);
  return {
    "access-control-allow-origin": ok ? origin || "*" : allowed[0] || "null",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

/** Returns { value } with trimmed fields, or { error } with a message a person can act on. */
export function validate(input) {
  if (!input || typeof input !== "object") return { error: "Send the form as JSON." };
  const value = {};
  for (const [field, max] of Object.entries(LIMITS)) {
    const raw = input[field];
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text) return { error: `Please fill in ${field === "agents" ? "what your agents do" : `your ${field}`}.` };
    if (text.length > max) return { error: `The ${field} field is too long (at most ${max} characters).` };
    value[field] = text;
  }
  if (!EMAIL.test(value.email) || new TextEncoder().encode(value.email).length > 200) {
    return { error: "Please use a valid work email." };
  }
  value.email = value.email.toLowerCase();
  return { value };
}

export default {
  async fetch(request, env) {
    const allowed = (env.ALLOWED_ORIGINS || "*").split(",").map((s) => s.trim()).filter(Boolean);
    const origin = request.headers.get("origin") || "";
    const headers = cors(origin, allowed);
    if (origin && !allowed.includes("*") && !allowed.includes(origin)) {
      return json({ ok: false, error: "Not allowed." }, 403, headers);
    }

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (request.method !== "POST") return json({ ok: false, error: "Use POST." }, 405, headers);
    if (!(request.headers.get("content-type") || "").includes("application/json")) {
      return json({ ok: false, error: "Send the form as JSON." }, 415, headers);
    }

    let input;
    try {
      input = await request.json();
    } catch {
      return json({ ok: false, error: "Send the form as JSON." }, 400, headers);
    }

    // Honeypot: real visitors never see the "website" field. Pretend success so bots learn nothing.
    if (input && typeof input.website === "string" && input.website.trim()) {
      return json({ ok: true }, 200, headers);
    }

    const { value, error } = validate(input);
    if (error) return json({ ok: false, error }, 400, headers);

    const at = new Date().toISOString();
    // A new key per sign-up, so nobody can overwrite another person's entry by posting their email.
    try {
      await env.SIGNUPS.put(
        `signup:${at}:${crypto.randomUUID()}`,
        JSON.stringify({ ...value, at, country: request.cf?.country ?? null }),
      );
    } catch {
      return json({ ok: false, error: "We could not save that right now. Please try again later." }, 500, headers);
    }
    return json({ ok: true }, 200, headers);
  },
};

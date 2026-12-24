/* eslint-disable -- Deno source, kept exactly as deployed below line 2. */
// @ts-nocheck
// Wialon Remote API (read-only). The token comes from the WIALON_TOKEN secret: either the token itself
// or a whole access link (https://...?access_token=...&...), from which the token is taken.
const API = "https://hst-api.wialon.com/wialon/ajax.html";

export function wialonToken(raw = Deno.env.get("WIALON_TOKEN") ?? ""): string {
  const v = raw.trim();
  if (/^https?:\/\//i.test(v)) {
    try {
      const u = new URL(v);
      const t = u.searchParams.get("access_token") ?? new URLSearchParams(u.hash.replace(/^#/, "")).get("access_token");
      if (t) return t;
    } catch {
      /* not a URL after all */
    }
    const m = v.match(/access_token=([^&#\s]+)/);
    return m ? decodeURIComponent(m[1]) : "";
  }
  return v;
}

export class Wialon {
  sid = "";
  user = "";
  userId = 0;

  async call<T = Record<string, unknown>>(svc: string, params: unknown = {}): Promise<T> {
    const body = new URLSearchParams({ svc, params: JSON.stringify(params) });
    if (this.sid) body.set("sid", this.sid);
    const res = await fetch(API, { method: "POST", body, redirect: "error", signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`Wialon ${svc}: HTTP ${res.status}`);
    const data = await res.json();
    if (data && typeof data === "object" && "error" in data && data.error) {
      throw new Error(`Wialon ${svc}: error ${data.error}${data.reason ? ` (${data.reason})` : ""}`);
    }
    return data as T;
  }

  /** token/login, then local time = Nairobi (UTC+3). */
  async login(token = wialonToken()): Promise<void> {
    if (!token) throw new Error("WIALON_TOKEN is not set, or has no access_token in it.");
    const r = await this.call<{ eid: string; user?: { nm?: string; id?: number } }>("token/login", { token });
    this.sid = r.eid;
    this.user = r.user?.nm ?? "";
    this.userId = r.user?.id ?? 0;
    await this.call("render/set_locale", { tzOffset: 10800, language: "en" });
  }

  async logout(): Promise<void> {
    if (this.sid) await this.call("core/logout").catch(() => {});
    this.sid = "";
  }
}

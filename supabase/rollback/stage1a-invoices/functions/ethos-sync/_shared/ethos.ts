// Read-only client for Ethos (Frappe / ERPNext). Only GET requests exist here, on purpose:
// this app never writes to Ethos. Key and secret come from Edge Function secrets and are
// never logged or returned.
export const ETHOS_URL = (Deno.env.get("ETHOS_URL") ?? "https://autoportsfreightterminal.ethostechhub.com").replace(/\/+$/, "");

export function ethosConfigured(): boolean {
  return !!Deno.env.get("ETHOS_API_KEY") && !!Deno.env.get("ETHOS_API_SECRET");
}

export async function ethosGet<T>(path: string, params: Record<string, unknown> = {}): Promise<T> {
  const key = Deno.env.get("ETHOS_API_KEY"), secret = Deno.env.get("ETHOS_API_SECRET");
  if (!key || !secret) throw new Error("ETHOS_API_KEY / ETHOS_API_SECRET are not set in Edge Function secrets.");
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) qs.set(k, typeof v === "string" ? v : JSON.stringify(v));
  const url = `${ETHOS_URL}${path}${qs.size ? `?${qs}` : ""}`;
  const res = await fetch(url, { method: "GET", headers: { Authorization: `token ${key}:${secret}`, Accept: "application/json" } });
  if (!res.ok) throw Object.assign(new Error(`Ethos ${path.split("?")[0]} answered ${res.status} ${res.statusText}`), { status: res.status });
  return (await res.json()) as T;
}

export const DN_PATH = "/api/resource/" + encodeURIComponent("Delivery Note");

import { createAdminClient } from "@/lib/supabase/admin";

// Public link to a report PDF: https://ops.autotrucks.co.ke/r/<report id>.
// Works for 7 days after the report was made (anyone with the link, e.g. a
// WhatsApp group). The id is a random UUID, so links can't be guessed.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_MS = 7 * 24 * 3600 * 1000;

function page(status: number, title: string, text: string) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#0f172a">
<h1 style="color:#1e40af;font-size:1.4rem">${title}</h1><p>${text}</p>
<p><a href="/" style="color:#1e40af">Open Auto Trucks Ops</a></p></body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex", "cache-control": "no-store" } });
}

export async function GET(_req: Request, ctx: RouteContext<"/r/[id]">) {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return page(404, "Report not found", "Check the link.");
  const admin = createAdminClient();
  const { data: r } = await admin
    .from("reports")
    .select("pdf_path, created_at, kind, date, shift, base_id")
    .eq("id", id)
    .maybeSingle<{ pdf_path: string | null; created_at: string; kind: string; date: string; shift: string | null; base_id: string | null }>();
  if (!r?.pdf_path) return page(404, "Report not found", "Check the link.");
  if (Date.now() - new Date(r.created_at).getTime() > VALID_MS)
    return page(410, "This link has expired", "Report links work for 7 days. Log in to Auto Trucks Ops to make a new report.");

  const { data: file, error } = await admin.storage.from("reports").download(r.pdf_path);
  if (error || !file) return page(500, "Report not available", "Please try again in a minute.");
  const name = ["AutoTrucks", r.base_id ?? "", r.kind === "shift" ? `${r.shift}-shift` : "allocation", r.date]
    .filter(Boolean)
    .join("-")
    .replace(/[^A-Za-z0-9-]+/g, "");
  return new Response(file, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${name}.pdf"`,
      "cache-control": "private, max-age=600",
      "x-robots-tag": "noindex",
    },
  });
}

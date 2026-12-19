import { requirePerm } from "@/lib/auth";
import { statementCells, statementFileName, statementPdf, STATEMENT_COLUMNS } from "@/lib/statement";
import { ALL_SITES, MONTH_RE, loadStatement } from "@/lib/statement-data";
import { createClient } from "@/lib/supabase/server";
import { toXlsx } from "@/lib/xlsx";

/** /control/statement/export?format=pdf|xlsx&client=<id|all>&month=YYYY-MM */
export async function GET(request: Request) {
  const profile = await requirePerm("dashboard", "users");
  const sp = new URL(request.url).searchParams;
  const month = sp.get("month") ?? "";
  const client = sp.get("client") ?? ALL_SITES;
  const format = sp.get("format") === "xlsx" ? "xlsx" : "pdf";
  if (!MONTH_RE.test(month)) return new Response("Choose a month.", { status: 400 });
  const s = await loadStatement(await createClient(), { client, month, by: profile.full_name });
  if (!s) return new Response("Client not found.", { status: 404 });
  const body =
    format === "pdf"
      ? ((await statementPdf(s)) as Uint8Array<ArrayBuffer>)
      : (toXlsx("Waiting time", STATEMENT_COLUMNS, statementCells([...s.rows, ...s.queue])) as Uint8Array<ArrayBuffer>);
  return new Response(body, {
    headers: {
      "content-type": format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${statementFileName(s, format)}"`,
      "cache-control": "private, no-store",
    },
  });
}

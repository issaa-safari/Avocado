import { requireRole } from "@/lib/auth";
import { todayISO } from "@/lib/dates";
import { columnsFor, exportFileName, parseFilters, toCsv } from "@/lib/history";
import { exportHistory } from "@/lib/history-data";
import { createClient } from "@/lib/supabase/server";
import { toXlsx } from "@/lib/xlsx";

/** /history/export?format=csv|xlsx&kind=trips&from=...&to=... (admins and managers) */
export async function GET(request: Request) {
  await requireRole("admin", "manager");
  const url = new URL(request.url);
  const sp = Object.fromEntries(url.searchParams);
  const f = parseFilters(sp, todayISO());
  const format = sp.format === "xlsx" ? "xlsx" : "csv";

  const { rows, error } = await exportHistory(await createClient(), f);
  if (error) return new Response(`Export failed: ${error}`, { status: 500, headers: { "content-type": "text/plain; charset=utf-8" } });

  const cols = columnsFor(f.kind);
  const body: BodyInit =
    format === "csv"
      ? toCsv(cols, rows)
      : (toXlsx(f.kind === "trips" ? "Trips" : "Allocations", cols, rows) as Uint8Array<ArrayBuffer>);
  return new Response(body, {
    headers: {
      "content-type":
        format === "csv" ? "text/csv; charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${exportFileName(f, format)}"`,
      "cache-control": "private, no-store",
    },
  });
}

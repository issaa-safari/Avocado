"use server";
import { requirePerm } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { reportPdf } from "@/lib/report-pdf";
import { loadAllocationReport, loadShiftReport } from "@/lib/report-data";
import { reportFileName, reportText, reportTitle, type ReportKind } from "@/lib/reports";
import { isReportShift, isShift } from "@/lib/shift";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type CreatedReport =
  /** path: /r/<id>; the page adds its own origin. text: the WhatsApp message without the link line. */
  | { ok: true; id: string; path: string; fileName: string; title: string; text: string }
  | { ok: false; error: string };

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Build the PDF for an allocation or a shift report, store it (private bucket)
 * and return a link that works for 7 days plus the WhatsApp text.
 */
export async function createReport(input: { kind: ReportKind; date: string; base?: string; shift?: string }): Promise<CreatedReport> {
  const profile = await requirePerm("reports");
  const sb = await createClient();
  if (input.kind !== "allocation" && input.kind !== "shift") return { ok: false, error: "Unknown report." };
  if (!ISO.test(input.date)) return { ok: false, error: "Choose a date." };
  if (input.kind === "shift" && !isReportShift(input.shift)) return { ok: false, error: "Choose the shift." };
  // An allocation report may be one shift's allocation (Mombasa); no shift = the whole day's.
  if (input.kind === "allocation" && input.shift && !isShift(input.shift)) return { ok: false, error: "Choose the shift." };

  // Reports for the person's own bases only (the database checks the same).
  const baseId = input.base ?? profile.base_id;
  if (!baseId) return { ok: false, error: "Choose the base." };
  if (!profile.all_bases && !profile.bases.includes(baseId)) return { ok: false, error: "That base isn't one of yours." };
  if (input.kind === "allocation" && !can(profile, "allocation.view", "allocation.edit"))
    return { ok: false, error: "You don't have the allocation permission." };
  const { data: row } = await sb
    .from("bases")
    .select("id, name, has_shifts")
    .eq("id", baseId)
    .maybeSingle<{ id: string; name: string; has_shifts: boolean }>();
  if (!row) return { ok: false, error: "Unknown base." };
  // Mombasa: 1st / 2nd / 3rd shift; other bases: one report for the whole day
  if (input.kind === "shift" && row.has_shifts !== isShift(input.shift))
    return { ok: false, error: row.has_shifts ? "Choose the shift." : `${row.name} has one shift report for the whole day.` };
  if (input.kind === "allocation" && input.shift && !row.has_shifts) return { ok: false, error: "Shift allocations are only for Mombasa." };
  const base = { id: row.id, name: row.name };

  const meta = { date: input.date, base, generatedBy: profile.full_name };
  let report;
  try {
    report =
      input.kind === "allocation"
        ? await loadAllocationReport(sb, { ...meta, slot: isShift(input.shift) ? input.shift : "day" })
        : await loadShiftReport(sb, { ...meta, shift: input.shift! });
  } catch (e) {
    return { ok: false, error: `Could not read the data: ${(e as Error).message}` };
  }
  const bytes = await reportPdf(report);

  const id = crypto.randomUUID();
  const path = `${input.kind}/${input.date}/${base.id}/${id}.pdf`;
  const admin = createAdminClient();
  const up = await admin.storage.from("reports").upload(path, bytes, { contentType: "application/pdf", upsert: false });
  if (up.error) return { ok: false, error: `Could not store the PDF: ${up.error.message}` };

  // Insert with the user's own client: RLS checks they may make this report.
  const { error } = await sb.from("reports").insert({
    id,
    kind: input.kind,
    date: input.date,
    shift: input.kind === "shift" ? input.shift : input.shift && isShift(input.shift) ? input.shift : null,
    base_id: base.id,
    pdf_path: path,
  });
  if (error) {
    await admin.storage.from("reports").remove([path]);
    return { ok: false, error: "You can't make a report for this base and date." };
  }

  return { ok: true, id, path: `/r/${id}`, fileName: reportFileName(report), title: reportTitle(report), text: reportText(report) };
}

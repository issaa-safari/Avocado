"use client";
import { useEffect, useRef, useState } from "react";
import { createReport, type CreatedReport } from "@/app/reports/actions";
import type { ReportKind } from "@/lib/reports";

type Props = {
  kind: ReportKind;
  date: string;
  base: string;
  shift?: string;
  /** Unsaved changes on the page: the report only shows what is saved. */
  dirty?: boolean;
  /** Bump this number (e.g. after a save) to open and highlight the panel. */
  highlight?: number;
};

type Ready = Extract<CreatedReport, { ok: true }> & { link: string };

/**
 * Report panel: make the PDF on the server, then share it. On phones the
 * PDF file itself goes to WhatsApp through the share sheet (the user picks
 * the group). WhatsApp can't be posted to automatically without the
 * WhatsApp Business API, so this stays a manual share.
 */
export function ReportPanel({ kind, date, base, shift, dirty, highlight }: Props) {
  const [state, setState] = useState<"idle" | "making" | "ready" | "error">("idle");
  const [report, setReport] = useState<Ready | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [canShareFile, setCanShareFile] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    if (highlight) ref.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlight]);

  // A new date / shift / base means a different report.
  const scope = `${kind}|${date}|${base}|${shift ?? ""}`;
  const [lastScope, setLastScope] = useState(scope);
  if (scope !== lastScope) {
    setLastScope(scope);
    setState("idle");
    setReport(null);
    setFile(null);
  }

  async function make() {
    setState("making");
    setError(null);
    setFile(null);
    setCopied(false);
    try {
      const r = await createReport({ kind, date, base, shift });
      if (!r.ok) {
        setError(r.error);
        setState("error");
        return;
      }
      // The link uses the address this page was opened on (ops.autotrucks.co.ke in production).
      const link = `${window.location.origin}${r.path}`;
      const ready = { ...r, link, text: `${r.text}\n\nPDF: ${link}` };
      setReport(ready);
      setState("ready");
      // Fetch the PDF now so "Share PDF" can open the share sheet straight away
      // (phones only allow it directly after a tap).
      try {
        const res = await fetch(link);
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        const f = new File([blob], r.fileName, { type: "application/pdf" });
        setFile(f);
        setCanShareFile(typeof navigator.canShare === "function" && navigator.canShare({ files: [f] }));
      } catch {
        setCanShareFile(false);
      }
    } catch {
      setError("No connection. Try again when you have signal.");
      setState("error");
    }
  }

  async function sharePdf() {
    if (!report || !file) return;
    try {
      await navigator.share({ files: [file], title: report.title, text: `${report.title}\n${report.link}` });
    } catch {
      // cancelled by the user, or not allowed: the text option still works
    }
  }

  async function copy() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report.text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section ref={ref} aria-label="Report and share" className={`card mt-6 ${highlight ? "border-brand-600 ring-2 ring-brand-100" : ""}`}>
      <h2 className="font-semibold">Report &amp; share</h2>
      {state !== "ready" && (
        <>
          <p className="mt-1 text-sm text-slate-600">
            Make the PDF {kind === "allocation" ? "of this allocation" : shift === "Day" ? "of the whole-day report" : `of the ${shift} shift`} and send it to the WhatsApp group.
          </p>
          {dirty && (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
              You have unsaved changes. The report shows only what is saved, so save first.
            </p>
          )}
          {error && (
            <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          <button type="button" className="btn-primary mt-3 w-full" disabled={state === "making"} onClick={make}>
            {state === "making" ? "Making the PDF…" : "Make PDF report"}
          </button>
        </>
      )}

      {state === "ready" && report && (
        <div className="mt-2 space-y-2">
          <p className="text-sm text-green-800">
            ✓ {report.title} is ready. The link works for 7 days.
          </p>
          {canShareFile && (
            <button type="button" className="btn-primary w-full" onClick={sharePdf}>
              Share PDF (WhatsApp…)
            </button>
          )}
          <a
            className={`${canShareFile ? "btn-secondary" : "btn-primary"} w-full`}
            href={`https://wa.me/?text=${encodeURIComponent(report.text)}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Send as WhatsApp message
          </a>
          <div className="grid grid-cols-2 gap-2">
            <a className="btn-secondary" href={report.link} target="_blank" rel="noopener noreferrer">
              Open PDF
            </a>
            <button type="button" className="btn-secondary" onClick={copy}>
              {copied ? "Copied ✓" : "Copy text"}
            </button>
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer text-slate-600">Message preview</summary>
            <pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-slate-50 p-3 text-xs whitespace-pre-wrap">{report.text}</pre>
          </details>
          <button type="button" className="w-full py-2 text-sm text-slate-500 underline" onClick={make}>
            Make it again (after changes)
          </button>
        </div>
      )}
    </section>
  );
}

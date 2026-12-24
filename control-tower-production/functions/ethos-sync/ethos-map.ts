/* eslint-disable -- Deno source, kept exactly as deployed below line 2. */
// @ts-nocheck
// Pure mapping of Ethos (ERPNext) records to what public.ethos_ingest takes. No rates, amounts or
// totals are read or kept. No Deno APIs: unit-tested with vitest (src/lib/ethos-map.test.ts).

type Doc = Record<string, unknown>;

/** Fields asked from Ethos for each document type (never rates, amounts or totals). */
export const ETHOS_FIELDS = {
  "Sales Order": ["name", "docstatus", "status", "customer", "customer_name", "custom_consignee", "custom_job_location",
    "custom_jobs_location", "custom_destination_type", "order_type", "custom_bl_number", "custom_description",
    "transaction_date", "custom_expected_delivery_start", "custom_expected_delivery_end", "delivery_date",
    "delivery_status", "per_delivered", "billing_status", "per_billed", "creation", "modified"],
  "Delivery Note": ["name", "docstatus", "status", "custom_so", "custom_vehicles", "vehicle_no", "custom_trailer", "driver",
    "driver_name", "customer", "customer_name", "custom_consignee", "posting_date", "posting_time",
    "custom_delivery_note_refs", "custom_bl_number", "is_return", "per_billed", "creation", "modified"],
  "Delivery Trip": ["name", "docstatus", "status", "custom_so", "custom_dn", "custom_dn_number", "vehicle", "custom_vehicles",
    "custom_trailer", "driver", "driver_name", "departure_time", "custom_delivery_note_ref", "custom_bl_number",
    "creation", "modified"],
  // Invoice header only: never rates, amounts, totals, taxes or outstanding.
  "Sales Invoice": ["name", "docstatus", "status", "customer", "customer_name", "custom_consignee", "posting_date", "due_date",
    "is_return", "is_debit_note", "return_against", "amended_from", "custom_bl_number", "custom_so", "creation", "modified"],
  "Customer": ["name", "customer_name", "customer_group", "customer_type", "territory", "disabled", "creation", "modified"],
  "Driver": ["name", "full_name", "status", "cell_number", "creation", "modified"],
} as const;
export type Doctype = keyof typeof ETHOS_FIELDS;

const str = (v: unknown): string | null => (v == null ? null : String(v).trim() || null);
const numOrNull = (v: unknown): number | null => (v == null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
const day = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/** Ethos stores Nairobi local time without a zone: "2026-12-14 10:33:12.123456" -> "2026-12-14T10:33:12.123+03:00". */
export function ethosTime(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = v.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d{1,3})?/);
  return m ? `${m[1]}T${m[2]}${m[3] ?? ""}+03:00` : null;
}

export function mapSalesOrder(d: Doc) {
  const items = Array.isArray(d.items) ? (d.items as Doc[]) : null;
  return {
    name: str(d.name),
    docstatus: Number(d.docstatus ?? 0),
    status: str(d.status),
    customer: str(d.customer),
    customer_name: str(d.customer_name),
    consignee: str(d.custom_consignee),
    job_location: str(d.custom_job_location) ?? str(d.custom_jobs_location),
    destination_type: str(d.custom_destination_type),
    order_type: str(d.order_type),
    bl_number: str(d.custom_bl_number),
    description: str(d.custom_description),
    vessel_arrival_date: day(d.transaction_date),
    expected_start: day(d.custom_expected_delivery_start),
    expected_end: day(d.custom_expected_delivery_end),
    delivery_date: day(d.delivery_date),
    delivery_status: str(d.delivery_status),
    per_delivered: numOrNull(d.per_delivered),
    billing_status: str(d.billing_status),
    per_billed: numOrNull(d.per_billed),
    created_at: ethosTime(d.creation),
    modified_at: ethosTime(d.modified),
    ...(items
      ? {
          items: items.map((i) => ({
            idx: Number(i.idx ?? 0),
            item_code: str(i.item_code),
            item_name: str(i.item_name),
            qty: numOrNull(i.qty),
            uom: str(i.uom) ?? str(i.stock_uom),
            delivered_qty: numOrNull(i.delivered_qty),
            returned_qty: numOrNull(i.returned_qty),
            container_no: str(i.custom_container_number),
            bags: numOrNull(i.custom_bags),
            route: str(i.custom_route),
          })),
        }
      : {}),
  };
}

export function mapDeliveryNote(d: Doc) {
  return {
    name: str(d.name),
    docstatus: Number(d.docstatus ?? 0),
    status: str(d.status),
    so_name: str(d.custom_so),
    plate: str(d.custom_vehicles) ?? str(d.vehicle_no),
    trailer: str(d.custom_trailer),
    driver: str(d.driver),
    driver_name: str(d.driver_name),
    customer: str(d.customer),
    customer_name: str(d.customer_name),
    consignee: str(d.custom_consignee),
    posting_date: day(d.posting_date),
    posting_time: str(d.posting_time)?.slice(0, 8) ?? null,
    slip_refs: str(d.custom_delivery_note_refs),
    bl_number: str(d.custom_bl_number),
    is_return: Number(d.is_return ?? 0) === 1,
    per_billed: numOrNull(d.per_billed),
    created_at: ethosTime(d.creation),
    modified_at: ethosTime(d.modified),
  };
}

export function mapDeliveryTrip(d: Doc) {
  return {
    name: str(d.name),
    docstatus: Number(d.docstatus ?? 0),
    status: str(d.status),
    so_name: str(d.custom_so),
    dn_name: str(d.custom_dn) ?? str(d.custom_dn_number),
    plate: str(d.vehicle) ?? str(d.custom_vehicles),
    trailer: str(d.custom_trailer),
    driver: str(d.driver),
    driver_name: str(d.driver_name),
    departure_time: ethosTime(d.departure_time),
    slip_ref: str(d.custom_delivery_note_ref),
    bl_number: str(d.custom_bl_number),
    created_at: ethosTime(d.creation),
    modified_at: ethosTime(d.modified),
  };
}

/**
 * One invoice. When the full document is given (with items), only each line's links are kept:
 * Job File, delivery note, vehicle and slip reference. Rates and amounts are never read from it.
 */
export function mapSalesInvoice(d: Doc) {
  const items = Array.isArray(d.items) ? (d.items as Doc[]) : null;
  return {
    name: str(d.name),
    docstatus: Number(d.docstatus ?? 0),
    status: str(d.status),
    customer: str(d.customer),
    customer_name: str(d.customer_name),
    consignee: str(d.custom_consignee),
    posting_date: day(d.posting_date),
    due_date: day(d.due_date),
    is_return: Number(d.is_return ?? 0) === 1,
    is_debit_note: Number(d.is_debit_note ?? 0) === 1,
    return_against: str(d.return_against),
    amended_from: str(d.amended_from),
    bl_number: str(d.custom_bl_number),
    so_name: str(d.custom_so),
    created_at: ethosTime(d.creation),
    modified_at: ethosTime(d.modified),
    ...(items
      ? {
          items: items.map((i) => ({
            idx: Number(i.idx ?? 0),
            so_name: str(i.sales_order),
            dn_name: str(i.delivery_note),
            plate: str(i.custom_vehicle),
            slip_ref: str(i.custom_delivery_note_ref),
          })),
        }
      : {}),
  };
}

export function mapCustomer(d: Doc) {
  return {
    name: str(d.name),
    customer_name: str(d.customer_name),
    customer_group: str(d.customer_group),
    customer_type: str(d.customer_type),
    territory: str(d.territory),
    disabled: Number(d.disabled ?? 0) === 1,
    created_at: ethosTime(d.creation),
    modified_at: ethosTime(d.modified),
  };
}

export function mapDriver(d: Doc) {
  return {
    name: str(d.name),
    full_name: str(d.full_name),
    status: str(d.status),
    phone: str(d.cell_number),
    created_at: ethosTime(d.creation),
    modified_at: ethosTime(d.modified),
  };
}

/** Open = submitted and not completed, closed or cancelled. */
export const isOpenOrder = (o: { docstatus: number; status: string | null }) =>
  o.docstatus === 1 && !["Completed", "Closed", "Cancelled"].includes(o.status ?? "");

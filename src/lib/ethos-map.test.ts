import { describe, expect, it } from "vitest";
import { ETHOS_FIELDS, ethosTime, mapCustomer, mapDeliveryNote, mapDeliveryTrip, mapDriver, mapSalesInvoice, mapSalesOrder } from "../../supabase/functions/_shared/ethos-map";

describe("Ethos mapping", () => {
  it("never asks for or keeps rates, amounts or totals", () => {
    const money = /rate|amount|total|price|tax|discount|grand|outstanding/i;
    for (const fields of Object.values(ETHOS_FIELDS)) expect(fields.filter((f) => money.test(f))).toEqual([]);
    const so = mapSalesOrder({ name: "SAL-ORD-2026-00255", docstatus: 1, grand_total: 5, rate: 3,
      items: [{ idx: 1, qty: 2, uom: "Ton", delivered_qty: 1, rate: 99, amount: 198 }] });
    expect(JSON.stringify(so)).not.toMatch(money);
    expect(so.items).toEqual([{ idx: 1, item_code: null, item_name: null, qty: 2, uom: "Ton", delivered_qty: 1, returned_qty: null, container_no: null, bags: null, route: null }]);
  });

  it("reads Ethos's Nairobi local times", () => {
    expect(ethosTime("2026-12-14 10:33:12.123456")).toBe("2026-12-14T10:33:12.123+03:00");
    expect(ethosTime(null)).toBeNull();
  });

  it("maps notes and trips, linking notes by custom_so", () => {
    const n = mapDeliveryNote({ name: "MAT-DN-2026-08454", docstatus: 1, custom_so: "SAL-ORD-2026-00255", custom_vehicles: "KDK 114Z",
      posting_date: "2026-12-10", posting_time: "10:15:00.5", custom_delivery_note_refs: "04451", is_return: 0, per_billed: 0 });
    expect(n).toMatchObject({ so_name: "SAL-ORD-2026-00255", plate: "KDK 114Z", posting_date: "2026-12-10", posting_time: "10:15:00", slip_refs: "04451", is_return: false });
    const t = mapDeliveryTrip({ name: "MAT-DT-1", docstatus: 1, custom_so: "SAL-ORD-2026-00255", custom_dn: "MAT-DN-2026-08454", vehicle: "KDK114Z", departure_time: "2026-12-10 07:00:00" });
    expect(t).toMatchObject({ dn_name: "MAT-DN-2026-08454", plate: "KDK114Z", departure_time: "2026-12-10T07:00:00+03:00" });
  });
});

describe("Sales Invoices, Customers, Drivers", () => {
  const AMOUNTS = /rate|amount|total|tax|outstanding|price|commission|discount|paid|grand|net_|base_/i;

  it("asks Ethos for no money fields", () => {
    for (const d of ["Sales Invoice", "Customer", "Driver"] as const) {
      expect(ETHOS_FIELDS[d].filter((f) => AMOUNTS.test(f))).toEqual([]);
    }
  });

  it("keeps only the links of each invoice line, never amounts", () => {
    const inv = mapSalesInvoice({
      name: "ACC-SINV-2026-00287", docstatus: 1, status: "Unpaid", customer: "Autoports Msa KES AC", customer_name: "Autoports Msa KES AC",
      custom_consignee: "Maisha Minerals & Fertilizers Ltd", posting_date: "2026-12-18", due_date: "2027-01-17", is_return: 0,
      is_debit_note: 0, amended_from: null, custom_bl_number: "BL1", custom_so: "SAL-ORD-2026-00164-1",
      creation: "2026-12-18 10:00:00.123456", modified: "2026-12-18 11:00:00", grand_total: 99999, outstanding_amount: 99999,
      items: [{ idx: 1, sales_order: "SAL-ORD-2026-00164-1", delivery_note: "MAT-DN-2026-08454", custom_vehicle: "KDX 568S",
        custom_delivery_note_ref: "61234", rate: 500, amount: 99999, qty: 30 }],
    });
    expect(inv).toEqual({
      name: "ACC-SINV-2026-00287", docstatus: 1, status: "Unpaid", customer: "Autoports Msa KES AC", customer_name: "Autoports Msa KES AC",
      consignee: "Maisha Minerals & Fertilizers Ltd", posting_date: "2026-12-18", due_date: "2027-01-17", is_return: false,
      is_debit_note: false, return_against: null, amended_from: null, bl_number: "BL1", so_name: "SAL-ORD-2026-00164-1",
      created_at: "2026-12-18T10:00:00.123+03:00", modified_at: "2026-12-18T11:00:00+03:00",
      items: [{ idx: 1, so_name: "SAL-ORD-2026-00164-1", dn_name: "MAT-DN-2026-08454", plate: "KDX 568S", slip_ref: "61234" }],
    });
    expect(JSON.stringify(inv)).not.toMatch(/99999|500/);
  });

  it("an invoice from a list (no lines) has no items key, so stored lines are kept", () => {
    expect("items" in mapSalesInvoice({ name: "X", docstatus: 1 })).toBe(false);
  });

  it("maps a return invoice", () => {
    expect(mapSalesInvoice({ name: "R", docstatus: 1, is_return: 1, return_against: "ACC-SINV-1" })).toMatchObject({ is_return: true, return_against: "ACC-SINV-1" });
  });

  it("maps customers and drivers", () => {
    expect(mapCustomer({ name: "ABDI", customer_name: "ABDI", customer_group: "Commercial", customer_type: "Company", territory: "Kenya", disabled: 1 }))
      .toMatchObject({ name: "ABDI", customer_name: "ABDI", disabled: true });
    expect(mapDriver({ name: "HR-DRI-2026-00060", full_name: "Charles Lejo", status: "Active", cell_number: " 0712345678 " }))
      .toMatchObject({ name: "HR-DRI-2026-00060", full_name: "Charles Lejo", status: "Active", phone: "0712345678" });
  });
});

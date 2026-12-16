import { describe, expect, it } from "vitest";
import { ETHOS_FIELDS, ethosTime, mapDeliveryNote, mapDeliveryTrip, mapSalesOrder } from "../../supabase/functions/_shared/ethos-map";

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

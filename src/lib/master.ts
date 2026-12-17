// Master data editor: which lists there are, their fields, checking what an
// admin typed, and spotting likely duplicates ("Charles Lenjo" ~ "Charles Lejo").
import type { MasterKind } from "./allocation";
import { editDistance, normalizePlate } from "./plates";

export type { MasterKind };

export type MasterList = {
  kind: MasterKind;
  table: string;
  title: string;
  one: string;
  /** the column holding the name or plate */
  nameCol: "plate" | "full_name" | "name";
  nameLabel: string;
};

export const LISTS: MasterList[] = [
  { kind: "truck", table: "trucks", title: "Trucks", one: "truck", nameCol: "plate", nameLabel: "Plate" },
  { kind: "trailer", table: "trailers", title: "Trailers", one: "trailer", nameCol: "plate", nameLabel: "Plate" },
  { kind: "driver", table: "drivers", title: "Drivers", one: "driver", nameCol: "full_name", nameLabel: "Full name" },
  { kind: "client", table: "clients", title: "Clients", one: "client", nameCol: "name", nameLabel: "Name" },
  { kind: "place", table: "places", title: "Places", one: "place", nameCol: "name", nameLabel: "Name" },
  { kind: "cargo_type", table: "cargo_types", title: "Cargo types", one: "cargo type", nameCol: "name", nameLabel: "Name" },
];

export const listFor = (k: unknown): MasterList => LISTS.find((l) => l.kind === k) ?? LISTS[0];

/** Columns read for each list. */
export const SELECT: Record<MasterKind, string> = {
  truck: "id, plate, base_id, type, ownership, usual_driver_id, usual_trailer_id, wialon_unit_id, active, added_by_staff, merged_into_id, created_at",
  trailer: "id, plate, type, active, added_by_staff, merged_into_id, created_at",
  driver: "id, full_name, phone, licence_no, base_id, first_name_only, active, added_by_staff, merged_into_id, created_at",
  client: "id, name, free_hours, active, added_by_staff, merged_into_id, created_at",
  place: "id, name, active, added_by_staff, merged_into_id, created_at",
  cargo_type: "id, name, default_unit_type, active, added_by_staff, merged_into_id, created_at",
};

export type MasterRow = {
  id: string;
  name: string;
  active: boolean;
  added_by_staff: boolean;
  merged_into_id: string | null;
  created_at: string;
  base_id?: string | null;
  type?: string | null;
  ownership?: string | null;
  usual_driver_id?: string | null;
  usual_trailer_id?: string | null;
  /** GPS unit in Wialon (trucks) */
  wialon_unit_id?: string | null;
  phone?: string | null;
  licence_no?: string | null;
  first_name_only?: boolean;
  default_unit_type?: string | null;
  /** clients: hours at the customer before waiting time counts */
  free_hours?: number | string | null;
};

type Parsed = { ok: true; values: Record<string, string | null> } | { ok: false; error: string };

const text = (form: FormData, k: string) => {
  const v = form.get(k);
  return typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
};
const orNull = (s: string) => (s ? s : null);

/** Check and tidy what the admin typed. Plates are upper-cased without spaces. */
export function parseMaster(kind: MasterKind, form: FormData, bases: string[]): Parsed {
  const list = listFor(kind);
  let name = text(form, "name");
  if (list.nameCol === "plate") {
    name = normalizePlate(name);
    if (!/^[A-Z0-9]{3,12}$/.test(name)) return { ok: false, error: "Type the plate, e.g. KDX566S." };
  } else if (!name) {
    return { ok: false, error: `Type the ${list.nameLabel.toLowerCase()}.` };
  } else if (name.length > 80) {
    return { ok: false, error: "That name is too long." };
  }
  const values: Record<string, string | null> = { [list.nameCol]: name };
  const base = text(form, "base_id");
  if (base && !bases.includes(base)) return { ok: false, error: "Choose a base from the list." };

  switch (kind) {
    case "truck": {
      const type = text(form, "type") || "other";
      const own = text(form, "ownership") || "own";
      if (!["flatbed", "coil_carrier", "other"].includes(type)) return { ok: false, error: "Choose a truck type." };
      if (!["own", "hired"].includes(own)) return { ok: false, error: "Choose own or hired." };
      const unit = text(form, "wialon_unit_id").replace(/\s+/g, "");
      if (unit && !/^[0-9]{1,12}$/.test(unit)) return { ok: false, error: "The GPS unit ID is the number from Wialon, e.g. 30660269." };
      Object.assign(values, {
        base_id: orNull(base),
        type,
        ownership: own,
        usual_driver_id: orNull(text(form, "usual_driver_id")),
        usual_trailer_id: orNull(text(form, "usual_trailer_id")),
        wialon_unit_id: orNull(unit),
      });
      break;
    }
    case "trailer":
      values.type = orNull(text(form, "type"));
      break;
    case "driver":
      Object.assign(values, { phone: orNull(text(form, "phone")), licence_no: orNull(text(form, "licence_no")), base_id: orNull(base) });
      break;
    case "client": {
      const raw = text(form, "free_hours").replace(",", ".");
      if (raw) {
        const h = Number(raw);
        if (!Number.isFinite(h) || h < 0 || h > 240) return { ok: false, error: "Free hours: a number of hours, e.g. 3 or 4.5." };
        values.free_hours = String(Math.round(h * 100) / 100);
      }
      break;
    }
    case "cargo_type": {
      const u = text(form, "default_unit_type");
      if (u && !["containers", "coils", "bags"].includes(u)) return { ok: false, error: "Choose how it is counted." };
      values.default_unit_type = orNull(u);
      break;
    }
  }
  return { ok: true, values };
}

const squash = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/**
 * Other values that look like the same thing: same letters ignoring spaces and
 * dots ("M.S.C" ~ "MSC"), a small typo ("Lenjo" ~ "Lejo"), or one name inside
 * the other ("Charles" ~ "Charles Lejo"). Closest first.
 */
/** Two trucks that both have a GPS unit, with different numbers, are two real trucks: never "Looks like". */
export const differentGpsUnits = (a: { wialon_unit_id?: string | null }, b: { wialon_unit_id?: string | null }) =>
  !!a.wialon_unit_id && !!b.wialon_unit_id && a.wialon_unit_id !== b.wialon_unit_id;

export function likelyDuplicates(name: string, others: { id: string; name: string }[], max = 3): { id: string; name: string }[] {
  const a = squash(name);
  if (a.length < 2) return [];
  const words = name.toUpperCase().split(/\s+/).filter(Boolean);
  const allowed = a.length <= 4 ? 1 : 2;
  return others
    .map((o) => {
      const b = squash(o.name);
      if (!b || o.name === name) return null;
      let score: number | null = null;
      if (a === b) score = 0;
      else if (editDistance(a, b) <= allowed) score = editDistance(a, b);
      else if (words.length === 1 && a.length >= 3 && o.name.toUpperCase().split(/\s+/).includes(words[0])) score = 3;
      return score == null ? null : { o, score };
    })
    .filter((x): x is { o: { id: string; name: string }; score: number } => x !== null)
    .sort((x, y) => x.score - y.score || x.o.name.localeCompare(y.o.name))
    .slice(0, max)
    .map((x) => x.o);
}

/** A database error in words an admin can act on. */
export function friendlyMasterError(msg: string, list: MasterList): string {
  if (/trucks_wialon_unit_uniq/.test(msg)) return "That GPS unit is already linked to another truck.";
  if (/duplicate key|unique/i.test(msg)) return `There is already a ${list.one} called that. Merge the two instead.`;
  if (/check constraint/i.test(msg)) return "Something typed isn't allowed. Check the fields.";
  return msg;
}

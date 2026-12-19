"use client";
import { useEffect, useRef, useState } from "react";

export type MapZone = { name: string; known: boolean; shape: "circle" | "polygon" | "line"; lat: number; lon: number; radius_m: number | null; points: [number, number][] | null };
export type MapGap = { n: number; lat: number; lon: number; label: string; kind: "new" | "bigger" | "type" };

// Leaflet from its CDN, loaded only on this page (no npm dependency for one map).
const LEAFLET = "https://unpkg.com/leaflet@1.9.4/dist/leaflet";
type Leaflet = {
  map: (el: HTMLElement, o?: object) => LMap;
  tileLayer: (url: string, o: object) => { addTo: (m: LMap) => void };
  circle: (c: [number, number], o: object) => Layer;
  polygon: (p: [number, number][], o: object) => Layer;
  polyline: (p: [number, number][], o: object) => Layer;
  marker: (c: [number, number], o: object) => Layer;
  divIcon: (o: object) => unknown;
  latLngBounds: (p: [number, number][]) => unknown;
};
type LMap = { fitBounds: (b: unknown, o?: object) => void; setView: (c: [number, number], z: number) => void; remove: () => void };
type Layer = { addTo: (m: LMap) => Layer; bindTooltip: (t: string) => Layer; bindPopup: (h: string) => Layer };

function loadLeaflet(): Promise<Leaflet> {
  const w = window as unknown as { L?: Leaflet };
  if (w.L) return Promise.resolve(w.L);
  if (!document.querySelector(`link[href="${LEAFLET}.css"]`)) {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = `${LEAFLET}.css`;
    document.head.appendChild(css);
  }
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = `${LEAFLET}.js`;
    s.onload = () => (w.L ? resolve(w.L) : reject(new Error("no map")));
    s.onerror = () => reject(new Error("map didn't load"));
    document.head.appendChild(s);
  });
}

const COLOUR = { new: "#dc2626", bigger: "#ea580c", type: "#ca8a04" } as const;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Geofences (blue = known sites, grey = others) and the numbered gaps. Tap a number for directions. */
export function GapsMap({ zones, gaps, legend, testId = "gaps-map" }: { zones: MapZone[]; gaps: MapGap[]; legend?: string; testId?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let map: LMap | null = null;
    let cancelled = false;
    loadLeaflet()
      .then((L) => {
        if (cancelled || !el.current) return;
        map = L.map(el.current, { scrollWheelZoom: false });
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
        for (const z of zones) {
          const style = { color: z.known ? "#1d4ed8" : "#64748b", weight: 2, fillOpacity: z.known ? 0.15 : 0.05, dashArray: z.known ? undefined : "4 4" };
          const layer =
            z.shape === "circle" && z.radius_m
              ? L.circle([z.lat, z.lon], { ...style, radius: z.radius_m })
              : z.points?.length
                ? z.shape === "line"
                  ? L.polyline(z.points, { ...style, weight: 4 })
                  : L.polygon(z.points, style)
                : null;
          layer?.addTo(map).bindTooltip(esc(z.name));
        }
        for (const g of gaps) {
          const icon = L.divIcon({
            className: "",
            html: `<div style="background:${COLOUR[g.kind]};color:#fff;border:2px solid #fff;border-radius:9999px;width:26px;height:26px;display:flex;align-items:center;justify-content:center;font:700 12px system-ui;box-shadow:0 1px 3px #0006">${g.n}</div>`,
            iconSize: [26, 26],
            iconAnchor: [13, 13],
          });
          L.marker([g.lat, g.lon], { icon })
            .addTo(map)
            .bindPopup(
              `<b>${g.n}. ${esc(g.label)}</b><br><a href="https://www.google.com/maps/dir/?api=1&destination=${g.lat},${g.lon}" target="_blank" rel="noreferrer">Directions</a>`,
            );
        }
        const known = zones.filter((z) => z.known);
        const pts: [number, number][] = gaps.length ? gaps.map((g) => [g.lat, g.lon]) : (known.length ? known : zones).map((z) => [z.lat, z.lon]);
        if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 15 });
        else map.setView([-1.3, 36.9], 7);
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      cancelled = true;
      map?.remove();
    };
  }, [zones, gaps]);

  return (
    <div className="mt-2">
      <div ref={el} className="h-80 w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-100" data-testid={testId} />
      <p className="mt-1 text-xs text-slate-500">
        {error
          ? `The map didn't load (${error}). The list below has every place.`
          : (legend ?? "Blue: known sites · grey dashed: other geofences · red: new · orange: make bigger · yellow: give a site type")}
      </p>
    </div>
  );
}

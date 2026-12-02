// ---------------------------------------------------------------------------
// Settings — TODO: replace with the real business details
// ---------------------------------------------------------------------------
const WHATSAPP_NUMBER = "254700000000"; // international format, no "+"

// ---------------------------------------------------------------------------
// Inventory — TODO: replace these SAMPLE listings with real stock.
// `image` is optional: a path like "assets/trucks/actros.jpg".
// ---------------------------------------------------------------------------
const TRUCKS = [
  { id: 1, make: "Mercedes-Benz", model: "Actros 2645", type: "Prime mover", condition: "Used", year: 2018, km: 410000, axle: "6x4", hp: 450, price: 7800000, featured: true },
  { id: 2, make: "Isuzu", model: "FVZ 34", type: "Tipper", condition: "New", year: 2025, km: 0, axle: "6x4", hp: 300, price: 11950000, featured: true },
  { id: 3, make: "Isuzu", model: "NQR 71", type: "Light truck", condition: "Used", year: 2020, km: 160000, axle: "4x2", hp: 150, price: 3650000, featured: true },
  { id: 4, make: "Scania", model: "R460", type: "Prime mover", condition: "Used", year: 2017, km: 520000, axle: "6x4", hp: 460, price: 6900000 },
  { id: 5, make: "Sinotruk", model: "Howo 371", type: "Tipper", condition: "New", year: 2025, km: 0, axle: "6x4", hp: 371, price: 7400000, featured: true },
  { id: 6, make: "Mitsubishi Fuso", model: "Canter FE85", type: "Light truck", condition: "Used", year: 2019, km: 140000, axle: "4x2", hp: 150, price: 2950000 },
  { id: 7, make: "MAN", model: "TGS 33.480", type: "Tipper", condition: "Used", year: 2016, km: 380000, axle: "6x4", hp: 480, price: 6200000 },
  { id: 8, make: "Locally built", model: "3-axle skeleton trailer", type: "Trailer", condition: "New", year: 2025, km: 0, axle: "3-axle", hp: null, price: 1850000 },
  { id: 9, make: "Locally built", model: "Flatbed trailer 40ft", type: "Trailer", condition: "Used", year: 2021, km: null, axle: "3-axle", hp: null, price: 1450000 },
  { id: 10, make: "Isuzu", model: "FVR 34 water bowser", type: "Tanker", condition: "Used", year: 2019, km: 210000, axle: "4x2", hp: 240, price: 6300000 },
  { id: 11, make: "Mercedes-Benz", model: "Axor 3340", type: "Tipper", condition: "Used", year: 2015, km: 450000, axle: "6x4", hp: 400, price: 5100000 },
  { id: 12, make: "Locally built", model: "Fuel tanker trailer 40,000L", type: "Tanker", condition: "New", year: 2025, km: 0, axle: "3-axle", hp: null, price: 3900000 },
];

// ---------------------------------------------------------------------------
const kes = (n) => "KES " + Math.round(n).toLocaleString("en-KE");
const $ = (sel, root = document) => root.querySelector(sel);
const waLink = (text) => `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(text)}`;

document.querySelectorAll("[data-whatsapp]").forEach((a) => (a.href = `https://wa.me/${WHATSAPP_NUMBER}`));
$("#year").textContent = new Date().getFullYear();

// Mobile nav
const toggle = $(".nav-toggle");
const menu = $("#nav-menu");
toggle.addEventListener("click", () => {
  const open = menu.classList.toggle("open");
  toggle.setAttribute("aria-expanded", open);
});
menu.addEventListener("click", (e) => {
  if (e.target.tagName === "A") { menu.classList.remove("open"); toggle.setAttribute("aria-expanded", "false"); }
});

// ---------------------------------------------------------------------------
// Inventory rendering & filtering
// ---------------------------------------------------------------------------
const filters = $("#filters");
const grid = $("#truck-grid");
const count = $("#result-count");

function fillSelect(select, values) {
  [...new Set(values)].sort().forEach((v) => select.add(new Option(v, v)));
}
fillSelect(filters.type, TRUCKS.map((t) => t.type));
fillSelect(filters.make, TRUCKS.map((t) => t.make));
TRUCKS.forEach((t) => $("#interest").add(new Option(`${t.year} ${t.make} ${t.model}`, t.id)));

function card(t) {
  const title = `${t.year} ${t.make} ${t.model}`;
  const specs = [
    t.axle,
    t.hp ? `${t.hp} hp` : null,
    t.km === 0 ? "0 km" : t.km ? `${t.km.toLocaleString("en-KE")} km` : null,
    t.type,
  ].filter(Boolean);
  const img = t.image
    ? `<img src="${t.image}" alt="${title}" loading="lazy">`
    : `<img class="placeholder" src="assets/truck.svg" alt="" aria-hidden="true">`;
  return `
    <article class="card truck">
      <div class="truck-img">
        <span class="badge ${t.condition === "New" ? "new" : ""}">${t.condition}</span>
        ${img}
      </div>
      <div class="truck-body">
        <h3>${t.make} ${t.model}</h3>
        <ul class="specs">${[t.year, ...specs].map((s) => `<li>${s}</li>`).join("")}</ul>
        <div class="price">${kes(t.price)}</div>
        <div class="truck-actions">
          <a class="btn" href="${waLink(`Hi Autotrucks, I'm interested in the ${title} (${kes(t.price)}). Is it available?`)}" target="_blank" rel="noopener">Enquire</a>
          <button class="btn btn-ghost" data-finance="${t.price}">Finance</button>
        </div>
      </div>
    </article>`;
}

function render() {
  const f = Object.fromEntries(new FormData(filters));
  const q = (f.q || "").trim().toLowerCase();
  let list = TRUCKS.filter((t) =>
    (!f.type || t.type === f.type) &&
    (!f.make || t.make === f.make) &&
    (!f.condition || t.condition === f.condition) &&
    (!q || `${t.make} ${t.model} ${t.type} ${t.year}`.toLowerCase().includes(q))
  );
  const sorters = {
    featured: (a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0),
    "price-asc": (a, b) => a.price - b.price,
    "price-desc": (a, b) => b.price - a.price,
    "year-desc": (a, b) => b.year - a.year,
  };
  list.sort(sorters[f.sort] || sorters.featured);

  count.textContent = `${list.length} ${list.length === 1 ? "truck" : "trucks"} found`;
  grid.innerHTML = list.length
    ? list.map(card).join("")
    : `<p class="empty">No trucks match those filters. <a href="#contact">Tell us what you need</a> and we'll source it.</p>`;

  document.querySelectorAll(".cat").forEach((c) => c.classList.toggle("active", c.dataset.type === f.type));
}

filters.addEventListener("input", render);
filters.addEventListener("submit", (e) => e.preventDefault());

document.querySelectorAll(".cat").forEach((btn) =>
  btn.addEventListener("click", () => {
    filters.type.value = filters.type.value === btn.dataset.type ? "" : btn.dataset.type;
    render();
    $("#inventory").scrollIntoView();
  })
);

grid.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-finance]");
  if (!btn) return;
  calc.price.value = btn.dataset.finance;
  updateCalc();
  $("#finance").scrollIntoView();
});

// ---------------------------------------------------------------------------
// Finance calculator (standard amortised loan)
// ---------------------------------------------------------------------------
const calc = $("#calc");
function updateCalc() {
  const price = Math.max(0, +calc.price.value || 0);
  const depPct = +calc.deposit.value;
  const months = +calc.term.value;
  const r = (+calc.rate.value || 0) / 100 / 12;
  const deposit = price * depPct / 100;
  const principal = price - deposit;
  const monthly = r === 0 ? principal / months : principal * r / (1 - Math.pow(1 + r, -months));

  calc.depositOut.value = `${depPct}% (${kes(deposit)})`;
  calc.termOut.value = `${months} months`;
  $("#monthly").textContent = price ? kes(monthly) : "—";
  $("#calc-breakdown").textContent = price
    ? `Loan ${kes(principal)} · total repaid ${kes(monthly * months)}`
    : "";
}
calc.addEventListener("input", updateCalc);
calc.addEventListener("submit", (e) => e.preventDefault());

// ---------------------------------------------------------------------------
// Enquiry form → WhatsApp
// ---------------------------------------------------------------------------
$("#enquiry").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.target;
  const truck = TRUCKS.find((t) => String(t.id) === f.interest.value);
  const lines = [
    "Hi Autotrucks, I'd like a quote.",
    `Name: ${f.name.value}`,
    `Phone: ${f.phone.value}`,
    truck ? `Truck: ${truck.year} ${truck.make} ${truck.model}` : null,
    f.message.value ? `Message: ${f.message.value}` : null,
  ].filter(Boolean);
  window.open(waLink(lines.join("\n")), "_blank", "noopener");
  $("#form-status").textContent = "Opening WhatsApp… If nothing happens, call us on the number listed.";
});

render();
updateCalc();

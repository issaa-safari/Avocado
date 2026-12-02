// TODO: switch to the dedicated Auto Trucks enquiries address once confirmed.
const ENQUIRY_EMAIL = "info@autoportsfreight.com";

const $ = (sel) => document.querySelector(sel);
$("#year").textContent = new Date().getFullYear();

// Mobile nav
const toggle = $(".nav-toggle");
const menu = $("#nav-menu");
toggle.addEventListener("click", () => {
  const open = menu.classList.toggle("open");
  toggle.setAttribute("aria-expanded", open);
});
menu.addEventListener("click", (e) => {
  if (e.target.tagName === "A") {
    menu.classList.remove("open");
    toggle.setAttribute("aria-expanded", "false");
  }
});

// Quote form → pre-filled email, marked as an Auto Trucks enquiry
$("#enquiry").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  const subject = `Auto Trucks transport enquiry: ${f.pickup} to ${f.delivery}`;
  const body = [
    "AUTO TRUCKS LOGISTICS – TRANSPORT ENQUIRY",
    "",
    `Name: ${f.fullname}`,
    f.company ? `Company: ${f.company}` : null,
    `Email: ${f.email}`,
    f.phone ? `Phone: ${f.phone}` : null,
    "",
    `Pickup: ${f.pickup}`,
    `Delivery: ${f.delivery}`,
    `Cargo type: ${f.cargo}`,
    "",
    f.details ? `Details:\n${f.details}` : null,
  ].filter((l) => typeof l === "string").join("\n"); // drop empty optional fields, keep blank spacer lines
  location.href = `mailto:${ENQUIRY_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  $("#form-status").textContent = `Opening your email app… If nothing happens, email ${ENQUIRY_EMAIL} directly.`;
});

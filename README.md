# Autotrucks.co.ke

Static website for Autotrucks — truck sales, financing, parts and servicing in Kenya.

## Files
- `index.html` — page structure and content
- `styles.css` — styling (responsive, light/dark)
- `script.js` — inventory data, filters, finance calculator, enquiry form
- `assets/` — logo/illustrations

## Run locally
Open `index.html` in a browser, or serve it: `python3 -m http.server 8000`.

## Before going live
Search the code for `TODO` and replace the placeholders:
- Phone / WhatsApp number, email, physical address and opening hours
- Inventory list in `script.js` (`TRUCKS` array) — prices, specs, photos
- Default interest rate in the finance calculator
- Form handling: the enquiry form currently opens WhatsApp with the message pre-filled.
  Point it at your form backend (e.g. Formspree, Netlify Forms) if you prefer email.

## Deploy
Any static host works: GitHub Pages, Netlify, Cloudflare Pages, or cPanel upload.

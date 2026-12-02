# Auto Trucks Logistics — autotrucks.co.ke

Website for Auto Trucks Logistics Limited, a road-freight company within Auto Ports Group.
One static page: services, about, trade corridors, approach, and a quote-request form.

## Files
- `index.html` — page content
- `styles.css` — styling (responsive, light/dark)
- `script.js` — mobile menu and quote form
- `assets/truck.svg` — container-truck illustration and favicon

## Run locally
`python3 -m http.server 8000`, then open http://localhost:8000

## Before launch (search for `TODO`)
- Contacts currently point to the Auto Ports Group desk (info@autoportsfreight.com, +254 706 533 444).
  Swap in dedicated Auto Trucks contacts once confirmed: `index.html` and `ENQUIRY_EMAIL` in `script.js`.
- The quote form opens the visitor's email app pre-filled. To receive submissions without that step,
  connect a form service (e.g. Formspree, Netlify Forms).
- Add photos of the actual fleet if available (the hero uses an illustration).
- Logo: `assets/logo.png` (transparent PNG cut from the supplied artwork). A vector (SVG) version would be sharper.

## Deploy
Any static host: Vercel, Netlify, GitHub Pages, Cloudflare Pages or cPanel. Point autotrucks.co.ke at it.

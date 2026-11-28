# BeautyKart — Website + Digital Catalogues

A Node.js 18+ website with the existing BeautyKart storefront/admin backend and a searchable digital catalogue library.

## What's included

- Existing BeautyKart homepage, shop, cart, customer login, checkout, franchise inquiry and admin portal.
- Three searchable, page-by-page digital catalogues:
  - Colors Queen — 125 pages
  - Mila Beauté — 69 pages
  - Nature's Essence — 31 pages
- Brand-specific product sections for browsing categories such as nails, lips, eyes, face makeup and skincare.
- Catalogue search across extracted page text (product names, item codes, ingredients and other readable PDF text).
- Responsive catalogue cards, full-screen page reader, previous/next controls, keyboard arrows and Escape-to-close.
- Web-optimized WebP page images to keep the site lightweight.
- Backend static-file serving restricted to the homepage and public assets.

## Run locally on Windows

1. Install Node.js 18 or newer from https://nodejs.org/.
2. Extract the ZIP to a folder you can write to.
3. Copy `.env.example` and rename the copy to `.env`.
4. Set a unique, strong `ADMIN_PASSWORD` in `.env` (16+ characters recommended).
5. Open a terminal in the project folder and run:

   ```bash
   npm start
   ```

   Or double-click `Start BeautyKart.bat`.
6. Open http://localhost:3000.

## Live Server / static hosting

The catalogue library and policy pages do not require the Node backend and can be hosted by any static web server. Keep the `assets/` folder beside `index.html`, or configure the host to publish the entire project directory.

Customer login, orders and admin features require `node server.js`; static hosting alone cannot provide those APIs.

## Admin portal

Open the website footer's Admin link or visit http://localhost:3000/#/admin. Sign in using the `ADMIN_PASSWORD` you set in `.env`.

Before accepting UPI orders, configure your UPI ID and QR code in Admin → Settings. Orders remain in "Placed" status until you independently verify the payment and update the status in Admin → Orders.

## Email notifications

Email is optional. To enable outgoing email, set `GMAIL_USER` and `GMAIL_APP_PASSWORD` in `.env` using a Google App Password. If email is not configured, messages are retained in the local database outbox.

## Deployment

Deploy to a Node.js host (Render, Railway, VPS, etc.) with Node 18+. Set environment variables in the host dashboard rather than uploading `.env`. Set `SECURE_COOKIES=1` when HTTPS is enabled. Use persistent storage for the `data/` directory and back it up regularly. Always use HTTPS.

## Important notes and current limitations

- The catalogue library is a web-optimized page-image edition, not a downloadable copy of the original PDFs. Search uses selectable PDF text plus OCR on pages that contained no selectable text. OCR can misread small print, stylized fonts, shade codes or low-contrast text, so verify important details against the displayed page.
- Catalogue pages reproduce the supplied catalogue content. Prices, shades, stock and product availability may change; confirm them with the seller before purchase.
- The shop seed data contains six BeautyKart sample products. Verify product claims, prices, ratings, review counts, photos and inventory before using them as live commercial listings.
- Checkout uses UPI QR + a customer-entered transaction reference. It does not automatically verify payments; an administrator must verify payment manually. A payment gateway integration is required for automatic verification.
- The backend stores data in a local JSON file. This is suitable for a small demonstration or low-volume setup, not a high-traffic production store. A managed database, automated backups and monitoring are recommended.
- Admin sessions are held in server memory and end when the server restarts. The application does not yet include a full CSRF protection strategy, multi-admin roles, password reset, audit log or advanced fraud controls.
- Tailwind CSS and Three.js are loaded from third-party CDNs, and Google Fonts are loaded remotely. An internet connection is needed for those enhancements; production deployment should pin/build these dependencies locally.
- Email delivery depends on valid Gmail App Password settings and may fail due to provider restrictions. Check the backend outbox/logs.
- This package intentionally does not include a `.env` file or any uploaded credentials. Create your own private `.env` before enabling admin access.

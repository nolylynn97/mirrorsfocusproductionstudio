# Mirrors Focus Studio: website & shop

A portfolio website with an online shop:

- **Shoot packages**: customers pick a date on a calendar and pay a deposit. Fully booked dates are blocked automatically.
- **Studio hire**: booked by the hour. Times already taken can't be double-booked.
- **Prints & albums**: stock is tracked. Items sell out automatically and stock comes back if an order is cancelled.
- **Digital downloads**: unlocked in the customer's account once they've paid.
- **Customer accounts**: order history, receipts, balances and downloads.
- **M-Pesa STK push**: the customer gets a prompt on their phone and enters their PIN.
- **Admin dashboard** at `/admin`: orders, upcoming bookings, products, inquiries, client reviews and aggregate visit counts.
- **Client inquiries and reviews** are stored in the local SQLite database. Reviews stay private until an admin approves them, and can only be published when the client has opted in.
- **Privacy-friendly analytics** counts page views by day and page, without collecting visitor age or gender or storing visitor identities.

Unpaid orders hold their date, time or stock for **30 minutes**, then are released.

## Run it on your computer

1. Install Node.js **22.13 or newer** from https://nodejs.org (LTS).
2. Open this folder in VS Code, then open a terminal (**Terminal → New Terminal**).
3. Start the server:
   ```
   npm start
   ```
4. Open http://localhost:3000

Nothing else needs installing: the database is built into Node.js and is saved in `data/shop.db`.

### Admin login

Your admin email and password are in the `.env` file (`ADMIN_EMAIL`, `ADMIN_PASSWORD`).
Log in at http://localhost:3000/account, then click **Studio admin**.
Change them in `.env` whenever you like and restart the server.
Use **Inquiries, reviews & visits** in the admin dashboard to review submissions, moderate reviews, delete stored records, and see aggregate visits for the last 30 days.

### Test payments

`MPESA_ENV=mock` in `.env` fakes M-Pesa: payments go through about 6 seconds after checkout.
Use a phone number ending in **000** (e.g. 0712 345 000) to test a cancelled payment.

## Going live with real M-Pesa

1. Create an account at https://developer.safaricom.co.ke and an app with **Lipa Na M-Pesa Sandbox**.
2. In `.env` set `MPESA_ENV=sandbox` and fill in `MPESA_CONSUMER_KEY` and `MPESA_CONSUMER_SECRET`.
   Test with the Safaricom sandbox test numbers.
3. When your **paybill or till** is approved for Lipa Na M-Pesa Online ("Go Live" on the Daraja portal), set:
   - `MPESA_ENV=production`
   - `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`, `MPESA_PASSKEY`: the live keys from Safaricom
   - `MPESA_SHORTCODE`: your paybill (or the store number for a till)
   - For a till: `MPESA_TRANSACTION_TYPE=CustomerBuyGoodsOnline` and `MPESA_PARTY_B=<till number>`
   - `PUBLIC_URL=https://your-domain` so Safaricom can send payment confirmations
4. Never share your `.env` file or paste the keys anywhere public.

## Putting the site online

This needs a host that runs Node.js and keeps files between restarts (for the database), for example
a small VPS (Truehost, DigitalOcean, Hetzner) or Render / Railway with a **persistent disk**.

- Upload everything **except** `data/`, `.env` and `index.backup.html`, then create `.env` on the server.
- Set `NODE_ENV=production` and `PUBLIC_URL=https://your-domain`.
- Serve it over **HTTPS** (required for M-Pesa and secure logins).
- If it sits behind a proxy such as Nginx or Render, set `TRUST_PROXY=1`.
- Back up `data/shop.db` regularly: it holds all customers and orders.

## Adding your content

| What | Where |
| --- | --- |
| Portfolio and hero photos | Put images in `public/media/photos/` and edit `public/index.html` |
| Product photos | Admin → Products & stock → Edit → Image: `images/your-photo.jpg` |
| Prices, deposits, stock | Admin → Products & stock |
| Digital download files | Put the file in `private/downloads/`, then put its file name on the product |
| Delivery fee, studio hours | `.env`: `DELIVERY_FEE`, `STUDIO_OPEN_HOUR`, `STUDIO_CLOSE_HOUR` |
| Showreel video | `const videoId = ""` near the bottom of `public/index.html` |

The starter prices (e.g. wedding KES 150,000) are **examples only**. Set your real prices in the admin.

## Folder layout

```
server.js            web server
src/                 backend: database, accounts, shop rules, M-Pesa
public/              everything visitors see (HTML, CSS, JS, images)
private/downloads/   paid digital files (never public)
data/shop.db         database (created automatically)
.env                 your private settings and keys
```

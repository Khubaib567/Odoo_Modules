# Odoo Order Sync Middleware

Shopify + WooCommerce  →  **Node.js middleware (BullMQ + Redis + PostgreSQL)**  →  Odoo (master)

```
Shopify ─┐                         ┌─ Odoo: partner, sale.order, invoice, payment
         ├─ webhook ─► queue ─► orderWorker
Woo ─────┘
Odoo ─ poll deliveries ─► fulfillmentWorker ─► Shopify fulfillment / Woo completed + tracking
Odoo ─ poll stock moves ─► inventoryWorker ──► Shopify + Woo stock (Odoo = master)
```

## Layout

```
src/
  server.js              API process (webhook endpoints, /health)
  worker.js              Worker process (orders, fulfillment, inventory)
  config.js, logger.js, queues.js
  webhooks/              shopify.js, woocommerce.js, odoo.js
  workers/               orderWorker.js, fulfillmentWorker.js, inventoryWorker.js
  clients/               odooClient.js (JSON-2 API), shopifyClient.js (GraphQL), wooClient.js
  mappers/               orderMapper.js, statusMapper.js
  services/settlement.js invoice + payment registration
  db/                    schema.sql, index.js, mappings.js, syncLog.js, migrate.js
scripts/
  checkConnections.js    verifies Postgres, Redis, Odoo, Shopify, Woo
  registerWebhooks.js    registers webhooks in Shopify and WooCommerce
```

## 1. Prerequisites

**Odoo**
- Module `odoo_order_sync` installed (fields `x_source`, `x_external_id`, `x_external_number` + unique constraint).
- An API key for a dedicated user (JSON-2 API, Odoo 19+). Keys expire (max 3 months): put a rotation reminder in your calendar.
- Journals for Stripe / PayPal / COD: put their IDs in `ODOO_JOURNALS`.
- A service product whose Internal Reference equals `ODOO_SHIPPING_SKU` (for shipping lines), or leave the variable empty.
- Inventory + Sales apps installed. Install **Shipping Connectors (delivery)** if you want carrier and tracking number on deliveries.
- Every product/variant has a unique Internal Reference = the SKU in the stores.

**Shopify**: Dev Dashboard app with the scopes you released, installed on the store. `SHOPIFY_CLIENT_SECRET` is also the webhook HMAC secret.

**WooCommerce**: Read/Write REST API keys; choose a random `WOO_WEBHOOK_SECRET` (`openssl rand -hex 32`). Use HTTPS (plain HTTP works for local testing only).

## 2. Run

```bash
cp .env.example .env        # fill it in
npm install
npm run check               # every line should say OK
npm run start:api           # terminal 1
npm run start:worker        # terminal 2
```

Docker: `docker compose up -d --build` (edit the Postgres password in `docker-compose.yml` first).
`docker compose logs -f api worker` to log the messages for api worker container.
`docker compose exec api node scripts/deleteWebhooks.js` delete the webhooks on Shopify & WooCommerce.
`docker compose exec api node scripts/registerWebhooks.js` register the webhooks on Shopify & WooCommerce.
`docker compose up -d --build --force-recreate api worker` rebuild the api & worker images on docker desktop.
`docker compose exec api node scripts/checkConnections.js`
check application connection status.

PowerShell Command to Listen on linux interface host 0.0.0.0 & relies on localhost :

`netsh interface portproxy add v4tov4 listenport=10004 listenaddress=0.0.0.0 connectport=10004 connectaddress=127.0.0.1`

Allow Port 10004 through Windows Firewall for linux appication : 

`New-NetFirewallRule -DisplayName "LocalWP Docker Access" -Direction Inbound -LocalPort 10004 -Protocol TCP -Action Allow`


The schema is created automatically on start (`npm run migrate` runs it manually). Use a **separate** PostgreSQL database from Odoo's.

## 3. Register webhooks (needs a public HTTPS URL, use ngrok locally)

```bash
npm run register-webhooks -- https://sync.yourcompany.com
```

Or create them by hand: Shopify `orders/create, orders/updated, orders/cancelled, orders/paid` → `/webhooks/shopify`; WooCommerce `order.created, order.updated, order.deleted` → `/webhooks/woocommerce`.

Optional: an Odoo automated action (Stock Picking → Done) sending a webhook to `/webhooks/odoo` with header `X-Odoo-Secret: <ODOO_WEBHOOK_SECRET>` makes fulfillment push immediately instead of waiting for the poll.

## 4. How events are handled

| Event | What happens |
|---|---|
| Order created (paid / COD / on-hold) | Find or create partner → create sale order with SKU lines → confirm → save mapping → invoice + payment if paid |
| Woo `pending` / `failed` | Ignored until it becomes processing / on-hold / completed |
| Order updated | Compared with the saved state; only status, payment and shipping address changes are applied; stale and duplicate events are skipped |
| Paid later (COD, bank transfer) | Payment registered on the gateway's journal |
| Cancelled | Odoo order cancelled if nothing shipped or invoiced, otherwise a Slack/log alert asks for manual review |
| Delivery validated in Odoo | Shopify fulfillment (partial supported) or Woo tracking + `completed`; then invoice/payment settled |
| Odoo stock changes | Absolute stock pushed to Shopify and Woo; full resync nightly |

Idempotency: BullMQ `jobId` per delivery ID, `UNIQUE(source, external_id)` in `order_map`, the Odoo unique constraint, and a per-order advisory lock.

Alerts (log + optional Slack): final job failure, total mismatch, refund detected, manual cancellation needed.

## 5. Known limits (first version)

- **Not yet tested against your live systems.** Run it on test stores and a test Odoo database first. The Odoo invoice and payment steps use the standard wizards (`sale.advance.payment.inv`, `account.payment.register`) and may need small adjustments for your Odoo version and accounting setup.
- **Refunds** are detected and alerted, but credit notes are not created automatically.
- **No reconciliation job** for missed webhooks yet (Woo auto-disables webhooks after repeated failures: check them).
- **Taxes / currency**: Odoo computes taxes from product defaults and uses its own pricelist currency. A mismatch with the store total raises a `TOTAL_MISMATCH` warning.
- Invoicing uses the "delivered quantities" mode, so prepaid orders are invoiced after delivery unless products invoice on ordered quantities.
- Woo variation SKUs are looked up through `/products?sku=`: verify that variation SKUs resolve in your store.
- Shopify stock is set at one location (`SHOPIFY_LOCATION_ID`, default first active location).
- Order edits that change items after confirmation are not applied (shipping address, status and payment are).

## 6. Test checklist

1. `npm run check`
2. Paid test order in each store → one Odoo order, invoice and payment; `sync_log` row = `success`.
3. Send the same webhook twice → no duplicate.
4. Unknown SKU → job retries, then `failed` + alert, nothing half-created.
5. Validate the delivery in Odoo → fulfillment/tracking in the store within a minute.
6. Change stock in Odoo → store stock updates within the poll interval.
7. Cancel an unshipped order in the store → Odoo order cancelled.

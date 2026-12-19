// Usage: npm run check
import { config } from '../src/config.js';
import * as odoo from '../src/clients/odooClient.js';
import * as shopify from '../src/clients/shopifyClient.js';
import * as woo from '../src/clients/wooClient.js';
import { pool } from '../src/db/index.js';
import { connection } from '../src/queues.js';

async function step(name, fn) {
  try {
    const out = await fn();
    console.log(`OK    ${name}${out ? ` (${out})` : ''}`);
  } catch (err) {
    console.log(`FAIL  ${name}: ${err.message}${err.body ? ` ${JSON.stringify(err.body).slice(0, 300)}` : ''}`);
  }
}

await step('PostgreSQL', async () => { await pool.query('SELECT 1'); });
await step('Redis', async () => { await connection.ping(); });
// await step('Odoo API (JSON-2)', async () => { await odoo.ping(); });
// await step('Odoo custom fields x_source / x_external_id', async () => {
//   const ok = (await odoo.hasField('sale.order', 'x_source')) && (await odoo.hasField('sale.order', 'x_external_id'));
//   if (!ok) throw new Error('Install/upgrade the odoo_order_sync module');
// });
// for (const [gw, id] of Object.entries(config.odoo.journals)) {
//   await step(`Odoo journal ${gw} (#${id})`, async () => {
//     const r = await odoo.read('account.journal', [id], ['name', 'type']);
//     return r[0] ? `${r[0].name}, ${r[0].type}` : 'not found';
//   });
// }
// if (config.shopify.enabled) {
//   await step('Shopify token + shop', async () => (await shopify.shop()).shop.myshopifyDomain);
// } else console.log('SKIP  Shopify (not configured)');
if (config.woo.enabled) {
  await step('WooCommerce REST API', async () => { await woo.ping(); });
} else console.log('SKIP  WooCommerce (not configured)');

await pool.end();
connection.disconnect();

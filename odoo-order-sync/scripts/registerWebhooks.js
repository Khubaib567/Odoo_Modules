// Usage: npm run register-webhooks -- https://sync.yourcompany.com
import { config } from '../src/config.js';
import * as shopify from '../src/clients/shopifyClient.js';
import * as woo from '../src/clients/wooClient.js';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';


const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.secrets/.env') });

console.log("Webhook URL: " , process.env.WEBHOOK_PUBLIC_URL)

const publicUrl = (process.argv[2] || process.env.WEBHOOK_PUBLIC_URL || '').replace(/\/+$/, '');
if (!publicUrl.startsWith('https://')) {
  console.error('Pass your public HTTPS base URL, e.g. https://sync.yourcompany.com');
  process.exit(1);
}

if (config.shopify.enabled) {
  const callbackUrl = `${publicUrl}/webhooks/shopify`;
  const existing = await shopify.listWebhooks();
  for (const topic of ['ORDERS_CREATE', 'ORDERS_UPDATED', 'ORDERS_CANCELLED', 'ORDERS_PAID' , 'DRAFT_ORDERS_CREATE','DRAFT_ORDERS_UPDATE' , 'DRAFT_ORDERS_DELETE']) {
    const already = existing.some((w) => w.topic === topic && w.endpoint?.callbackUrl === callbackUrl);
    if (already) {
      console.log(`Shopify ${topic}: already registered`);
      continue;
    }
    try {
      await shopify.createWebhook(topic, callbackUrl);
      console.log(`Shopify ${topic}: registered`);
    } catch (err) {
      console.log(`Shopify ${topic}: FAILED ${err.message}`);
    }
  }
}

if (config.woo.enabled) {
  const deliveryUrl = `${publicUrl}/webhooks/woocommerce`;
  const existing = await woo.listWebhooks();
  for (const topic of ['order.created', 'order.updated', 'order.deleted']) {
    const already = existing.some((w) => w.topic === topic && w.delivery_url === deliveryUrl);
    if (already) {
      console.log(`Woo ${topic}: already registered`);
      continue;
    }
    try {
      await woo.createWebhook(`Odoo sync: ${topic}`, topic, deliveryUrl);
      console.log(`Woo ${topic}: registered`);
    } catch (err) {
      console.log(`Woo ${topic}: FAILED ${err.message}`);
    }
  }
}

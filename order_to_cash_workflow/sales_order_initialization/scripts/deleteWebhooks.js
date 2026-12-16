// Usage:
//   Delete ALL app webhooks:          node scripts/deleteWebhooks.js
//   Delete ONLY specific topic(s):    node scripts/deleteWebhooks.js ORDERS_CREATE DRAFT_ORDERS_DELETE
//   Delete ONLY matching callback URL: node scripts/deleteWebhooks.js https://ngrok-free.app

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import dotenv from 'dotenv';
import { config } from '../src/config.js';
import * as shopify from '../src/clients/shopifyClient.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.secrets/.env') });

const M_DELETE_WEBHOOK = `
mutation($id: ID!) {
  webhookSubscriptionDelete(id: $id) {
    deletedWebhookSubscriptionId
    userErrors { field message }
  }
}`;

if (!config.shopify.enabled) {
  console.error('Shopify is not configured in .secrets/.env');
  process.exit(1);
}

const args = process.argv.slice(2);
const urlFilter = args.find((a) => a.startsWith('http'));
const topicFilters = new Set(args.filter((a) => !a.startsWith('http')).map((t) => t.toUpperCase()));

const existing = await shopify.listWebhooks();
const targets = existing.filter((w) => {
  if (urlFilter && !w.endpoint?.callbackUrl?.startsWith(urlFilter.replace(/\/+$/, ''))) return false;
  if (topicFilters.size > 0 && !topicFilters.has(w.topic)) return false;
  return true;
});

if (targets.length === 0) {
  console.log('No matching Shopify webhooks found.');
  process.exit(0);
}

for (const w of targets) {
  try {
    const res = await shopify.graphql(M_DELETE_WEBHOOK, { id: w.id });
    const errs = res.webhookSubscriptionDelete.userErrors;
    if (errs.length) {
      console.log(`Shopify ${w.topic} (${w.id}): FAILED ${errs.map((e) => e.message).join('; ')}`);
    } else {
      console.log(`Shopify ${w.topic} (${w.endpoint?.callbackUrl}): deleted`);
    }
  } catch (err) {
    console.log(`Shopify ${w.topic} (${w.id}): FAILED ${err.message}`);
  }
}

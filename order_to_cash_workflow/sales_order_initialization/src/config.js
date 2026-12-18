import path from 'node:path';
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { syncLocalWpPortToEnv } from "../scripts/syncLocalWPortToEnv.js"


const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.secrets/.env') });


const env = process.env;
const int = (v, d) => (v !== undefined && v !== '' ? parseInt(v, 10) : d);
const bool = (v, d) =>
  v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
const json = (v, d) => {
  if (!v) return d;
  try {
    return JSON.parse(v);
  } catch {
    throw new Error(`Invalid JSON in environment variable: ${v}`);
  }
};

const trimSlash = (u) => (u || '').replace(/\/+$/, '');
const storeHandle = (s) =>
  (s || '').replace(/^https?:\/\//, '').replace(/\.myshopify\.com.*$/, '').replace(/\/.*$/, '');

export const config = {
  env: env.NODE_ENV || 'development',
  port: int(env.PORT, 3000),
  logLevel: env.LOG_LEVEL || 'info',
  databaseUrl: env.DATABASE_URL,
  redisUrl: env.REDIS_URL || 'redis://localhost:6379',
  slackWebhookUrl: env.SLACK_WEBHOOK_URL || '',

  odoo: {
    url: trimSlash(env.ODOO_URL),
    db: env.ODOO_DB,
    apiKey: env.ODOO_API_KEY,
    journals: json(env.ODOO_JOURNALS, {}),
    shippingSku: env.ODOO_SHIPPING_SKU || '',
    autoInvoice: bool(env.ODOO_AUTO_INVOICE, true),
    webhookSecret: env.ODOO_WEBHOOK_SECRET || '',
  },

  shopify: {
    store: storeHandle(env.SHOPIFY_STORE),
    clientId: env.SHOPIFY_CLIENT_ID,
    clientSecret: env.SHOPIFY_CLIENT_SECRET, // also the webhook HMAC secret
    apiVersion: env.SHOPIFY_API_VERSION || '2026-10',
    locationId: env.SHOPIFY_LOCATION_ID || '',
    get enabled() {
      return Boolean(this.store && this.clientId && this.clientSecret);
    },
  },

  woo: {
    url: trimSlash(syncLocalWpPortToEnv()),
    signatureUrl : env.WOO_SIGNATURE_URL,
    key: env.WOO_CONSUMER_KEY,
    secret: env.WOO_CONSUMER_SECRET,
    webhookSecret: env.WOO_WEBHOOK_SECRET,
    get enabled() {
      return Boolean(this.url && this.key && this.secret);
    },
  },

  jobs: {
    fulfillmentPollMs: int(env.FULFILLMENT_POLL_MS, 60000),
    fulfillmentLookbackHours: int(env.FULFILLMENT_LOOKBACK_HOURS, 72),
    inventoryPollMs: int(env.INVENTORY_POLL_MS, 120000),
    inventoryFullCron: env.INVENTORY_FULL_SYNC_CRON || '0 3 * * *',
  },
};

export function assertEnv(...paths) {
  const missing = paths.filter((p) => {
    const v = p.split('.').reduce((o, k) => (o == null ? o : o[k]), config);
    return v === undefined || v === null || v === '';
  });
  if (missing.length) throw new Error(`Missing required configuration: ${missing.join(', ')}`)
    
}

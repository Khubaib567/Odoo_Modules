import express from 'express';
import { config, assertEnv } from './config.js';
import { logger } from './logger.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/index.js';
import { connection, ordersQueue, fulfillmentQueue, inventoryQueue } from './queues.js';
import { shopifyWebhook } from './webhooks/shopify.js';
import { wooWebhook } from './webhooks/woocommerce.js';
import { odooWebhook } from './webhooks/odoo.js';


// console.log("Config: " , config);

assertEnv('databaseUrl', 'redisUrl');
if (config.shopify.enabled === false && config.woo.enabled === false) {
  throw new Error('Configure at least one store (Shopify or WooCommerce)');
}

await migrate();

const app = express();
app.set('trust proxy', 1);

// Webhook routes read the RAW body themselves (needed for signature checks)
if (config.shopify.enabled) app.use('/webhooks/shopify', shopifyWebhook);
if (config.woo.enabled) {
  assertEnv('woo.webhookSecret');
  app.use('/webhooks/woocommerce', wooWebhook);
}
app.use('/webhooks/odoo', odooWebhook);

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    await connection.ping();
    res.json({ ok: true });
  } catch (err) {
    res.status(503).json({ ok: false, error: err.message });
  }
});

const server = app.listen(config.port, () => logger.info({ port: config.port }, 'API listening'));

async function shutdown(signal) {
  logger.info({ signal }, 'shutting down API');
  server.close();
  await Promise.allSettled([ordersQueue.close(), fulfillmentQueue.close(), inventoryQueue.close()]);
  await pool.end().catch(() => {});
  connection.disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

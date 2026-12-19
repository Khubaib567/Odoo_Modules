import { assertEnv } from './config.js';
import { logger } from './logger.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/index.js';
import { connection } from './queues.js';
import { startOrderWorker } from './workers/orderWorker.js';
import { startFulfillmentWorker } from './workers/fulfillmentWorker.js';
import { startInventoryWorker } from './workers/inventoryWorker.js';

// assertEnv('databaseUrl', 'redisUrl', 'odoo.url', 'odoo.db', 'odoo.apiKey');
// await migrate();

const workers = [
  startOrderWorker(),
  await startFulfillmentWorker(),
  await startInventoryWorker(),
];
logger.info('workers started: orders, fulfillment, inventory');

async function shutdown(signal) {
  logger.info({ signal }, 'shutting down workers');
  await Promise.allSettled(workers.map((w) => w.close()));
  await pool.end().catch(() => {});
  connection.disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

import { Worker } from 'bullmq';
import { connection, inventoryQueue } from '../queues.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { notify } from '../utils/notify.js';
import { kvGet, kvSet } from '../db/index.js';
import * as odoo from '../clients/odooClient.js';
import * as shopify from '../clients/shopifyClient.js';
import * as woo from '../clients/wooClient.js';

const CURSOR_KEY = 'inventory_cursor';

/** Odoo is the master: push absolute quantities to every configured store. */
async function pushStock(items) {
  if (!items.length) return;
  const errors = [];

  if (config.shopify.enabled) {
    const r = await shopify.setAvailable(items);
    if (r.missing.length) logger.warn({ skus: r.missing.slice(0, 20) }, 'SKUs not found in Shopify');
    errors.push(...r.errors.map((e) => `Shopify: ${e}`));
  }
  if (config.woo.enabled) {
    const r = await woo.setStock(items);
    if (r.missing.length) logger.warn({ skus: r.missing.slice(0, 20) }, 'SKUs not found in WooCommerce');
    errors.push(...r.errors.map((e) => `WooCommerce: ${e}`));
  }
  if (errors.length) throw new Error(errors.slice(0, 10).join(' | '));
}

async function incremental() {
  const cursor = (await kvGet(CURSOR_KEY)) || odoo.toOdooDatetime(Date.now() - 5 * 60 * 1000);
  const moves = await odoo.movesChangedSince(cursor);
  if (!moves.length) return { changed: 0 };

  const productIds = [...new Set(moves.map((m) => m.product_id[0]))];
  const stock = await odoo.freeQtyByProductIds(productIds);
  await pushStock(stock);
  await kvSet(CURSOR_KEY, moves[moves.length - 1].write_date);
  return { changed: stock.length };
}

async function full() {
  const stock = await odoo.allFreeQty();
  for (let i = 0; i < stock.length; i += 200) await pushStock(stock.slice(i, i + 200));
  return { total: stock.length };
}

export async function startInventoryWorker() {
  await inventoryQueue.upsertJobScheduler(
    'inventory-poll',
    { every: config.jobs.inventoryPollMs },
    { name: 'poll', opts: { attempts: 1 } }
  );
  await inventoryQueue.upsertJobScheduler(
    'inventory-full',
    { pattern: config.jobs.inventoryFullCron },
    { name: 'full', opts: { attempts: 2 } }
  );

  const worker = new Worker(
    'inventory',
    async (job) => (job.name === 'full' ? full() : incremental()),
    { connection, concurrency: 1 }
  );
  worker.on('failed', async (job, err) => {
    logger.error({ job: job?.name, err: err.message }, 'inventory job failed');
    await notify(`Inventory sync failed (${job?.name})`, err.message);
  });
  return worker;
}

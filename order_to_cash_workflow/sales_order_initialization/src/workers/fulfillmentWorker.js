import { Worker } from 'bullmq';
import { connection, fulfillmentQueue } from '../queues.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { notify } from '../utils/notify.js';
import * as odoo from '../clients/odooClient.js';
import * as shopify from '../clients/shopifyClient.js';
import * as woo from '../clients/wooClient.js';
import * as mappings from '../db/mappings.js';
import { settle } from '../services/settlement.js';

/** Push one validated Odoo delivery back to the originating store. */
async function pushPicking(picking) {
  const odooOrderId = picking.sale_id[0];
  const map = await mappings.findMapByOdooOrder(odooOrderId);
  if (!map) {
    await mappings.markPickingPushed({ pickingId: picking.id, odooOrderId, result: 'no-map' });
    return 'no-map';
  }

  const items = await odoo.getPickingItems(picking.id);
  if (!items.length) {
    await mappings.markPickingPushed({ pickingId: picking.id, odooOrderId, source: map.source, externalId: map.external_id, result: 'no-items' });
    return 'no-items';
  }

  const info = await odoo.getOrderInfo(odooOrderId);
  const isComplete = info.delivery_status ? info.delivery_status === 'full' : true;
  const tracking = {
    number: picking.carrier_tracking_ref || '',
    company: Array.isArray(picking.carrier_id) ? picking.carrier_id[1] : '',
  };

  // Record the status first so the echo webhook from the store changes nothing
  await mappings.updateMap(map.source, map.external_id, {
    status: isComplete ? 'shipped' : 'partially_shipped',
  });

  let result = 'pushed';
  if (map.source === 'shopify') {
    if (!config.shopify.enabled) throw new Error('Shopify is not configured');
    const r = await shopify.createFulfillment({ orderId: map.external_id, items, tracking });
    if (r.skipped) result = `skipped: ${r.reason}`;
    else if (r.unmatched?.length) result = `pushed, unmatched: ${r.unmatched.join(', ')}`;
  } else if (map.source === 'woocommerce') {
    if (!config.woo.enabled) throw new Error('WooCommerce is not configured');
    await woo.addTracking(map.external_id, tracking);
    if (isComplete) {
      await woo.setStatus(map.external_id, 'completed');
    } else {
      const list = items.map((i) => `${i.sku} x${i.qty}`).join(', ');
      await woo.addNote(map.external_id, `Part of your order has shipped: ${list}`, true);
    }
  }

  // Invoice (and register payment if already paid) now that goods are delivered
  const fresh = await mappings.findMapByOdooOrder(odooOrderId);
  if (fresh && !fresh.settled) {
    try {
      await settle(fresh);
    } catch (err) {
      await notify('Settlement after delivery failed', `${map.source} ${map.external_number}: ${err.message}`);
    }
  }

  await mappings.markPickingPushed({
    pickingId: picking.id,
    odooOrderId,
    source: map.source,
    externalId: map.external_id,
    result,
  });
  return result;
}

async function poll() {
  const since = odoo.toOdooDatetime(Date.now() - config.jobs.fulfillmentLookbackHours * 3600 * 1000);
  const pickings = await odoo.findDonePickings(since);
  const errors = [];
  let pushed = 0;

  for (const p of pickings) {
    if (await mappings.isPickingPushed(p.id)) continue;
    try {
      const r = await pushPicking(p);
      pushed += 1;
      logger.info({ picking: p.name, result: r }, 'delivery pushed');
    } catch (err) {
      errors.push(`${p.name}: ${err.message}`);
      logger.warn({ picking: p.name, err: err.message }, 'delivery push failed');
    }
  }
  if (errors.length) throw new Error(`Fulfillment push failed for ${errors.length} delivery(ies): ${errors.join(' | ')}`);
  return { checked: pickings.length, pushed };
}

export async function startFulfillmentWorker() {
  await fulfillmentQueue.upsertJobScheduler(
    'fulfillment-poll',
    { every: config.jobs.fulfillmentPollMs },
    { name: 'poll', opts: { attempts: 1 } }
  );

  const worker = new Worker('fulfillment', () => poll(), { connection, concurrency: 1 });
  worker.on('failed', async (job, err) => {
    logger.error({ err: err.message }, 'fulfillment poll failed');
    await notify('Fulfillment push failed', err.message);
  });
  return worker;
}

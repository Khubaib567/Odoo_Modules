import { Worker } from 'bullmq';
import { connection } from '../queues.js';
import { logger } from '../logger.js';
import { notify } from '../utils/notify.js';
import { isDuplicateError } from '../utils/errors.js';
import { withAdvisoryLock } from '../db/index.js';
import * as mappings from '../db/mappings.js';
import * as syncLog from '../db/syncLog.js';
import * as odoo from '../clients/odooClient.js';
import { normalizeOrder } from '../mappers/orderMapper.js';
import { mergeStatus } from '../mappers/statusMapper.js';
import { settle } from '../services/settlement.js';

const TOTAL_TOLERANCE = 0.05;

// ---------- create ----------
async function createOrder(order) {
  let odooId;
  let recovered = false;

  const existing = await odoo.findOrderByExternal(order.source, order.externalId);
  if (existing) {
    odooId = existing.id;
    recovered = true;
    if (['draft', 'sent'].includes(existing.state)) await odoo.confirmOrder(odooId);
  } else {
    const partnerId = await odoo.findOrCreatePartner(order);
    const shippingId = await odoo.ensureDeliveryPartner(partnerId, order);
    try {
      odooId = await odoo.createSaleOrder(order, partnerId, shippingId);
    } catch (err) {
      if (!isDuplicateError(err)) throw err;
      const again = await odoo.findOrderByExternal(order.source, order.externalId);
      if (!again) throw err;
      odooId = again.id;
      recovered = true;
    }
    if (!recovered) await odoo.confirmOrder(odooId);
  }

  const map = await mappings.saveMap({
    source: order.source,
    externalId: order.externalId,
    externalNumber: order.externalNumber,
    odooOrderId: odooId,
    status: order.status,
    paid: order.paid,
    gateway: order.gateway,
    total: order.total,
    currency: order.currency,
    shippingHash: order.shippingHash,
    lastEventAt: order.updatedAt ? new Date(order.updatedAt) : null,
  });

  const notes = [];
  if (recovered) notes.push('recovered existing Odoo order');
  if (order.test) notes.push('test order');

  if (order.paid) await settle(map);

  const info = await odoo.getOrderInfo(odooId);
  if (order.total && Math.abs(info.amount_total - order.total) > TOTAL_TOLERANCE) {
    const msg = `TOTAL_MISMATCH ${order.source} ${order.externalNumber}: store=${order.total} odoo=${info.amount_total} (${info.name})`;
    await notify('Order total mismatch', msg);
    return { result: 'warning', note: [msg, ...notes].join('; '), odooOrderId: odooId };
  }
  return { result: 'success', note: notes.join('; ') || null, odooOrderId: odooId };
}

// ---------- update ----------
async function cancelInOdoo(map) {
  const outcome = await odoo.cancelOrder(map.odoo_order_id);
  await mappings.updateMap(map.source, map.external_id, { status: 'cancelled' });
  if (outcome === 'manual') {
    const msg = `${map.source} order ${map.external_number} was cancelled in the store but Odoo order ${map.odoo_order_id} has deliveries/posted invoices: review manually`;
    await notify('Manual cancellation needed', msg);
    return { result: 'warning', note: msg };
  }
  return { result: 'success', note: `Odoo order ${outcome}` };
}

async function updateOrder(order, map) {
  const eventTime = order.updatedAt ? new Date(order.updatedAt) : null;
  if (eventTime && map.last_event_at && eventTime < new Date(map.last_event_at)) {
    return { result: 'ignored', note: 'stale event' };
  }

  const patch = {};
  const notes = [];
  if (eventTime) patch.last_event_at = eventTime;

  if (order.status === 'cancelled' && map.status !== 'cancelled') {
    await mappings.updateMap(map.source, map.external_id, patch);
    return cancelInOdoo(map);
  }

  if (order.status === 'refunded' && map.status !== 'refunded') {
    patch.status = 'refunded';
    const msg = `${order.source} order ${order.externalNumber} was refunded: create the credit note in Odoo manually`;
    notes.push(msg);
    await notify('Refund detected', msg);
  } else {
    const merged = mergeStatus(map.status, order.status);
    if (merged !== map.status) {
      patch.status = merged;
      notes.push(`status ${map.status} -> ${merged}`);
    }
  }

  if (order.paid && !map.paid) {
    patch.paid = true;
    if (order.gateway && order.gateway !== map.gateway) patch.gateway = order.gateway;
    notes.push('payment received');
  }

  if (order.shippingHash && order.shippingHash !== map.shipping_hash) {
    const info = await odoo.getOrderInfo(map.odoo_order_id);
    if (['draft', 'sent', 'sale'].includes(info.state)) {
      const partnerId = await odoo.findOrCreatePartner(order);
      const shippingId = await odoo.ensureDeliveryPartner(partnerId, order);
      await odoo.updateOrder(map.odoo_order_id, { partner_shipping_id: shippingId });
      patch.shipping_hash = order.shippingHash;
      notes.push('shipping address updated');
    } else {
      patch.shipping_hash = order.shippingHash;
      notes.push('shipping address changed but Odoo order is closed: ignored');
    }
  }

  const updated = (await mappings.updateMap(map.source, map.external_id, patch)) || map;

  // Retry settlement if it has not completed yet (e.g. a previous attempt failed)
  if (updated.paid && !updated.settled) {
    const s = await settle(updated);
    notes.push(`settlement: ${s}`);
  }

  const meaningful = notes.length > 0;
  return { result: meaningful ? 'success' : 'ignored', note: notes.join('; ') || 'no relevant change' };
}

// ---------- router ----------
async function syncOrder(order) {
  const map = await mappings.findMap(order.source, order.externalId);
  if (!map) {
    if (!order.eligible) return { result: 'ignored', note: `not eligible yet (${order.rawStatus})` };
    if (order.status === 'cancelled') return { result: 'ignored', note: 'cancelled before it was synced' };
    return createOrder(order);
  }
  return updateOrder(order, map);
}

async function cancelEvent(order) {
  const map = await mappings.findMap(order.source, order.externalId);
  if (!map) return { result: 'ignored', note: 'unknown order' };
  return cancelInOdoo(map);
}

const CANCEL_TOPICS = new Set(['orders/cancelled', 'order.deleted']);

async function processJob(job) {
  const { source, eventId, topic, payload } = job.data;
  const order = normalizeOrder(source, payload);
  await syncLog.updateEvent(source, eventId, { attempts: job.attemptsMade + 1 });

  const outcome = await withAdvisoryLock(`${source}:${order.externalId}`, () =>
    CANCEL_TOPICS.has(topic) ? cancelEvent(order) : syncOrder(order)
  );

  await syncLog.updateEvent(source, eventId, { result: outcome.result, error: outcome.note });
  logger.info({ source, order: order.externalNumber, topic, ...outcome }, 'order event processed');
  return outcome;
}

export function startOrderWorker() {
  const worker = new Worker('orders', processJob, {
    connection,
    concurrency: 5,
    limiter: { max: 20, duration: 1000 },
  });

  worker.on('failed', async (job, err) => {
    if (!job) return;
    const { source, eventId, topic } = job.data;
    const finalAttempt =
      err.name === 'UnrecoverableError' || job.attemptsMade >= (job.opts.attempts || 1);
    logger.warn({ source, eventId, attempt: job.attemptsMade, err: err.message }, 'order job failed');
    await syncLog
      .updateEvent(source, eventId, {
        result: finalAttempt ? 'failed' : 'pending',
        error: err.message,
        attempts: job.attemptsMade,
      })
      .catch(() => {});
    if (finalAttempt) {
      await notify(`Order sync failed (${source} ${topic})`, `event ${eventId}\n${err.message}`);
    }
  });

  return worker;
}

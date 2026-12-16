import crypto from 'node:crypto';
import express, { Router } from 'express';
import { config } from '../config.js';
import { fulfillmentQueue, inventoryQueue } from '../queues.js';

/**
 * Optional: let Odoo nudge the middleware (e.g. an automated action on stock.picking -> Done
 * that sends a webhook). Polling already covers everything, this just makes it faster.
 * Odoo must send the header  X-Odoo-Secret: <ODOO_WEBHOOK_SECRET>
 */
export const odooWebhook = Router();

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

odooWebhook.post('/', express.json({ limit: '1mb' }), async (req, res) => {
  if (!config.odoo.webhookSecret || !safeEqual(req.get('X-Odoo-Secret'), config.odoo.webhookSecret)) {
    return res.sendStatus(401);
  }
  const stamp = Date.now();
  await fulfillmentQueue.add('poll', {}, { jobId: `poll-now-${stamp}`, attempts: 1 });
  await inventoryQueue.add('poll', {}, { jobId: `inv-now-${stamp}`, attempts: 1 });
  res.sendStatus(202);
});

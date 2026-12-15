import crypto from 'node:crypto';
import express, { Router } from 'express';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { ordersQueue } from '../queues.js';
import { logEvent } from '../db/syncLog.js';
import { parseJsonSafe } from '../utils/json.js';

export const wooWebhook = Router();

const TOPICS = new Set(['order.created', 'order.updated', 'order.deleted']);

function validSignature(rawBody, header) {
  if (!header) return false;
  const digest = crypto.createHmac('sha256', config.woo.webhookSecret).update(rawBody).digest();
  const given = Buffer.from(header, 'base64');
  return given.length === digest.length && crypto.timingSafeEqual(given, digest);
}

wooWebhook.post('/', express.raw({ type: '*/*', limit: '5mb' }), async (req, res) => {
  if (!validSignature(req.body, req.get('X-WC-Webhook-Signature'))) return res.sendStatus(401);

  const topic = req.get('X-WC-Webhook-Topic');
  const eventId = req.get('X-WC-Webhook-Delivery-ID');

  // The ping sent when a webhook is saved is not JSON ("webhook_id=123"): acknowledge it
  let payload;
  try {
    payload = parseJsonSafe(req.body.toString('utf8'));
  } catch {
    return res.sendStatus(200);
  }
  if (!payload || !payload.id || !TOPICS.has(topic)) return res.sendStatus(200);
  if (!eventId) return res.sendStatus(400);

  try {
    await logEvent({ eventId, source: 'woocommerce', type: topic, payload });
    await ordersQueue.add(
      topic,
      { source: 'woocommerce', eventId, topic, payload },
      { jobId: `woo-${eventId}` }
    );
    return res.sendStatus(200);
  } catch (err) {
    logger.error({ err: err.message }, 'failed to enqueue WooCommerce webhook');
    return res.sendStatus(500);
  }
});

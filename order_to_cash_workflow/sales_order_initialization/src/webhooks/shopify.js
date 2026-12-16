import crypto from 'node:crypto';
import express, { Router } from 'express';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { ordersQueue } from '../queues.js';
import { logEvent } from '../db/syncLog.js';
import { parseJsonSafe } from '../utils/json.js';

export const shopifyWebhook = Router();

const TOPICS = new Set(['orders/create', 'orders/updated', 'orders/paid', 'orders/cancelled' , 'draft_orders/create', 'draft_orders/update',]);

function validSignature(rawBody, header) {
  if (!header) return false;
  const digest = crypto.createHmac('sha256', config.shopify.clientSecret).update(rawBody).digest();
  const given = Buffer.from(header, 'base64');
  return given.length === digest.length && crypto.timingSafeEqual(given, digest);
}

shopifyWebhook.post('/', express.raw({ type: '*/*', limit: '5mb' }), async (req, res) => {
  if (!validSignature(req.body, req.get('X-Shopify-Hmac-Sha256'))) return res.sendStatus(401);

  const topic = req.get('X-Shopify-Topic');
  const eventId = req.get('X-Shopify-Event-Id') || req.get('X-Shopify-Webhook-Id');
  const shop = req.get('X-Shopify-Shop-Domain');

  if (shop && config.shopify.store && shop !== `${config.shopify.store}.myshopify.com`) {
    logger.warn({ shop }, 'Shopify webhook from unexpected shop');
    return res.sendStatus(401);
  }
  if (!TOPICS.has(topic)) return res.sendStatus(200); // not interested (e.g. fulfillments/create echoes)
  if (!eventId) return res.sendStatus(400);

  let payload;
  try {
    payload = parseJsonSafe(req.body.toString('utf8'));
  } catch {
    return res.sendStatus(400);
  }

  try {
    await logEvent({ eventId, source: 'shopify', type: topic, payload });
    // ORDERS/PAID CARRIES THE SAME ORDER PAYLOAD; TREAT IT AS AN UPDATE
    const name = topic === 'draft_orders/paid' ? 'draft_orders/updated' : topic;
    await ordersQueue.add(
      name,
      { source: 'shopify', eventId, topic: name , payload },
      { jobId: `shopify-${eventId}` }
    );
    return res.sendStatus(200);
  } catch (err) {
    logger.error({ err: err.message }, 'failed to enqueue Shopify webhook');
    return res.sendStatus(500); // SHOPIFY WILL RETRY
  }
  
  
});

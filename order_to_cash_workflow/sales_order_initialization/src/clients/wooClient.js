import { config } from '../config.js';
import { httpJson } from '../utils/http.js';
import { HttpError } from '../utils/errors.js';
import crypto from 'crypto';
import OAuth from 'oauth-1.0a';
import { Agent } from 'undici';

// Routes 'localhost' TCP connections to 'host.docker.internal' while keeping Host: localhost:10016
// const dockerLocalDispatcher = new Agent({
//   connect: {
//     lookup: (hostname, options, callback) => {
//       const target = hostname === 'localhost' ? 'host.docker.internal' : hostname;
//       return dns.lookup(target, options, callback);
//     },
//   },
// });

// const isDockerLocal = () => config.woo.url.includes('host.docker.internal');

const base = () => `${config.woo.url}/wp-json/wc/v3`;

async function wc(path, { method = 'GET', body, query = {} } = {}) {

  const normalizedMethod = method.toUpperCase();
  
  // 1. BUILD THE COMPLETE REQUEST URL
  const url = new URL(`${base()}${path}`);
  
  // 2.INITIALIZE OAUTH 1.0A WITH HMAC-SHA256
  const oauth = OAuth({
    consumer: {
      key: config.woo.key,
      secret: config.woo.secret,
    },
    signature_method: 'HMAC-SHA256',
    hash_function(baseString, key) {
      return crypto
        .createHmac('sha256', key)
        .update(baseString)
        .digest('base64');
    },
  });

  // 3. APPEND QUERY PARAMETERS BEFORE SIGNING
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, String(value));
    }
  }

  // 4. PREPARE THE PAYLOAD FOR SENDING REQUEST
  
  const requestData = {
    url: url.toString(),
    method: normalizedMethod,
  };

  
  // const params = new URLSearchParams(query);
  const headers = { 'Content-Type': 'application/json' , Accept: 'application/json' };
  if (config.woo.url.startsWith('https://')) {
    
    const credentials = Buffer.from(
      `${config.woo.key}:${config.woo.secret}`
    ).toString('base64');
    headers.Authorization = `Basic  ${credentials}`;
  } else {
    // PLAIN HTTP (LOCAL DEVELOPMENT ONLY): WOOCOMMERCE ACCEPTS KEYS AS QUERY PARAMETERS
    // params.set('consumer_key', config.woo.key);
    // params.set('consumer_secret', config.woo.secret);
    // 5. GENERATE THE OAUTH AUTHORIZATION HEADER
    const authHeader = oauth.toHeader(oauth.authorize(requestData));
    headers.Authorization = authHeader.Authorization
  }
  // const qs = params.toString();
  // console.log("URL PARAMS: " , url.toString());
  // const { data } 
  
  // = await httpJson("http://host.docker.internal:10015/wp-json/wc/v3", { method, headers, body });
  const { data } = await httpJson(url.toString(), {  method, headers, body });
  return data;
}

export const ping = () => wc('/orders', { query: { per_page: 1 } });

// ---------- orders ----------
export const setStatus = (orderId, status) => wc(`/orders/${orderId}`, { method: 'PUT', body: { status } });

export const addNote = (orderId, note, customerNote = false) =>
  wc(`/orders/${orderId}/notes`, { method: 'POST', body: { note, customer_note: customerNote } });

/**
 * Adds tracking through the "WooCommerce Shipment Tracking" extension when available,
 * otherwise falls back to a customer-visible order note.
 */
export async function addTracking(orderId, { company, number }) {
  if (!number) return { skipped: true };
  try {
    await wc(`/orders/${orderId}/shipment-trackings`, {
      method: 'POST',
      body: {
        custom_tracking_provider: company || 'Carrier',
        tracking_number: number,
        date_shipped: new Date().toISOString().slice(0, 10),
      },
    });
    return { method: 'shipment-tracking' };
  } catch (err) {
    if (err instanceof HttpError && [404, 400].includes(err.status)) {
      await addNote(orderId, `Shipped${company ? ` via ${company}` : ''}. Tracking number: ${number}`, true);
      return { method: 'note' };
    }
    throw err;
  }
}

// ---------- inventory ----------
const productCache = new Map(); // sku -> { id, parentId }

async function findProduct(sku) {
  if (productCache.has(sku)) return productCache.get(sku);
  const rows = await wc('/products', { query: { sku, per_page: 1 } });
  const p = rows[0];
  const found = p ? { id: p.id, parentId: p.parent_id || 0 } : null;
  if (found) productCache.set(sku, found);
  return found;
}

/** items: [{ sku, qty }] -> sets stock_quantity (and turns on stock management). */
export async function setStock(items) {
  const result = { updated: 0, missing: [], errors: [] };
  for (const { sku, qty } of items) {
    try {
      const p = await findProduct(sku);
      if (!p) {
        result.missing.push(sku);
        continue;
      }
      const path = p.parentId ? `/products/${p.parentId}/variations/${p.id}` : `/products/${p.id}`;
      await wc(path, { method: 'PUT', body: { manage_stock: true, stock_quantity: Math.max(0, Math.floor(qty)) } });
      result.updated += 1;
    } catch (err) {
      result.errors.push(`${sku}: ${err.message}`);
    }
  }
  return result;
}

// ---------- webhooks (used by scripts/registerWebhooks.js) ----------
export const listWebhooks = () => wc('/webhooks', { query: { per_page: 100 } });
export const createWebhook = (name, topic, deliveryUrl) =>
  wc('/webhooks', {
    method: 'POST',
    body: { name, topic, delivery_url: deliveryUrl, secret: config.woo.webhookSecret, status: 'active' },
  });

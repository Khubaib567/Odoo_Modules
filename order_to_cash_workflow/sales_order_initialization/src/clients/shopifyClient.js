/**
 * Shopify Admin API client (Dev Dashboard app, client credentials grant).
 * Tokens expire after ~24h, so they are requested on demand and cached.
 */
import { config } from '../config.js';
import { httpJson, sleep } from '../utils/http.js';
import { HttpError } from '../utils/errors.js';
import crypto from 'node:crypto';


let tokenCache = { token: null, expiresAt: 0 };

export async function getToken(force = false) {
  const { store, clientId, clientSecret } = config.shopify;
  if (!force && tokenCache.token && Date.now() < tokenCache.expiresAt - 60_000) return tokenCache.token;
  const { data } = await httpJson(`https://${store}.myshopify.com/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }).toString(),
  });
  tokenCache = { token: data.access_token, expiresAt: Date.now() + (data.expires_in || 86399) * 1000 };
  return tokenCache.token;
}



export async function graphql(query, variables = {}) {
  const { store, apiVersion } = config.shopify;
  let refreshed = false;
  // console.log("API_KEY: " , await getToken())
  for (let attempt = 0; attempt < 4; attempt++) {
    let data;
    try {
      ({ data } = await httpJson(`https://${store}.myshopify.com/admin/api/${apiVersion}/graphql.json`, {
        method: 'POST',
        headers: {
          'X-Shopify-Access-Token': await getToken(),
          'Content-Type': 'application/json',
        },
        body: { query, variables },
      }));
    } catch (err) {
      if (err instanceof HttpError && err.status === 401 && !refreshed) {
        refreshed = true;
        await getToken(true);
        continue;
      }
      throw err;
    }
    if (data.errors?.some((e) => e.extensions?.code === 'THROTTLED')) {
      await sleep(1000 * (attempt + 1));
      continue;
    }
    if (data.errors?.length) throw new Error(`Shopify GraphQL error: ${JSON.stringify(data.errors)}`);
    return data.data;
  }
  throw new Error('Shopify GraphQL request throttled repeatedly');
}

const orderGid = (id) => `gid://shopify/Order/${id}`;
const userErrorText = (errs) => errs.map((e) => `${(e.field || []).join('.')}: ${e.message}`).join('; ');

// ---------- fulfillment ----------
const Q_FULFILLMENT_ORDERS = `
query($id: ID!) {
  order(id: $id) {
    fulfillmentOrders(first: 20) {
      nodes {
        id
        status
        lineItems(first: 100) { nodes { id sku remainingQuantity } }
      }
    }
  }
}`;

const M_FULFILLMENT_CREATE = `
mutation($fulfillment: FulfillmentInput!) {
  fulfillmentCreate(fulfillment: $fulfillment) {
    fulfillment { id status }
    userErrors { field message }
  }
}`;

/**
 * items: [{ sku, qty }] actually shipped. Supports partial fulfillment.
 * Returns { skipped, reason } or { fulfillmentId }.
 */
export async function createFulfillment({ orderId, items, tracking, notify = true }) {
  const data = await graphql(Q_FULFILLMENT_ORDERS, { id: orderGid(orderId) });
  const fos = (data.order?.fulfillmentOrders.nodes || []).filter((f) =>
    ['OPEN', 'IN_PROGRESS'].includes(f.status)
  );
  const remaining = new Map(items.map((i) => [i.sku, i.qty]));
  const byFulfillmentOrder = [];

  for (const fo of fos) {
    const lines = [];
    for (const li of fo.lineItems.nodes) {
      const want = remaining.get(li.sku) || 0;
      if (want <= 0 || li.remainingQuantity <= 0) continue;
      const q = Math.min(want, li.remainingQuantity);
      lines.push({ id: li.id, quantity: q });
      remaining.set(li.sku, want - q);
    }
    if (lines.length) byFulfillmentOrder.push({ fulfillmentOrderId: fo.id, fulfillmentOrderLineItems: lines });
  }

  if (!byFulfillmentOrder.length) {
    return { skipped: true, reason: 'No open fulfillment order lines match the shipped items (already fulfilled?)' };
  }

  const fulfillment = { notifyCustomer: notify, lineItemsByFulfillmentOrder: byFulfillmentOrder };
  if (tracking?.number) {
    fulfillment.trackingInfo = { number: tracking.number, ...(tracking.company ? { company: tracking.company } : {}) };
  }

  const res = await graphql(M_FULFILLMENT_CREATE, { fulfillment });
  const errs = res.fulfillmentCreate.userErrors;
  if (errs.length) throw new Error(`Shopify fulfillmentCreate: ${userErrorText(errs)}`);

  const unmatched = [...remaining].filter(([, q]) => q > 0).map(([s, q]) => `${s} x${q}`);
  return { fulfillmentId: res.fulfillmentCreate.fulfillment.id, unmatched };
}

// ---------- inventory ----------
let cachedLocationId = config.shopify.locationId || null;
const itemCache = new Map();

async function getLocationId() {
  if (cachedLocationId) return cachedLocationId;
  const data = await graphql(`{ locations(first: 10, query: "active:true") { nodes { id name } } }`);
  const loc = data.locations.nodes[0];
  if (!loc) throw new Error('No active Shopify location found');
  cachedLocationId = loc.id;
  return cachedLocationId;
}

async function inventoryItemIdBySku(sku) {
  if (itemCache.has(sku)) return itemCache.get(sku);
  const safe = sku.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const data = await graphql(
    `query($q: String!) { inventoryItems(first: 5, query: $q) { nodes { id sku } } }`,
    { q: `sku:'${safe}'` }
  );
  const hit = data.inventoryItems.nodes.find((n) => n.sku === sku);
  if (hit) itemCache.set(sku, hit.id);
  return hit?.id || null;
}

const M_SET_QTY = `
mutation($input: InventorySetQuantitiesInput! , $idempotencyKey: String!) {
  inventorySetQuantities(input: $input) @idempotent(key: $idempotencyKey){
    userErrors { field message code }
  }
}`;

/** items: [{ sku, qty }] -> sets "available" quantity at the configured location. */
export async function setAvailable(items) {
  const locationId = await getLocationId();
  const result = { updated: 0, missing: [], errors: [] };
  const quantities = [];
  for (const { sku, qty } of items) {
    const inventoryItemId = await inventoryItemIdBySku(sku);
    if (!inventoryItemId) {
      result.missing.push(sku);
      continue;
    }
    quantities.push({ inventoryItemId, locationId, quantity: Math.max(0, Math.floor(qty)) , changeFromQuantity: null });
  }
  for (let i = 0; i < quantities.length; i += 100) {
    const chunk = quantities.slice(i, i + 100);
    const res = await graphql(M_SET_QTY, {
      idempotencyKey: crypto.randomUUID(),
      input: { name: 'available', reason: 'correction', quantities: chunk },
    });
    const errs = res.inventorySetQuantities.userErrors;
    if (errs.length) result.errors.push(userErrorText(errs));
    else result.updated += chunk.length;
  }
  return result;
}

// ---------- webhooks (used by scripts/registerWebhooks.js) ----------
export async function listWebhooks() {
  const data = await graphql(`{ webhookSubscriptions(first: 100) { nodes { id topic endpoint { __typename ... on WebhookHttpEndpoint { callbackUrl } } } } }`);
  return data.webhookSubscriptions.nodes;
}

export async function createWebhook(topic, callbackUrl) {
  const data = await graphql(
    `mutation($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
       webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) {
         webhookSubscription { id topic }
         userErrors { field message }
       }
     }`,
    { topic, sub: { callbackUrl, format: 'JSON' } }
  );
  const errs = data.webhookSubscriptionCreate.userErrors;
  if (errs.length) throw new Error(userErrorText(errs));
  return data.webhookSubscriptionCreate.webhookSubscription;
}

export const shop = () => graphql(`{ shop { name myshopifyDomain } }`);

/**
 * Odoo client using the JSON-2 API (Odoo 19+):
 *   POST {ODOO_URL}/json/2/<model>/<method>
 *   Authorization: bearer <API key>, X-Odoo-Database: <db>
 * Record methods take "ids" in the body, other params are named arguments.
 * Private methods (starting with "_") cannot be called, so invoicing and payments use the
 * standard wizards (sale.advance.payment.inv, account.payment.register).
 */
import { config } from '../config.js';
import { httpJson } from '../utils/http.js';
import { HttpError, OdooError, SkuNotFoundError } from '../utils/errors.js';

async function rpc(model, method, body = {}) {
  try {
    const { data } = await httpJson(`${config.odoo.url}/json/2/${model}/${method}`, {
      method: 'POST',
      headers: {
        Authorization: `bearer ${config.odoo.apiKey}`,
        'X-Odoo-Database': config.odoo.db,
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': 'odoo-order-sync/1.0',
      },
      body,
      retries: 1,
    });
    return data;
  } catch (err) {
    if (err instanceof HttpError) {
      const msg = err.body?.message || err.message;
      throw new OdooError(`Odoo ${model}.${method}: ${msg}`, { status: err.status, body: err.body });
    }
    throw err;
  }
}

const withCtx = (body, context) => (context ? { ...body, context } : body);
const clean = (o) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ''));
export const toOdooDatetime = (d) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
const escapeLike = (s) => s.replace(/[\\%_]/g, '\\$&');

// ---------- generic helpers ----------
export const searchRead = (model, domain, fields, opts = {}) =>
  rpc(model, 'search_read', { domain, fields, ...opts });

export const read = (model, ids, fields) => rpc(model, 'read', { ids, fields });

export async function create(model, vals, context) {
  const ids = await rpc(model, 'create', withCtx({ vals_list: [vals] }, context));
  return Array.isArray(ids) ? ids[0] : ids;
}

export const write = (model, ids, vals, context) => rpc(model, 'write', withCtx({ ids, vals }, context));

export const call = (model, method, ids, params = {}, context) =>
  rpc(model, method, withCtx({ ids, ...params }, context));

const fieldCache = new Map();
export async function hasField(model, field) {
  const key = `${model}.${field}`;
  if (!fieldCache.has(key)) {
    const res = await rpc(model, 'fields_get', { allfields: [field], attributes: ['type'] });
    fieldCache.set(key, Boolean(res && res[field]));
  }
  return fieldCache.get(key);
}

export const ping = () => searchRead('res.partner', [], ['id'], { limit: 1 });

// ---------- partners ----------
const countryCache = new Map();
const stateCache = new Map();

async function countryId(code) {
  if (!code) return null;
  const key = code.toUpperCase();
  if (!countryCache.has(key)) {
    const r = await searchRead('res.country', [['code', '=', key]], ['id'], { limit: 1 });
    countryCache.set(key, r[0]?.id ?? null);
  }
  return countryCache.get(key);
}

async function stateId(cId, code) {
  if (!cId || !code) return null;
  const key = `${cId}:${code.toUpperCase()}`;
  if (!stateCache.has(key)) {
    const r = await searchRead(
      'res.country.state',
      [['country_id', '=', cId], ['code', '=', code.toUpperCase()]],
      ['id'],
      { limit: 1 }
    );
    stateCache.set(key, r[0]?.id ?? null);
  }
  return stateCache.get(key);
}

async function addressVals(a) {
  if (!a) return {};
  const cId = await countryId(a.country);
  const sId = await stateId(cId, a.state);
  return clean({
    street: a.street,
    street2: a.street2,
    city: a.city,
    zip: a.zip,
    country_id: cId,
    state_id: sId,
    phone: a.phone,
  });
}

export async function findOrCreatePartner(order) {
  const { email, name, phone } = order.customer;
  if (email) {
    const found = await searchRead(
      'res.partner',
      [['email', '=ilike', escapeLike(email)], ['parent_id', '=', false]],
      ['id'],
      { limit: 1 }
    );
    if (found[0]) return found[0].id;
  }
  return create(
    'res.partner',
    clean({
      name: name || email || `${order.source} customer`,
      email,
      phone,
      // company_type: 'person',
      // With Odoo's core boolean field:
      is_company: false,
      ...(await addressVals(order.billing)),
    })
  );
}

/** Returns the partner to ship to: the main partner when addresses match, else a child contact. */
export async function ensureDeliveryPartner(partnerId, order) {
  const s = order.shipping;
  if (!s || order.shippingHash === order.billingHash) return partnerId;
  const found = await searchRead(
    'res.partner',
    [
      ['parent_id', '=', partnerId],
      ['type', '=', 'delivery'],
      ['street', '=', s.street || false],
      ['zip', '=', s.zip || false],
      ['city', '=', s.city || false],
    ],
    ['id'],
    { limit: 1 }
  );
  if (found[0]) return found[0].id;
  return create(
    'res.partner',
    clean({
      parent_id: partnerId,
      type: 'delivery',
      name: s.name || order.customer.name,
      ...(await addressVals(s)),
    })
  );
}

// ---------- products ----------
export async function resolveProducts(skus) {
  const unique = [...new Set(skus.filter(Boolean))];
  const rows = unique.length
    ? await searchRead('product.product', [['default_code', 'in', unique]], ['id', 'default_code'])
    : [];
  const bySku = new Map(rows.map((r) => [r.default_code, r.id]));
  const missing = unique.filter((s) => !bySku.has(s));
  if (missing.length) throw new SkuNotFoundError(missing);
  return bySku;
}

// ---------- sales orders ----------
export async function findOrderByExternal(source, externalId) {
  const r = await searchRead(
    'sale.order',
    [['x_source', '=', source], ['x_external_id', '=', String(externalId)]],
    ['id', 'name', 'state'],
    { limit: 1 }
  );
  return r[0] || null;
}

export async function getOrderInfo(orderId) {
  const fields = ['id', 'name', 'state', 'amount_total', 'invoice_ids'];
  if (await hasField('sale.order', 'delivery_status')) fields.push('delivery_status');
  const r = await read('sale.order', [orderId], fields);
  return r[0];
}

export async function createSaleOrder(order, partnerId, shippingPartnerId) {
  const skus = order.lines.map((l) => l.sku);
  if (order.lines.some((l) => !l.sku)) {
    throw new SkuNotFoundError(order.lines.filter((l) => !l.sku).map((l) => `(no SKU) ${l.name}`));
  }
  const wantShipping = order.shippingCost > 0 && config.odoo.shippingSku;
  const products = await resolveProducts(wantShipping ? [...skus, config.odoo.shippingSku] : skus);

  const lines = order.lines.map((l) => {
    const gross = l.unitPrice * l.qty;
    const discount = gross > 0 ? Math.min(100, (l.discountAmount / gross) * 100) : 0;
    return [
      0,
      0,
      {
        product_id: products.get(l.sku),
        name: l.name || l.sku,
        product_uom_qty: l.qty,
        price_unit: l.unitPrice,
        discount: Number(discount.toFixed(4)),
      },
    ];
  });
  if (wantShipping) {
    lines.push([
      0,
      0,
      {
        product_id: products.get(config.odoo.shippingSku),
        name: 'Shipping',
        product_uom_qty: 1,
        price_unit: order.shippingCost,
      },
    ]);
  }

  return create(
    'sale.order',
    clean({
      partner_id: partnerId,
      partner_invoice_id: partnerId,
      partner_shipping_id: shippingPartnerId,
      client_order_ref: order.externalNumber,
      origin: `${order.source}:${order.externalNumber}`,
      date_order: order.createdAt ? toOdooDatetime(order.createdAt) : undefined,
      x_source: order.source,
      x_external_id: String(order.externalId),
      x_external_number: order.externalNumber,
      order_line: lines,
    })
  );
}

export const confirmOrder = (orderId) => call('sale.order', 'action_confirm', [orderId]);
export const updateOrder = (orderId, vals) => write('sale.order', [orderId], vals);

/** Cancel an order if nothing has shipped or been invoiced. Returns 'cancelled' | 'already' | 'manual'. */
export async function cancelOrder(orderId) {
  const info = await getOrderInfo(orderId);
  if (info.state === 'cancel') return 'already';

  const done = await searchRead(
    'stock.picking',
    [['sale_id', '=', orderId], ['state', '=', 'done'], ['picking_type_code', '=', 'outgoing']],
    ['id'],
    { limit: 1 }
  );
  if (done.length) return 'manual';

  const invoices = info.invoice_ids?.length
    ? await read('account.move', info.invoice_ids, ['state', 'move_type'])
    : [];
  if (invoices.some((i) => i.move_type === 'out_invoice' && i.state === 'posted')) return 'manual';

  const res = await call('sale.order', 'action_cancel', [orderId]);
  if (res && typeof res === 'object' && res.res_model === 'sale.order.cancel') {
    const wizId = await create('sale.order.cancel', { order_id: orderId });
    await call('sale.order.cancel', 'action_cancel', [wizId]);
  }
  return 'cancelled';
}

// ---------- invoicing & payments ----------
async function findInvoice(orderId) {
  const info = await getOrderInfo(orderId);
  if (!info.invoice_ids?.length) return null;
  const rows = await read('account.move', info.invoice_ids, [
    'id',
    'name',
    'state',
    'move_type',
    'payment_state',
    'amount_total',
    'amount_residual',
  ]);
  return rows.filter((r) => r.move_type === 'out_invoice' && r.state !== 'cancel').pop() || null;
}

/** Create + post the invoice for an order (idempotent). Returns null if there is nothing to invoice yet. */
export async function ensureInvoice(orderId) {
  let invoice = await findInvoice(orderId);
  if (!invoice) {
    const ctx = { active_model: 'sale.order', active_ids: [orderId], active_id: orderId };
    const wizId = await create('sale.advance.payment.inv', { advance_payment_method: 'delivered' }, ctx);
    try {
      await call('sale.advance.payment.inv', 'create_invoices', [wizId], {}, ctx);
    } catch (err) {
      if (/nothing to invoice/i.test(err.message + JSON.stringify(err.body || ''))) return null;
      throw err;
    }
    invoice = await findInvoice(orderId);
    if (!invoice) return null;
  }
  if (invoice.state === 'draft') {
    await call('account.move', 'action_post', [invoice.id]);
    invoice = await findInvoice(orderId);
  }
  return invoice;
}

export async function registerPayment(invoice, { journalId, ref }) {
  const ctx = { active_model: 'account.move', active_ids: [invoice.id] };
  const wizId = await create(
    'account.payment.register',
    clean({
      journal_id: journalId,
      amount: invoice.amount_residual,
      payment_date: new Date().toISOString().slice(0, 10),
      communication: ref,
    }),
    ctx
  );
  await call('account.payment.register', 'action_create_payments', [wizId], {}, ctx);
}

// ---------- deliveries ----------
export async function findDonePickings(sinceDatetime) {
  const fields = ['id', 'name', 'sale_id', 'write_date', 'date_done'];
  if (await hasField('stock.picking', 'carrier_tracking_ref')) fields.push('carrier_tracking_ref');
  if (await hasField('stock.picking', 'carrier_id')) fields.push('carrier_id');
  return searchRead(
    'stock.picking',
    [
      ['state', '=', 'done'],
      ['picking_type_code', '=', 'outgoing'],
      ['sale_id', '!=', false],
      ['sale_id.x_source', '!=', false],
      ['write_date', '>', sinceDatetime],
    ],
    fields,
    { order: 'write_date asc', limit: 200 }
  );
}

/** Items shipped in a delivery: [{ sku, qty }] */
export async function getPickingItems(pickingId) {
  const moves = await searchRead(
    'stock.move',
    [['picking_id', '=', pickingId], ['state', '=', 'done']],
    ['product_id', 'quantity']
  );
  const ids = [...new Set(moves.map((m) => m.product_id[0]))];
  const products = ids.length ? await read('product.product', ids, ['default_code']) : [];
  const sku = new Map(products.map((p) => [p.id, p.default_code]));
  const totals = new Map();
  for (const m of moves) {
    const s = sku.get(m.product_id[0]);
    if (!s || !m.quantity) continue;
    totals.set(s, (totals.get(s) || 0) + m.quantity);
  }
  return [...totals].map(([s, qty]) => ({ sku: s, qty }));
}

// ---------- inventory ----------
export const movesChangedSince = (cursor) =>
  searchRead('stock.move', [['write_date', '>', cursor]], ['product_id', 'write_date'], {
    order: 'write_date asc',
    limit: 500,
  });

export async function freeQtyByProductIds(productIds) {
  if (!productIds.length) return [];
  const rows = await read('product.product', productIds, ['default_code', 'free_qty']);
  return rows.filter((r) => r.default_code).map((r) => ({ sku: r.default_code, qty: r.free_qty }));
}

export async function allFreeQty() {
  const domain = [['default_code', '!=', false]];
  if (await hasField('product.product', 'is_storable')) domain.push(['is_storable', '=', true]);
  const out = [];
  for (let offset = 0; ; offset += 500) {
    const rows = await searchRead('product.product', domain, ['default_code', 'free_qty'], {
      limit: 500,
      offset,
      order: 'id asc',
    });
    out.push(...rows.map((r) => ({ sku: r.default_code, qty: r.free_qty })));
    if (rows.length < 500) break;
  }
  return out;
}

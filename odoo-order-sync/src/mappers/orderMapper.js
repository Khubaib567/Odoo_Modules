import crypto from 'node:crypto';
import { shopifyStatus, wooStatus } from './statusMapper.js';

const num = (v) => (v === null || v === undefined || v === '' ? 0 : Number(v));
const str = (v) => (v === null || v === undefined ? '' : String(v).trim());

/** Map store gateway names to the keys used in ODOO_JOURNALS. Returns null if unknown. */
export function normalizeGateway(raw) {
  const g = str(raw).toLowerCase();
  if (!g) return null;
  // REGISTERD PAID ORDERS ON ODOO COD JOURNAL
  if (/^bogus/.test(g)) return 'cod'; // TEST ONLY
  if (/stripe|shopify_payments|shopify payments|woocommerce_payments|woocommerce-payments/.test(g)) return 'stripe';
  if (/paypal|ppcp|ppec/.test(g)) return 'paypal';
  if (/(^|[^a-z])cod([^a-z]|$)|cash.?on.?delivery/.test(g)) return 'cod';
  return null;
}

export function addressHash(a) {
  if (!a) return '';
  const parts = [a.name, a.street, a.street2, a.city, a.zip, a.state, a.country, a.phone];
  return crypto.createHash('sha1').update(parts.map(str).join('|').toLowerCase()).digest('hex');
}

function shopifyAddress(a) {
  if (!a) return null;
  return {
    name: str(a.name) || `${str(a.first_name)} ${str(a.last_name)}`.trim(),
    company: str(a.company),
    street: str(a.address1),
    street2: str(a.address2),
    city: str(a.city),
    zip: str(a.zip),
    state: str(a.province_code),
    country: str(a.country_code),
    phone: str(a.phone),
  };
}

function wooAddress(a) {
  if (!a) return null;
  return {
    name: `${str(a.first_name)} ${str(a.last_name)}`.trim(),
    company: str(a.company),
    street: str(a.address_1),
    street2: str(a.address_2),
    city: str(a.city),
    zip: str(a.postcode),
    state: str(a.state),
    country: str(a.country),
    phone: str(a.phone),
    email: str(a.email),
  };
}

function normalizeShopify(p) {
  const st = shopifyStatus(p);
  const billing = shopifyAddress(p.billing_address) || shopifyAddress(p.shipping_address);
  const shipping = shopifyAddress(p.shipping_address) || billing;
  const customerName =
    billing?.name ||
    `${str(p.customer?.first_name)} ${str(p.customer?.last_name)}`.trim() ||
    str(p.email);

  return {
    source: 'shopify',
    externalId: String(p.id),
    externalNumber: str(p.name) || String(p.order_number || p.id),
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    currency: p.currency,
    test: Boolean(p.test),
    customer: {
      name: customerName,
      email: str(p.email || p.customer?.email).toLowerCase(),
      phone: str(p.phone || p.customer?.phone || billing?.phone),
    },
    billing,
    shipping,
    billingHash: addressHash(billing),
    shippingHash: addressHash(shipping),
    lines: (p.line_items || []).map((l) => ({
      sku: str(l.sku),
      name: str(l.name || l.title),
      qty: num(l.quantity),
      unitPrice: num(l.price),
      discountAmount: num(l.total_discount),
    })),
    shippingCost: (p.shipping_lines || []).reduce((s, l) => s + num(l.price), 0),
    total: num(p.total_price),
    gateway: normalizeGateway((p.payment_gateway_names || [])[0]),
    gatewayRaw: str((p.payment_gateway_names || [])[0]),
    ...st,
  };
}

function normalizeWoo(p) {
  const st = wooStatus(p);
  const billing = wooAddress(p.billing);
  const shipping = wooAddress(p.shipping);
  // Woo often leaves "shipping" empty for virtual/pick-up orders
  const ship = shipping && (shipping.street || shipping.city) ? shipping : billing;
  const modified = p.date_modified_gmt ? `${p.date_modified_gmt}Z` : p.date_modified;
  const created = p.date_created_gmt ? `${p.date_created_gmt}Z` : p.date_created;

  return {
    source: 'woocommerce',
    externalId: String(p.id),
    externalNumber: str(p.number) || String(p.id),
    createdAt: created,
    updatedAt: modified,
    currency: p.currency,
    test: false,
    customer: {
      name: billing?.name || str(billing?.email),
      email: str(billing?.email).toLowerCase(),
      phone: str(billing?.phone),
    },
    billing,
    shipping: ship,
    billingHash: addressHash(billing),
    shippingHash: addressHash(ship),
    lines: (p.line_items || []).map((l) => {
      const qty = num(l.quantity) || 1;
      const subtotal = num(l.subtotal);
      const total = num(l.total);
      return {
        sku: str(l.sku),
        name: str(l.name),
        qty,
        unitPrice: subtotal / qty,
        discountAmount: Math.max(0, subtotal - total),
      };
    }),
    shippingCost: num(p.shipping_total),
    total: num(p.total),
    gateway: normalizeGateway(p.payment_method),
    gatewayRaw: str(p.payment_method),
    ...st,
  };
}

export function normalizeOrder(source, payload) {
  if (source === 'shopify') return normalizeShopify(payload);
  if (source === 'woocommerce') return normalizeWoo(payload);
  throw new Error(`Unknown order source: ${source}`);
}

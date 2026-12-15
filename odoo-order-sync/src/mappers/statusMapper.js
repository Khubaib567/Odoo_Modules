/**
 * Canonical statuses used by the middleware:
 *   received | confirmed | partially_shipped | shipped | cancelled | refunded
 *
 * "eligible" = the order should exist in Odoo. Unpaid checkouts / failed payments are skipped
 * until the store moves them to a real order state.
 */

export const STATUS_RANK = { received: 0, confirmed: 1, partially_shipped: 2, shipped: 3 };

export function shopifyStatus(p) {
  const fin = p.financial_status;
  let status = 'received';
  if (p.cancelled_at) status = 'cancelled';
  else if (fin === 'refunded') status = 'refunded';
  else if (p.fulfillment_status === 'fulfilled') status = 'shipped';
  else if (p.fulfillment_status === 'partial') status = 'partially_shipped';
  else if (['paid', 'partially_refunded', 'authorized'].includes(fin)) status = 'confirmed';
  const paid = ['paid', 'partially_refunded'].includes(fin);
  return { status, paid, eligible: true, rawStatus: `${fin || '-'} / ${p.fulfillment_status || 'unfulfilled'}` };
}

export function wooStatus(p) {
  const s = p.status;
  const map = {
    pending: 'received',
    'on-hold': 'received',
    processing: 'confirmed',
    completed: 'shipped',
    cancelled: 'cancelled',
    refunded: 'refunded',
    failed: 'cancelled',
  };
  const status = map[s] || 'received';
  // Create Odoo orders only for processing / on-hold / completed (pending = unpaid checkout)
  const eligible = ['processing', 'on-hold', 'completed'].includes(s);
  const paid = Boolean(p.date_paid) || s === 'completed';
  return { status, paid, eligible, rawStatus: s };
}

/** Never move backwards along the shipping progression (e.g. shipped -> confirmed). */
export function mergeStatus(current, incoming) {
  if (incoming === 'cancelled' || incoming === 'refunded') return incoming;
  if (current in STATUS_RANK && incoming in STATUS_RANK) {
    return STATUS_RANK[incoming] >= STATUS_RANK[current] ? incoming : current;
  }
  return incoming;
}

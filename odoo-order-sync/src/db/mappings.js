import { query } from './index.js';

const UPDATABLE = new Set([
  'external_number',
  'odoo_order_id',
  'status',
  'paid',
  'settled',
  'gateway',
  'total',
  'currency',
  'shipping_hash',
  'invoice_id',
  'last_event_at',
]);

export async function findMap(source, externalId) {
  const { rows } = await query(
    'SELECT * FROM order_map WHERE source = $1 AND external_id = $2',
    [source, String(externalId)]
  );
  return rows[0] || null;
}

export async function findMapByOdooOrder(odooOrderId) {
  const { rows } = await query('SELECT * FROM order_map WHERE odoo_order_id = $1 LIMIT 1', [
    odooOrderId,
  ]);
  return rows[0] || null;
}

export async function saveMap(m) {
  const { rows } = await query(
    `INSERT INTO order_map
       (source, external_id, external_number, odoo_order_id, status, paid, gateway,
        total, currency, shipping_hash, last_event_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (source, external_id) DO UPDATE SET
       odoo_order_id = EXCLUDED.odoo_order_id,
       status = EXCLUDED.status,
       paid = EXCLUDED.paid,
       last_event_at = EXCLUDED.last_event_at
     RETURNING *`,
    [
      m.source,
      String(m.externalId),
      m.externalNumber ?? null,
      m.odooOrderId,
      m.status ?? 'received',
      Boolean(m.paid),
      m.gateway ?? null,
      m.total ?? null,
      m.currency ?? null,
      m.shippingHash ?? null,
      m.lastEventAt ?? null,
    ]
  );
  return rows[0];
}

export async function updateMap(source, externalId, patch) {
  const keys = Object.keys(patch).filter((k) => UPDATABLE.has(k));
  if (!keys.length) return findMap(source, externalId);
  const sets = keys.map((k, i) => `${k} = $${i + 3}`).join(', ');
  const { rows } = await query(
    `UPDATE order_map SET ${sets} WHERE source = $1 AND external_id = $2 RETURNING *`,
    [source, String(externalId), ...keys.map((k) => patch[k])]
  );
  return rows[0] || null;
}

export async function isPickingPushed(pickingId) {
  const { rows } = await query('SELECT 1 FROM picking_sync WHERE picking_id = $1', [pickingId]);
  return rows.length > 0;
}

export async function markPickingPushed({ pickingId, odooOrderId, source, externalId, result }) {
  await query(
    `INSERT INTO picking_sync (picking_id, odoo_order_id, source, external_id, result)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (picking_id) DO UPDATE SET result = EXCLUDED.result, pushed_at = now()`,
    [pickingId, odooOrderId ?? null, source ?? null, externalId ?? null, result]
  );
}

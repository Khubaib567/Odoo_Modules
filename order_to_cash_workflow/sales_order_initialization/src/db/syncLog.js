import { query } from './index.js';

export async function logEvent({ eventId, source, type, payload }) {
  await query(
    `INSERT INTO sync_log (event_id, source, type, payload)
     VALUES ($1,$2,$3,$4::jsonb)
     ON CONFLICT (source, event_id) DO NOTHING`,
    [String(eventId), source, type, JSON.stringify(payload ?? null)]
  );
}

export async function updateEvent(source, eventId, { result, error, attempts }) {
  await query(
    `UPDATE sync_log
        SET result   = COALESCE($3, result),
            error    = $4,
            attempts = COALESCE($5, attempts)
      WHERE source = $1 AND event_id = $2`,
    [source, String(eventId), result ?? null, error ?? null, attempts ?? null]
  );
}

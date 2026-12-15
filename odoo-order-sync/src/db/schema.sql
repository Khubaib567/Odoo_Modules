-- Middleware database (separate from Odoo's database)

CREATE TABLE IF NOT EXISTS order_map (
    id               BIGSERIAL PRIMARY KEY,
    source           TEXT        NOT NULL CHECK (source IN ('shopify', 'woocommerce')),
    external_id      TEXT        NOT NULL,
    external_number  TEXT,
    odoo_order_id    INTEGER     NOT NULL,
    status           TEXT        NOT NULL DEFAULT 'received',
    paid             BOOLEAN     NOT NULL DEFAULT false,
    settled          BOOLEAN     NOT NULL DEFAULT false,
    gateway          TEXT,
    total            NUMERIC(14,2),
    currency         TEXT,
    shipping_hash    TEXT,
    invoice_id       INTEGER,
    last_event_at    TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT order_map_source_external_uniq UNIQUE (source, external_id)
);
CREATE INDEX IF NOT EXISTS idx_order_map_odoo_order ON order_map (odoo_order_id);

CREATE TABLE IF NOT EXISTS sync_log (
    id          BIGSERIAL PRIMARY KEY,
    event_id    TEXT        NOT NULL,
    source      TEXT        NOT NULL,
    type        TEXT        NOT NULL,
    payload     JSONB,
    result      TEXT        NOT NULL DEFAULT 'pending',
    attempts    INTEGER     NOT NULL DEFAULT 0,
    error       TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT sync_log_event_uniq UNIQUE (source, event_id)
);
CREATE INDEX IF NOT EXISTS idx_sync_log_result_created ON sync_log (result, created_at);

-- Odoo deliveries already pushed back to a store
CREATE TABLE IF NOT EXISTS picking_sync (
    picking_id     BIGINT PRIMARY KEY,
    odoo_order_id  INTEGER,
    source         TEXT,
    external_id    TEXT,
    result         TEXT,
    pushed_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Small key/value store (cursors, etc.)
CREATE TABLE IF NOT EXISTS kv (
    key         TEXT PRIMARY KEY,
    value       JSONB,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS order_map_updated_at ON order_map;
CREATE TRIGGER order_map_updated_at BEFORE UPDATE ON order_map
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS sync_log_updated_at ON sync_log;
CREATE TRIGGER sync_log_updated_at BEFORE UPDATE ON sync_log
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

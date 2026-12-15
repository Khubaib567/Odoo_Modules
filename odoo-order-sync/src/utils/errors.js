import { UnrecoverableError } from 'bullmq';

export class HttpError extends Error {
  constructor(message, { status, body } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

export class OdooError extends HttpError {
  constructor(message, opts) {
    super(message, opts);
    this.name = 'OdooError';
  }
}

/** Unique-constraint violation on (x_source, x_external_id) = order already synced. */
export function isDuplicateError(err) {
  const text = `${err?.message || ''} ${JSON.stringify(err?.body || '')}`.toLowerCase();
  return (
    text.includes('already exists in odoo') ||
    text.includes('unique_source_external_id') ||
    text.includes('duplicate key value')
  );
}

export class SkuNotFoundError extends Error {
  constructor(skus) {
    super(`SKU not found in Odoo (Internal Reference): ${skus.join(', ')}`);
    this.name = 'SkuNotFoundError';
    this.skus = skus;
  }
}

export class UnknownGatewayError extends Error {
  constructor(gateway) {
    super(`No Odoo journal configured for payment gateway "${gateway}". Check ODOO_JOURNALS.`);
    this.name = 'UnknownGatewayError';
  }
}

/** Throw to fail a job immediately without retries. */
export class PermanentError extends UnrecoverableError {}

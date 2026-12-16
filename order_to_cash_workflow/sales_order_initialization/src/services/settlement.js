import { config } from '../config.js';
import * as odoo from '../clients/odooClient.js';
import { updateMap } from '../db/mappings.js';
import { UnknownGatewayError } from '../utils/errors.js';

export function journalFor(gateway) {
  const id = gateway ? config.odoo.journals[gateway] : null;
  if (!id) throw new UnknownGatewayError(gateway || 'unknown');
  return id;
}

/**
 * Create + post the invoice for an order and, if the store says it is paid,
 * register the payment on the gateway's journal. Safe to call repeatedly.
 * Returns 'skipped' | 'no-invoice' | 'invoiced' | 'paid'.
 */
export async function settle(map) {
  if (!config.odoo.autoInvoice) return 'skipped';

  const invoice = await odoo.ensureInvoice(map.odoo_order_id);
  if (!invoice) return 'no-invoice';
  if (invoice.id !== map.invoice_id) {
    await updateMap(map.source, map.external_id, { invoice_id: invoice.id });
  }
  if (!map.paid) return 'invoiced';

  if (!['paid', 'in_payment'].includes(invoice.payment_state) && invoice.amount_residual > 0) {
    await odoo.registerPayment(invoice, {
      journalId: journalFor(map.gateway),
      ref: `${map.source} ${map.external_number || map.external_id}`,
    });
  }
  await updateMap(map.source, map.external_id, { settled: true });
  return 'paid';
}

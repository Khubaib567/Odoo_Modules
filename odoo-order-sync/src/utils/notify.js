import { config } from '../config.js';
import { logger } from '../logger.js';

/** Log an alert and (optionally) post it to Slack. Never throws. */
export async function notify(title, details = '') {
  logger.error({ title, details }, 'ALERT');
  if (!config.slackWebhookUrl) return;
  try {
    await fetch(config.slackWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: `:warning: *${title}*\n${String(details).slice(0, 2500)}` }),
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    logger.warn({ err: err.message }, 'Slack notification failed');
  }
}

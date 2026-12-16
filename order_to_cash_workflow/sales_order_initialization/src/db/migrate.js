import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './index.js';
import { assertEnv } from '../config.js';
import { logger } from '../logger.js';

const dir = path.dirname(fileURLToPath(import.meta.url));

export async function migrate() {
  assertEnv('databaseUrl');
  const client = await pool.connect();
  const sql = fs.readFileSync(path.join(dir, 'schema.sql'), 'utf8');
  try {
    await pool.query(sql);
    logger.info('Database schema is up to date')
  } finally {
    await pool.query(sql);
    logger.info('Database schema is up to date')
    client.release();
  }
}

// Allow `npm run migrate`
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate()
    .then(() => pool.end())
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

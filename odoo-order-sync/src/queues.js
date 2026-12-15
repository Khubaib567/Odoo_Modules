import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { config } from './config.js';

export const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });

export const defaultJobOptions = {
  attempts: 6,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 7 * 24 * 3600, count: 5000 },
  removeOnFail: { age: 30 * 24 * 3600 },
};

export const ordersQueue = new Queue('orders', { connection, defaultJobOptions });
export const fulfillmentQueue = new Queue('fulfillment', { connection, defaultJobOptions });
export const inventoryQueue = new Queue('inventory', { connection, defaultJobOptions });

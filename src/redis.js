import Redis from 'ioredis';
import { config } from './config.js';

const redis = new Redis({
  host: config.redisHost,
  port: config.redisPort,
  lazyConnect: true,
  retryStrategy: (times) => {
    // After 3 attempts, stop retrying — app falls back to in-memory
    if (times >= 3) return null;
    return Math.min(times * 500, 2000);
  },
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
});

let _connected = false;
let _failed    = false;

redis.on('connect', () => {
  _connected = true;
  _failed    = false;
  console.log(JSON.stringify({ ts: new Date().toISOString(), level: 'info', message: 'Redis connected', host: config.redisHost, port: config.redisPort }));
});

redis.on('error', () => {
  // Only log once to avoid spam
  if (!_failed) {
    _failed = true;
    console.warn(JSON.stringify({ ts: new Date().toISOString(), level: 'warn', message: 'Redis unavailable — falling back to in-memory store', host: config.redisHost }));
  }
});

redis.on('close', () => { _connected = false; });

/** True when Redis is reachable and commands will succeed. */
export function isRedisAvailable() {
  return _connected && !_failed;
}

export default redis;

/**
 * 滑动窗口限流（进程内）。真实部署应换成 Redis 等共享存储，
 * 但接口与语义保持一致的：超限返回 429 且带 Retry-After。
 */
import { config } from '../config.js';

const buckets = new Map();

export function hit(key, now = Date.now()) {
  const { windowMs, max } = config.rateLimit;
  let b = buckets.get(key);
  if (!b || now - b.start >= windowMs) {
    b = { start: now, count: 0 };
    buckets.set(key, b);
  }
  b.count++;
  const resetMs = b.start + windowMs - now;
  return { allowed: b.count <= max, count: b.count, limit: max, remaining: Math.max(0, max - b.count), resetMs };
}

/** 定期清理过期桶，避免内存随来源数无限增长 */
let sweeper = null;
export function startSweeper(intervalMs = 60000) {
  if (sweeper) return;
  sweeper = setInterval(() => {
    const now = Date.now();
    for (const [k, b] of buckets) if (now - b.start > config.rateLimit.windowMs) buckets.delete(k);
  }, intervalMs);
  sweeper.unref?.();
}
export function stopSweeper() { if (sweeper) { clearInterval(sweeper); sweeper = null; } }
export function reset() { buckets.clear(); }
export function size() { return buckets.size; }

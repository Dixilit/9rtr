/** Rate limiter fixed-window in-memory, aman untuk single-process VPS kecil. */
export function createLimiter({ max = 60, windowMs = 60_000 } = {}) {
  const buckets = new Map();
  let ops = 0;

  function sweep() {
    const t = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= t) buckets.delete(key);
    }
  }

  return {
    hit(key) {
      const t = Date.now();
      ops += 1;
      if (ops % 256 === 0 || buckets.size > 5000) sweep();

      let bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= t) {
        bucket = { count: 0, resetAt: t + windowMs };
        buckets.set(key, bucket);
      }
      bucket.count += 1;

      const allowed = bucket.count <= max;
      return {
        allowed,
        limit: max,
        remaining: Math.max(0, max - bucket.count),
        resetAt: bucket.resetAt,
        retryAfter: Math.max(1, Math.ceil((bucket.resetAt - t) / 1000)),
      };
    },
    reset(key) {
      buckets.delete(key);
    },
  };
}

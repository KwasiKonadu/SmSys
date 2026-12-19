/**
 * Counts per key in a fixed one-minute window. In memory, so per API process: with several instances the
 * effective limit is multiplied, and the proxy in front is where a shared limit belongs.
 */
export class RateWindow {
  private readonly entries = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly windowMs = 60_000,
    private readonly maxKeys = 10_000,
  ) {}

  count(key: string, now = Date.now()) {
    const entry = this.entries.get(key);
    return entry && entry.resetAt > now ? entry.count : 0;
  }

  add(key: string, now = Date.now()) {
    const entry = this.entries.get(key);
    if (entry && entry.resetAt > now) return ++entry.count;
    if (this.entries.size >= this.maxKeys) {
      for (const [k, value] of this.entries) if (value.resetAt <= now) this.entries.delete(k);
      // Every window is live: the oldest goes, so memory stays bounded whatever is thrown at it.
      if (this.entries.size >= this.maxKeys) this.entries.delete(this.entries.keys().next().value!);
    }
    this.entries.set(key, { count: 1, resetAt: now + this.windowMs });
    return 1;
  }
}

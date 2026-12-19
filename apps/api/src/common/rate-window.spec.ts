import { describe, expect, it } from 'vitest';
import { RateWindow } from './rate-window.js';

describe('RateWindow', () => {
  it('counts per key and starts again in the next window', () => {
    const window = new RateWindow(1000);
    expect([window.add('a', 0), window.add('a', 10), window.add('b', 10)]).toEqual([1, 2, 1]);
    expect(window.count('a', 999)).toBe(2);
    expect(window.count('a', 1000)).toBe(0);
    expect(window.add('a', 1000)).toBe(1);
  });

  it('never tracks more keys than its bound', () => {
    const window = new RateWindow(1000, 3);
    for (const key of ['a', 'b', 'c', 'd']) window.add(key, 0);
    expect(['a', 'b', 'c', 'd'].map((k) => window.count(k, 0))).toEqual([0, 1, 1, 1]);
  });
});

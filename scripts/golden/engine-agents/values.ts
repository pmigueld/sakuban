import { hashText } from '../../../src/core/hash.ts';

const WHOLE_TEXT = 400;

export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function packed(value: unknown): unknown {
  if (typeof value === 'string') {
    const text = value.toWellFormed();
    return text.length > WHOLE_TEXT ? { units: text.length, hash: hashText(text) } : text;
  }
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return { number: String(value) };
  if (Array.isArray(value)) return value.map(packed);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key.toWellFormed(), packed(inner)]));
  return value;
}

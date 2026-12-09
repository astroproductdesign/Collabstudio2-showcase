// What deck drafting costs. Prices are US$ per million tokens (Anthropic's
// list prices, checked 9 Dec 2026); update them here if they change.

export interface ModelPrice {
  label: string;
  input: number;
  output: number;
  /** Reading from the prompt cache. Not always a tenth of input: Sonnet 5.5 and Opus 5.5 charge a twentieth. */
  cacheRead: number;
  /** A higher rate for the whole request once its prompt passes `over` tokens. */
  longPrompt?: { over: number; input: number; output: number };
}

export const PRICES: Record<string, ModelPrice> = {
  'claude-sonnet-5-5': { label: 'Claude Sonnet 5.5', input: 2, output: 10, cacheRead: 0.1 },
  'claude-opus-5-5': { label: 'Claude Opus 5.5', input: 4, output: 20, cacheRead: 0.2 },
  'claude-haiku-5-5': { label: 'Claude Haiku 5.5', input: 0.1, output: 0.5, cacheRead: 0.01, longPrompt: { over: 100_000, input: 0.5, output: 2.5 } },
  // A declined request is rerun on another model (server-side fallback):
  // Sonnet 5.5 falls back to Sonnet 5; Opus 5.5 to Opus 5 or Opus 4.8.
  'claude-sonnet-5': { label: 'Claude Sonnet 5', input: 2, output: 10, cacheRead: 0.2 },
  'claude-opus-5': { label: 'Claude Opus 5', input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-8': { label: 'Claude Opus 4.8', input: 5, output: 25, cacheRead: 0.5 },
};

// Writing to the cache multiplies the input price: 1.25× for the 5-minute cache, 2× for the 1-hour one.
const CACHE_WRITE_5M = 1.25;
const CACHE_WRITE_1H = 2;

export interface TokenUsage {
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation?: { ephemeral_1h_input_tokens?: number | null } | null;
}

/** The cost of one request in US$, or null for a model not in the table. Thinking is part of `output_tokens`. */
export function costOf(u: TokenUsage): number | null {
  const p = PRICES[u.model];
  if (!p) return null;
  const written = u.cache_creation_input_tokens ?? 0;
  const written1h = Math.min(written, u.cache_creation?.ephemeral_1h_input_tokens ?? 0);
  const read = u.cache_read_input_tokens ?? 0;
  const prompt = u.input_tokens + written + read;
  const rate = p.longPrompt && prompt > p.longPrompt.over ? p.longPrompt : p;
  const readRate = p.cacheRead * (rate.input / p.input);
  const input = u.input_tokens * rate.input + (written - written1h) * rate.input * CACHE_WRITE_5M + written1h * rate.input * CACHE_WRITE_1H + read * readRate;
  return (input + u.output_tokens * rate.output) / 1_000_000;
}

export const labelOf = (model: string) => PRICES[model]?.label ?? model;

/**
 * What Claude writes can't be known before it runs: the drafts, plus its
 * thinking. Both grow with how much the deck says. Calibrated on a test run
 * (a 27-slide, one-project pitch: 1.7k out on Sonnet 5.5), with the top end
 * left wide for showcase decks that hold many projects.
 */
export function outputRange(textTokens: number): [number, number] {
  return [Math.round(1000 + textTokens * 0.25), Math.round(6000 + textTokens * 1.5)];
}

export function formatUsd(n: number) {
  if (n === 0) return 'US$0.00';
  if (n < 0.01) return 'under US$0.01';
  return `US$${n.toFixed(2)}`;
}

export function formatTokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

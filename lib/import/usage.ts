import type Anthropic from '@anthropic-ai/sdk';
import { costOf, labelOf } from './pricing';
import type { DraftAttempt, DraftUsage } from './types';

// A decline before any output is charged only in these categories (Anthropic's
// refusal billing, September 2026; "cyber", "general_harms" and none are free).
// A decline after output has started is always charged.
const BILLED_EARLY_DECLINES = new Set(['bio', 'frontier_llm', 'reasoning_extraction']);

/**
 * What a draft used and cost, from every attempt. Top-level `usage` covers only
 * the attempt that answered; when a model declines and a fallback takes over,
 * the declined attempt is only in `usage.iterations`, and it is billed too
 * (unless it declined before any output in a free category).
 */
export function usageOf(message: Anthropic.Beta.BetaMessage, requested: string): DraftUsage {
  const declines = message.content.filter((b): b is Anthropic.Beta.BetaFallbackBlock => b.type === 'fallback');
  const steps = (message.usage.iterations ?? []).filter(
    (i): i is Anthropic.Beta.BetaMessageIterationUsage | Anthropic.Beta.BetaFallbackMessageIterationUsage => i.type === 'message' || i.type === 'fallback_message',
  );
  const raw = steps.length
    ? steps.map((s, n) => ({ ...s, model: s.model ?? (n === 0 ? requested : message.model) }))
    : [{ ...message.usage, model: message.model }];
  const attempts: DraftAttempt[] = raw.map((s, n) => {
    const last = n === raw.length - 1;
    // Why this attempt stopped, if it declined: a fallback block after it, or the stop reason for the last one.
    const category = last
      ? message.stop_reason === 'refusal'
        ? (message.stop_details?.category ?? null)
        : undefined
      : (declines.find((d) => d.from.model === s.model)?.trigger.category ?? undefined);
    const declinedEarly = category !== undefined && s.output_tokens === 0;
    const billed = !declinedEarly || (category !== null && BILLED_EARLY_DECLINES.has(category));
    const usage = {
      model: s.model,
      input_tokens: s.input_tokens,
      output_tokens: s.output_tokens,
      cache_creation_input_tokens: s.cache_creation_input_tokens ?? 0,
      cache_read_input_tokens: s.cache_read_input_tokens ?? 0,
    };
    return { ...usage, model_label: labelOf(s.model), billed, cost: billed ? costOf({ ...usage, cache_creation: s.cache_creation }) : 0 };
  });
  const sum = (k: 'input_tokens' | 'output_tokens' | 'cache_creation_input_tokens' | 'cache_read_input_tokens') => attempts.reduce((t, a) => t + a[k], 0);
  const costs = attempts.map((a) => a.cost);
  return {
    model: message.model,
    model_label: [...new Set(attempts.map((a) => a.model_label))].join(' → '),
    input_tokens: sum('input_tokens'),
    output_tokens: sum('output_tokens'),
    cache_creation_input_tokens: sum('cache_creation_input_tokens'),
    cache_read_input_tokens: sum('cache_read_input_tokens'),
    cost: costs.includes(null) ? null : (costs as number[]).reduce((t, c) => t + c, 0),
    attempts,
  };
}

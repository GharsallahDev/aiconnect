// A visitor whose OpenRouter credit pays for the answer but not for the longest answer the model may give: OpenRouter
// refuses the question and says how many tokens the credit pays for, and the question goes once more, limited to nine
// tenths of them.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webSession } from './openAiCompatibleSession.ts';
import type { GenerationOptions } from '../types.ts';

const answer = (reason = 'stop') => new Response(
  `data: {"model":"openai/gpt-5.5","choices":[{"delta":{"content":"Hi"},"finish_reason":"${reason}"}]}\n\n`
  + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });

// The refusal as OpenRouter gave it on 26 December 2026 to a question that set no limit.
const refusal = (affordable: number, source = 'openrouter_credits') => Response.json({
  error: {
    code: 402,
    message: 'This request requires more credits, or fewer max_tokens. You requested up to 65536 tokens, but can only '
      + `afford ${affordable}. To increase, visit https://openrouter.ai/settings/credits and upgrade to a paid account`,
    metadata: {
      limit_source: source,
      remedy_hint: 'Add credits at https://openrouter.ai/settings/credits, or lower max_tokens / prompt size to fit your '
        + 'remaining balance.',
      provider_name: null,
    },
  },
}, { status: 402 });

// Asks one question of an OpenRouter session that answers with these responses in turn, and keeps each limit sent.
function asking(responses: Response[], options?: GenerationOptions) {
  const limits: unknown[] = [];
  const session = webSession({
    providerId: 'openrouter', providerName: 'OpenRouter', model: 'openai/gpt-5.5',
    endpoint: 'https://openrouter.test/v1/chat/completions',
    credential: async () => ({ account: 'openrouter', key: 'key-1' }),
    renew: async () => null, onRefused: () => undefined,
    fetch: async (_url, init) => {
      limits.push((JSON.parse(init.body as string) as { max_tokens?: number }).max_tokens);
      return responses.shift()!;
    },
  });
  return { limits, answered: session.chat({ messages: [{ role: 'user', content: 'Hi' }], options }) };
}

test('a credit too small for the longest answer gets the answer it pays for', async () => {
  const { limits, answered } = asking([refusal(2_410), answer()]);
  assert.equal((await answered).message.content, 'Hi');
  assert.deepEqual(limits, [undefined, 2_169]);
});

test('a limit the site set above what the credit pays for is lowered to it', async () => {
  const { limits, answered } = asking([refusal(2_410), answer()], { maxTokens: 4_000 });
  assert.equal((await answered).finishReason, 'stop');
  assert.deepEqual(limits, [4_000, 2_169]);
});

test('an answer longer than the credit pays for keeps its text and ends with the reason of the limit', async () => {
  const { answered } = asking([refusal(2_410), answer('length')]);
  const { message, finishReason } = await answered;
  assert.deepEqual([message.content, finishReason], ['Hi', 'length']);
});

test('a credit that pays for a cut sentence only, another budget and a second refusal say so, with no further call',
  async () => {
    const cases: [Response[], number, string][] = [
      [[refusal(803)], 1, 'account_no_credit'],
      [[refusal(2_200)], 1, 'account_no_credit'],
      [[refusal(2_410, 'openrouter_in_flight_budget')], 1, 'account_limit'],
      [[refusal(2_410), refusal(2_300)], 2, 'account_no_credit'],
    ];
    for (const [responses, calls, code] of cases) {
      const { limits, answered } = asking(responses);
      await assert.rejects(answered, { status: 402, code });
      assert.equal(limits.length, calls);
    }
  });

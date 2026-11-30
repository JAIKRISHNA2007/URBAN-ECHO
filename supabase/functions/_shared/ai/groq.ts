import { z } from 'zod';
import { imageBase64, responseSchema, triageInstructions } from './evidence.ts';
import { parseClassification, type Classifier } from './provider.ts';
import { postJson, ProviderError, RequestQuota } from './transport.ts';

export const groqModel = 'qwen/qwen3.8-27b';
export const freeLimits = { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000 };
const completion = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.literal('stop'),
        message: z.object({
          content: z.string(),
          refusal: z.null().optional(),
        }),
      }),
    )
    .length(1),
});
const outputTokens = 512;
const promptBytes = new TextEncoder().encode(
  triageInstructions + JSON.stringify(responseSchema),
).length;

export const minimumGroqTokens = promptBytes + 256 + outputTokens;

export function groqClassifier(
  apiKey: string,
  quota: RequestQuota,
  transport: typeof fetch = fetch,
): Classifier {
  return {
    classifyModel: groqModel,
    async classify({ text, image }) {
      if (!apiKey.trim()) throw new ProviderError('provider_config');
      if (!text && !image) throw new RangeError('invalid_input');
      // Budget using UTF-8 bytes for text, documented image cost, template overhead and capped output.
      const tokens =
        minimumGroqTokens +
        new TextEncoder().encode(text ?? '').length +
        (image ? 2048 : 0);
      const content = [];
      if (text) content.push({ type: 'text', text });
      if (image)
        content.push({
          type: 'image_url',
          image_url: {
            url: 'data:' + image.mimeType + ';base64,' + imageBase64(image),
          },
        });
      const raw = await postJson(
        'https://api.groq.com/openai/v1/chat/completions',
        { Authorization: 'Bearer ' + apiKey },
        {
          model: groqModel,
          messages: [
            { role: 'system', content: triageInstructions },
            { role: 'user', content },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'civic_triage',
              strict: true,
              schema: responseSchema,
            },
          },
          reasoning_effort: 'none',
          max_completion_tokens: outputTokens,
          stream: false,
        },
        transport,
        quota,
        tokens,
      );
      const parsed = completion.safeParse(raw);
      if (!parsed.success) throw new ProviderError('invalid_output');
      return parseClassification(parsed.data.choices[0].message.content);
    },
  };
}

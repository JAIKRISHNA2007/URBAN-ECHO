import { z } from 'zod';
import type { ClassifyOutput } from '../contracts/ports.ts';
import {
  imageBase64,
  classifySchema,
  responseSchema,
  triageInstructions,
  type SafeEvidence,
} from './evidence.ts';
import { dimensions, normalize } from './scoring.ts';

import { postJson, ProviderError, type RequestQuota } from './transport.ts';
export interface Classifier {
  readonly classifyModel: string;
  classify(evidence: SafeEvidence): Promise<ClassifyOutput>;
}
export interface Embedder {
  readonly embedModel: string | null;
  embed(
    part: string | NonNullable<SafeEvidence['image']>,
  ): Promise<number[] | null>;
}
export interface TriageProvider extends Classifier, Embedder {
  readonly fallback?: () => Classifier;
}
export { ProviderError } from './transport.ts';

export function parseClassification(answer: string): ClassifyOutput {
  let decoded: unknown;
  try {
    decoded = JSON.parse(answer);
  } catch {
    throw new ProviderError('invalid_json');
  }
  const parsed = classifySchema.safeParse(decoded);
  if (!parsed.success) throw new ProviderError('invalid_output');
  return parsed.data;
}
const generated = z.object({
  candidates: z
    .array(
      z.object({
        finishReason: z.literal('STOP'),
        content: z.object({
          parts: z
            .array(
              z.object({ text: z.string(), thought: z.boolean().optional() }),
            )
            .min(1),
        }),
      }),
    )
    .length(1),
});
const embedding = z.object({
  embedding: z.object({ values: z.array(z.number()).length(dimensions) }),
});

const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/';
function inlineImage(image: NonNullable<SafeEvidence['image']>) {
  return { inlineData: { mimeType: image.mimeType, data: imageBase64(image) } };
}
export function geminiClassifier(
  apiKey: string,
  model: string,
  transport: typeof fetch = fetch,
  quota?: RequestQuota,
): Classifier {
  if (!apiKey.trim() || !/^gemini-[a-z0-9.-]*flash[a-z0-9.-]*$/.test(model))
    throw new ProviderError('provider_config');
  return {
    classifyModel: model,
    async classify(evidence) {
      const parts = [];
      if (evidence.text) parts.push({ text: evidence.text });
      if (evidence.image) parts.push(inlineImage(evidence.image));
      if (!parts.length) throw new RangeError('invalid_input');
      const raw = await postJson(
        endpoint + model + ':generateContent',
        { 'x-goog-api-key': apiKey },
        {
          systemInstruction: { parts: [{ text: triageInstructions }] },
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseJsonSchema: responseSchema,
            temperature: 0,
          },
        },
        transport,
        quota,
      );
      const envelope = generated.safeParse(raw);
      if (!envelope.success) throw new ProviderError('invalid_output');
      const answer = envelope.data.candidates[0].content.parts
        .filter((part) => !part.thought)
        .map((p) => p.text)
        .join('');
      return parseClassification(answer);
    },
  };
}
export function geminiEmbedder(
  apiKey: string,
  model: string,
  transport: typeof fetch = fetch,
  quota?: RequestQuota,
): Embedder {
  if (!apiKey.trim() || model !== 'gemini-embedding-2')
    throw new ProviderError('provider_config');
  return {
    embedModel: model,
    async embed(part) {
      // Embedding 2 accepts JPEG and PNG. Flash classification also accepts WebP.
      if (
        typeof part !== 'string' &&
        !['image/jpeg', 'image/png'].includes(part.mimeType)
      )
        return null;
      const raw = await postJson(
        endpoint + model + ':embedContent',
        { 'x-goog-api-key': apiKey },
        {
          model: 'models/' + model,
          content: {
            parts: [
              typeof part === 'string' ? { text: part } : inlineImage(part),
            ],
          },
          outputDimensionality: dimensions,
        },
        transport,
        quota,
      );
      const parsed = embedding.safeParse(raw);
      if (!parsed.success) throw new ProviderError('invalid_output');
      try {
        return normalize(parsed.data.embedding.values);
      } catch {
        throw new ProviderError('invalid_output');
      }
    },
  };
}

export function geminiProvider(
  config: { apiKey: string; classifyModel: string; embedModel: string },
  transport: typeof fetch = fetch,
): TriageProvider {
  return {
    ...geminiClassifier(config.apiKey, config.classifyModel, transport),
    ...geminiEmbedder(config.apiKey, config.embedModel, transport),
  };
}

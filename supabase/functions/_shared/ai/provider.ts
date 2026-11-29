import { z } from 'zod';
import type { ClassifyOutput } from '../contracts/ports.ts';
import {
  classifySchema,
  responseSchema,
  triageInstructions,
  type SafeEvidence,
} from './evidence.ts';
import { dimensions, normalize } from './scoring.ts';

export type ProviderCode =
  | 'provider_timeout'
  | 'provider_unavailable'
  | 'provider_rejected'
  | 'invalid_output'
  | 'invalid_json'
  | 'provider_config';
export class ProviderError extends Error {
  constructor(
    readonly code: ProviderCode,
    readonly retryable = false,
  ) {
    super(code);
  }
}

export interface TriageProvider {
  readonly classifyModel: string;
  readonly embedModel: string;
  classify(evidence: SafeEvidence): Promise<ClassifyOutput>;
  embed(
    part: string | NonNullable<SafeEvidence['image']>,
  ): Promise<number[] | null>;
}

function imagePart(image: NonNullable<SafeEvidence['image']>) {
  let binary = '';
  for (let offset = 0; offset < image.bytes.length; offset += 8192)
    binary += String.fromCharCode(
      ...image.bytes.subarray(offset, offset + 8192),
    );
  return { inlineData: { mimeType: image.mimeType, data: btoa(binary) } };
}

async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new ProviderError('invalid_output');
  const decoder = new TextDecoder();
  let content = '',
    size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 128 * 1024) {
        await reader.cancel();
        throw new ProviderError('invalid_output');
      }
      content += decoder.decode(value, { stream: true });
    }
    try {
      return JSON.parse(content + decoder.decode());
    } catch {
      throw new ProviderError('invalid_output');
    }
  } finally {
    reader.releaseLock();
  }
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

// No environment reads on import. Transport is injected for offline contract tests.
export function geminiProvider(
  config: { apiKey: string; classifyModel: string; embedModel: string },
  transport: typeof fetch = fetch,
): TriageProvider {
  if (
    !config.apiKey.trim() ||
    !/^gemini-[a-z0-9.-]*flash[a-z0-9.-]*$/.test(config.classifyModel) ||
    config.embedModel !== 'gemini-embedding-2'
  )
    throw new ProviderError('provider_config');
  async function request(
    model: string,
    method: 'generateContent' | 'embedContent',
    payload: unknown,
  ) {
    const signal = AbortSignal.timeout(10_000);
    try {
      const response = await transport(
        'https://generativelanguage.googleapis.com/v1beta/models/' +
          model +
          ':' +
          method,
        {
          method: 'POST',
          redirect: 'error',
          signal,
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': config.apiKey,
          },
          body: JSON.stringify(payload),
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        if (
          response.status === 408 ||
          response.status === 429 ||
          response.status >= 500
        )
          throw new ProviderError('provider_unavailable', true);
        throw new ProviderError('provider_rejected');
      }
      return await readJson(response);
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (
        signal.aborted ||
        (error instanceof DOMException &&
          ['TimeoutError', 'AbortError'].includes(error.name))
      )
        throw new ProviderError('provider_timeout', true);
      throw new ProviderError('provider_unavailable', true);
    }
  }
  return {
    classifyModel: config.classifyModel,
    embedModel: config.embedModel,
    async classify(evidence) {
      const parts = [];
      if (evidence.text) parts.push({ text: evidence.text });
      if (evidence.image) parts.push(imagePart(evidence.image));
      if (!parts.length) throw new RangeError('invalid_input');
      const raw = await request(config.classifyModel, 'generateContent', {
        systemInstruction: { parts: [{ text: triageInstructions }] },
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseJsonSchema: responseSchema,
          temperature: 0,
        },
      });
      const envelope = generated.safeParse(raw);
      if (!envelope.success) throw new ProviderError('invalid_output');
      const answer = envelope.data.candidates[0].content.parts
        .filter((part) => !part.thought)
        .map((p) => p.text)
        .join('');
      let decoded: unknown;
      try {
        decoded = JSON.parse(answer);
      } catch {
        throw new ProviderError('invalid_json');
      }
      const parsed = classifySchema.safeParse(decoded);
      if (!parsed.success) throw new ProviderError('invalid_output');
      return parsed.data;
    },
    async embed(part) {
      // Embedding 2 accepts JPEG and PNG. Flash classification also accepts WebP.
      if (
        typeof part !== 'string' &&
        !['image/jpeg', 'image/png'].includes(part.mimeType)
      )
        return null;
      const raw = await request(config.embedModel, 'embedContent', {
        model: 'models/' + config.embedModel,
        content: {
          parts: [typeof part === 'string' ? { text: part } : imagePart(part)],
        },
        outputDimensionality: dimensions,
      });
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

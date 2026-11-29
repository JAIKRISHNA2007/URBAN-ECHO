import assert from 'node:assert/strict';
import { geminiProvider, ProviderError } from './provider.ts';
import { permittedEvidence } from './evidence.ts';
import type { AiJobInput } from '../contracts/ports.ts';

const config = {
  apiKey: 'fixture-only',
  classifyModel: 'gemini-3.6-flash',
  embedModel: 'gemini-embedding-2',
};
const input: AiJobInput = {
  report_id: 'private-report',
  village_id: 'private-village',
  redacted_description: 'விளக்கு எரியவில்லை',
  sanitized_image_bytes: new Uint8Array([255, 216, 255, 217]),
  source_language: 'ta',
  category: 'streetlights',
};
const result = {
  category: 'streetlights',
  severity: 3,
  explanation: 'Light reported out.',
  review_flags: [],
};
const wrap = (candidate: string) => ({
  candidates: [
    { finishReason: 'STOP', content: { parts: [{ text: candidate }] } },
  ],
});

Deno.test(
  'F03/F04 outbound REST contract restricts payload, separates modalities and normalizes',
  async () => {
    const calls: { url: string; body: string }[] = [];
    const provider = geminiProvider(config, async (url, init) => {
      const body = String(init!.body);
      calls.push({ url: String(url), body });
      assert.equal(init!.redirect, 'error');
      assert.equal(
        new Headers(init!.headers).get('x-goog-api-key'),
        'fixture-only',
      );
      assert.doesNotMatch(body, /private-report|private-village|fixture-only/);
      return Response.json(
        String(url).endsWith(':generateContent')
          ? wrap(JSON.stringify(result))
          : { embedding: { values: [3, 4, ...Array(766).fill(0)] } },
      );
    });
    const evidence = permittedEvidence(input);
    assert.deepEqual(await provider.classify(evidence), result);
    const unit = await provider.embed(evidence.text!);
    await provider.embed(evidence.image!);
    assert.deepEqual(unit?.slice(0, 2), [0.6, 0.8]);
    const [triage, text, image] = calls.map((c) => JSON.parse(c.body));
    assert.equal(triage.contents[0].parts.length, 2);
    assert.equal(triage.generationConfig.responseMimeType, 'application/json');
    assert.equal(triage.tools, undefined);
    assert.deepEqual(text.content.parts, [
      { text: input.redacted_description },
    ]);
    assert.equal(image.content.parts[0].inlineData.mimeType, 'image/jpeg');
    assert.equal(image.outputDimensionality, 768);
  },
);

Deno.test(
  'T06 invalid, excessive, blocked and out-of-contract responses fail closed',
  async () => {
    for (const raw of [
      wrap('{'),
      wrap(JSON.stringify({ ...result, official_priority: 'urgent' })),
      wrap(JSON.stringify({ ...result, severity: 6 })),
      wrap(JSON.stringify({ ...result, review_flags: ['unknown'] })),
      wrap(JSON.stringify({ ...result, explanation: 'x'.repeat(301) })),
      { candidates: [] },
      wrap('x'.repeat(140000)),
    ]) {
      const provider = geminiProvider(config, () =>
        Promise.resolve(Response.json(raw)),
      );
      await assert.rejects(
        () => provider.classify(permittedEvidence(input)),
        ProviderError,
      );
    }
    for (const v of [[1], Array(768).fill(0)]) {
      const provider = geminiProvider(config, () =>
        Promise.resolve(Response.json({ embedding: { values: v } })),
      );
      await assert.rejects(() => provider.embed('sample'), ProviderError);
    }
    assert.throws(
      () => geminiProvider({ ...config, apiKey: '' }),
      ProviderError,
    );
    assert.throws(
      () => geminiProvider({ ...config, classifyModel: '../../invalid' }),
      ProviderError,
    );
    assert.throws(() =>
      permittedEvidence({
        ...input,
        sanitized_image_bytes: new Uint8Array([0]),
      }),
    );
    assert.throws(() =>
      permittedEvidence({ ...input, redacted_description: 'x'.repeat(1001) }),
    );
  },
);

Deno.test(
  'T06 network and quota failures expose stable codes only',
  async () => {
    for (const [status, retryable] of [
      [429, true],
      [503, true],
      [400, false],
      [403, false],
    ] as const) {
      const provider = geminiProvider(config, () =>
        Promise.resolve(new Response('PRIVATE-DETAIL', { status })),
      );
      await assert.rejects(
        () => provider.embed('sample'),
        (e: unknown) =>
          e instanceof ProviderError &&
          e.retryable === retryable &&
          !e.message.includes('PRIVATE'),
      );
    }
    const provider = geminiProvider(config, () =>
      Promise.reject(new DOMException('private', 'TimeoutError')),
    );
    await assert.rejects(() => provider.embed('sample'), {
      message: 'provider_timeout',
    });
  },
);

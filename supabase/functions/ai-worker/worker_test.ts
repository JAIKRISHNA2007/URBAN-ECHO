import assert from 'node:assert/strict';
import { runOne, createWorkerHandler } from './index.ts';
import { ProviderError, type TriageProvider } from '../_shared/ai/provider.ts';
import type {
  AiJobInput,
  AiWorkerDatabasePort,
  CompleteAiJobInput,
  FailAiJobInput,
} from '../_shared/contracts/ports.ts';

const job = {
  job_id: 'job',
  report_id: '22222222-2222-4222-8222-222222222222',
  claim_token: 'lease-1',
  attempt: 1,
};
const input: AiJobInput = {
  report_id: job.report_id,
  village_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  category: 'streetlights',
  redacted_description: 'Streetlight near the demo bus stop is not working.',
  source_language: 'en',
  sanitized_image_bytes: null,
};
function fixture(attempt = 1) {
  let claimed = false;
  const writes: CompleteAiJobInput[] = [],
    failures: FailAiJobInput[] = [];
  const db: AiWorkerDatabasePort = {
    async claimAiJob() {
      if (claimed) return null;
      claimed = true;
      return { ...job, attempt };
    },
    async getAiInput(id) {
      assert.equal(id, job.report_id);
      return input;
    },
    async findNearbyReports() {
      throw new Error('unexpected query');
    },
    async completeAiJob(data) {
      writes.push(data);
    },
    async failAiJob(data) {
      failures.push(data);
    },
  };
  let calls = 0;
  const provider: TriageProvider = {
    classifyModel: 'fixture-classifier',
    embedModel: 'fixture-embedder',
    async classify() {
      calls++;
      return {
        category: 'streetlights',
        severity: null,
        explanation: 'Reported light outage.',
        review_flags: [],
      };
    },
    async embed() {
      calls++;
      return [1, ...Array(767).fill(0)];
    },
  };
  return { db, writes, failures, provider, calls: () => calls };
}

Deno.test(
  'T19 concurrent invocations consume one claim from the port; receipt identity and workflow stay separate',
  async () => {
    const f = fixture();
    assert.deepEqual(
      await Promise.all([
        runOne(f.db, () => f.provider),
        runOne(f.db, () => f.provider),
      ]),
      ['completed', 'idle'],
    );
    assert.equal(f.writes.length, 1);
    const [write] = f.writes;
    assert.equal(write.claim_token, job.claim_token);
    assert.equal(write.image_vector, null);
    assert.equal(write.text_vector?.length, 768);
    assert.equal(write.model_id, 'fixture-classifier');
    assert.deepEqual(write.result.review_flags, ['insufficient_evidence']);
    assert.deepEqual(Object.keys(write).sort(), [
      'claim_token',
      'embedding_model_id',
      'image_vector',
      'job_id',
      'latency_ms',
      'model_id',
      'result',
      'text_vector',
    ]);
  },
);

Deno.test(
  'T06 malformed JSON has one extra call, permanent failure after second invalid answer',
  async () => {
    for (const recover of [true, false]) {
      const f = fixture();
      let calls = 0;
      const classify = f.provider.classify;
      f.provider.classify = async (e) => {
        calls++;
        if (calls === 1 || !recover) throw new ProviderError('invalid_json');
        return classify(e);
      };
      await runOne(f.db, () => f.provider);
      assert.equal(calls, 2);
      assert.equal(f.writes.length, Number(recover));
      if (!recover)
        assert.deepEqual(f.failures, [
          {
            job_id: job.job_id,
            claim_token: job.claim_token,
            error_code: 'invalid_json',
            retryable: false,
          },
        ]);
    }
  },
);

Deno.test(
  'T06/T19 transient failures stop at attempt three; a missing key or no safe evidence is permanent',
  async () => {
    for (const attempt of [1, 2, 3, 4]) {
      const f = fixture(attempt);
      f.provider.classify = () =>
        Promise.reject(new ProviderError('provider_timeout', true));
      await runOne(f.db, () => f.provider);
      assert.equal(f.failures[0].retryable, attempt < 3);
      assert.equal(
        f.failures[0].error_code,
        attempt === 4 ? 'invalid_attempt' : 'provider_timeout',
      );
      assert.equal(f.writes.length, 0);
    }
    const f = fixture();
    await runOne(f.db, () => {
      throw new ProviderError('provider_config');
    });
    assert.equal(f.failures[0].retryable, false);
    for (const override of [
      { redacted_description: null },
      { report_id: 'wrong' },
    ]) {
      const g = fixture();
      g.db.getAiInput = async () => ({ ...input, ...override });
      await runOne(g.db, () => g.provider);
      assert.equal(g.calls(), 0);
      assert.equal(g.failures[0].retryable, false);
    }
  },
);

Deno.test(
  'T19 stale token or lost commit acknowledgement never triggers a second write',
  async () => {
    const f = fixture();
    f.db.completeAiJob = async (data) => {
      assert.equal(data.claim_token, job.claim_token);
      throw new Error('lease no longer active');
    };
    await assert.rejects(() => runOne(f.db, () => f.provider));
    assert.deepEqual(f.failures, []);
  },
);

Deno.test(
  'T06 private handler checks method, authorization and enabled state before claim or provider access',
  async () => {
    for (const [method, authorized, enabled, status] of [
      ['GET', true, true, 405],
      ['POST', false, true, 403],
      ['POST', true, false, 204],
      ['POST', true, true, 204],
    ] as const) {
      const f = fixture();
      let claims = 0;
      const claim = f.db.claimAiJob;
      f.db.claimAiJob = async () => {
        claims++;
        return claim();
      };
      const handler = createWorkerHandler({
        authorizeInternal: async () => authorized,
        enabled: () => enabled,
        database: f.db,
        provider: () => f.provider,
      });
      const response = await handler(
        new Request('http://localhost/ai-worker', { method }),
      );
      assert.equal(response.status, status);
      assert.equal(response.headers.has('Access-Control-Allow-Origin'), false);
      assert.equal(await response.text(), '');
      assert.equal(claims, Number(authorized && enabled && method === 'POST'));
    }
  },
);

Deno.test(
  'configured worker defaults off and reads no secrets before authorization; missing key records manual failure',
  async () => {
    const { configuredWorker } = await import('./index.ts');
    const f = fixture();
    const request = new Request('http://localhost', { method: 'POST' });
    const denied = configuredWorker(
      f.db,
      async () => false,
      () => {
        throw new Error('unexpected env read');
      },
    );
    assert.equal((await denied(request)).status, 403);
    const disabled = configuredWorker(
      f.db,
      async () => true,
      (key) => {
        assert.equal(key, 'AI_ENABLED');
        return undefined;
      },
    );
    assert.equal((await disabled(request)).status, 204);
    const missing = configuredWorker(
      f.db,
      async () => true,
      (key) => (key === 'AI_ENABLED' ? 'true' : undefined),
    );
    assert.equal((await missing(request)).status, 204);
    assert.equal(f.failures[0].error_code, 'provider_config');
    assert.equal(f.failures[0].retryable, false);
  },
);

Deno.test(
  'photo-only WebP reaches classification and completes without an unsupported embedding call',
  async () => {
    const { geminiProvider } = await import('../_shared/ai/provider.ts');
    const f = fixture();
    f.db.getAiInput = async () => ({
      ...input,
      redacted_description: null,
      sanitized_image_bytes: new Uint8Array([
        82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80,
      ]),
    });
    let calls = 0;
    const provider = geminiProvider(
      {
        apiKey: 'fixture-only',
        classifyModel: 'gemini-3.6-flash',
        embedModel: 'gemini-embedding-2',
      },
      async (url, init) => {
        calls++;
        assert.ok(String(url).endsWith(':generateContent'));
        assert.equal(
          JSON.parse(String(init?.body)).contents[0].parts[0].inlineData
            .mimeType,
          'image/webp',
        );
        return Response.json({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      category: null,
                      severity: null,
                      explanation: 'Needs review.',
                      review_flags: [],
                    }),
                  },
                ],
              },
            },
          ],
        });
      },
    );
    assert.equal(await runOne(f.db, () => provider), 'completed');
    assert.equal(calls, 1);
    assert.deepEqual(
      [
        f.writes[0].text_vector,
        f.writes[0].image_vector,
        f.writes[0].embedding_model_id,
      ],
      [null, null, null],
    );
  },
);

Deno.test(
  'default configured worker needs only a Groq key; a spent budget pauses before the next claim',
  async () => {
    const f = fixture();
    let claims = 0,
      calls = 0;
    const claim = f.db.claimAiJob;
    f.db.claimAiJob = async () => {
      claims++;
      return claim();
    };
    const { configuredWorker } = await import('./index.ts');
    const env: Record<string, string> = {
      GROQ_API_KEY: 'fixture',
      GROQ_MAX_REQUESTS_PER_DAY: '1',
      AI_ENABLED: 'true',
    };
    const handler = configuredWorker(
      f.db,
      async () => true,
      (key) => {
        assert.ok(!key.startsWith('GEMINI'));
        return env[key];
      },
      async (url) => {
        assert.equal(new URL(String(url)).hostname, 'api.groq.com');
        calls++;
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  category: 'roads',
                  severity: 2,
                  explanation: 'Fictional',
                  review_flags: [],
                }),
              },
            },
          ],
        });
      },
    );
    const request = new Request('http://localhost', { method: 'POST' });
    assert.equal((await handler(request)).status, 204);
    assert.equal((await handler(request)).status, 503);
    assert.equal(claims, 1);
    assert.equal(calls, 1);
    const [write] = f.writes;
    assert.deepEqual(
      [
        write.model_id,
        write.embedding_model_id,
        write.text_vector,
        write.image_vector,
      ],
      ['qwen/qwen3.8-27b', null, null, null],
    );
  },
);

Deno.test(
  'Gemini failover requires opt-in and records the model that actually classified',
  async () => {
    const { providerFactory } = await import('../_shared/ai/config.ts');
    for (const [status, optIn, expectedCalls] of [
      [503, false, 1],
      [429, true, 2],
      [503, true, 2],
      [403, true, 1],
      [400, true, 1],
    ] as const) {
      const f = fixture();
      const env: Record<string, string> = {
        GROQ_API_KEY: 'groq-fixture',
        GEMINI_API_KEY: 'gemini-fixture',
        GEMINI_CLASSIFY_MODEL: 'gemini-3.6-flash',
        AI_LLM_FALLBACK: optIn ? 'gemini' : 'none',
      };
      const hosts: string[] = [];
      const provider = providerFactory(
        (k) => env[k],
        async (url, init) => {
          const host = new URL(String(url)).hostname;
          hosts.push(host);
          if (host === 'api.groq.com')
            return new Response('private body', { status });
          assert.equal(new Headers(init?.headers).get('Authorization'), null);
          assert.equal(
            new Headers(init?.headers).get('x-goog-api-key'),
            'gemini-fixture',
          );
          return Response.json({
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        category: 'roads',
                        severity: 2,
                        explanation: 'Fictional',
                        review_flags: [],
                      }),
                    },
                  ],
                },
              },
            ],
          });
        },
      );
      await runOne(f.db, provider.forJob);
      assert.equal(hosts.length, expectedCalls);
      if (expectedCalls === 2)
        assert.deepEqual(
          [f.writes[0].model_id, f.writes[0].embedding_model_id],
          ['gemini-3.6-flash', null],
        );
      else assert.equal(f.failures.length, 1);
    }
  },
);

Deno.test(
  'embedding opt-in is independent of failover; partial vectors retain only the compatible model ID',
  async () => {
    const { providerFactory } = await import('../_shared/ai/config.ts');
    for (const textOk of [false, true]) {
      const f = fixture();
      let embeddings = 0;
      f.db.getAiInput = async () => ({
        ...input,
        sanitized_image_bytes: new Uint8Array([255, 216, 255, 0]),
      });
      const env: Record<string, string> = {
        GROQ_API_KEY: 'fixture',
        AI_EMBEDDING_PROVIDER: 'gemini',
        GEMINI_API_KEY: 'fixture',
      };
      const provider = providerFactory(
        (k) => env[k],
        async (url) => {
          if (String(url).endsWith('completions'))
            return Response.json({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify({
                      category: 'roads',
                      severity: null,
                      explanation: 'Fictional',
                      review_flags: [],
                    }),
                  },
                },
              ],
            });
          assert.ok(String(url).endsWith('gemini-embedding-2:embedContent'));
          embeddings++;
          if (embeddings === 1 && textOk)
            return Response.json({
              embedding: { values: [1, ...Array(767).fill(0)] },
            });
          return new Response(null, { status: 429 });
        },
      );
      assert.equal(await runOne(f.db, provider.forJob), 'completed');
      const [write] = f.writes;
      assert.equal(write.text_vector?.length ?? 0, textOk ? 768 : 0);
      assert.equal(write.image_vector, null);
      assert.equal(
        write.embedding_model_id,
        textOk ? 'gemini-embedding-2' : null,
      );
      assert.equal(write.model_id, 'qwen/qwen3.8-27b');
      assert.equal(embeddings, textOk ? 2 : 1);
    }
  },
);

Deno.test(
  'invalid provider switches and quota settings fail before any request',
  async () => {
    const { providerFactory } = await import('../_shared/ai/config.ts');
    for (const [field, value] of [
      ['AI_LLM_FALLBACK', 'other'],
      ['AI_EMBEDDING_PROVIDER', 'other'],
      ['GROQ_MAX_REQUESTS_PER_DAY', '1001'],
      ['GROQ_CLASSIFY_MODEL', 'other'],
    ]) {
      const provider = providerFactory(
        (key) => (key === field ? value : undefined),
        async () => {
          throw new Error('unexpected request');
        },
      );
      assert.throws(provider.forJob, { message: 'provider_config' });
    }
  },
);

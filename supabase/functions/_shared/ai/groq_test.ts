import assert from 'node:assert/strict';
import { freeLimits, groqClassifier, groqModel } from './groq.ts';
import { RequestQuota, ProviderError } from './transport.ts';
import { responseSchema } from './evidence.ts';

const text = 'கற்பனை தெருவிளக்கு எரியவில்லை.';
const image = { mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) };
const sample = {
  category: 'streetlights',
  severity: 2,
  explanation: 'Reported outage',
  review_flags: [],
};
const answer = (content: string) => ({
  choices: [{ finish_reason: 'stop', message: { content } }],
});

Deno.test(
  'Groq text, image and mixed evidence use private inline data, strict JSON and no tools',
  async () => {
    for (const input of [
      { text, image: null },
      { text: null, image },
      { text, image },
    ]) {
      const provider = groqClassifier(
        'fixture',
        new RequestQuota(freeLimits),
        async (url, init) => {
          assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
          assert.equal(
            new Headers(init?.headers).get('Authorization'),
            'Bearer fixture',
          );
          assert.equal(init?.redirect, 'error');
          assert.ok(init?.signal);
          const body = JSON.parse(String(init?.body));
          assert.equal(body.model, groqModel);
          assert.equal(body.tools, undefined);
          assert.equal(body.response_format.json_schema.strict, true);
          assert.deepEqual(
            body.response_format.json_schema.schema,
            responseSchema,
          );
          assert.equal(body.messages.length, 2);
          assert.deepEqual(body.messages[1].content, [
            ...(input.text ? [{ type: 'text', text }] : []),
            ...(input.image
              ? [
                  {
                    type: 'image_url',
                    image_url: { url: 'data:image/png;base64,AQID' },
                  },
                ]
              : []),
          ]);
          return Response.json(answer(JSON.stringify(sample)));
        },
      );
      assert.deepEqual(await provider.classify(input), sample);
    }
  },
);

Deno.test(
  'Groq rejects invalid JSON, extra keys, invalid values, truncated and refused output',
  async () => {
    for (const [raw, code] of [
      [answer('{'), 'invalid_json'],
      [
        answer(JSON.stringify({ ...sample, category: 'unapproved' })),
        'invalid_output',
      ],
      [
        answer(JSON.stringify({ ...sample, status: 'resolved' })),
        'invalid_output',
      ],
      [
        {
          choices: [
            {
              finish_reason: 'length',
              message: { content: JSON.stringify(sample) },
            },
          ],
        },
        'invalid_output',
      ],
      [
        {
          choices: [
            {
              finish_reason: 'stop',
              message: { content: JSON.stringify(sample), refusal: 'blocked' },
            },
          ],
        },
        'invalid_output',
      ],
      [answer('x'.repeat(140000)), 'invalid_output'],
    ] as const) {
      const provider = groqClassifier(
        'fixture',
        new RequestQuota(freeLimits),
        async () => Response.json(raw),
      );
      await assert.rejects(() => provider.classify({ text, image: null }), {
        message: code,
      });
    }
  },
);

Deno.test(
  'requests and reserved tokens expire in rolling minute and day windows',
  () => {
    let now = 0;
    const quota = new RequestQuota(
      { rpm: 2, rpd: 3, tpm: 10, tpd: 16 },
      () => now,
    );
    quota.reserve(8);
    assert.throws(() => quota.reserve(3), ProviderError);
    quota.reserve(2);
    assert.throws(() => quota.reserve(0), ProviderError);
    now = 60_000;
    assert.throws(() => quota.reserve(7), ProviderError);
    quota.reserve(6);
    assert.throws(() => quota.reserve(0), ProviderError);
    now = 86_400_000;
    quota.reserve(10);
  },
);

Deno.test(
  '429 Retry-After suppresses requests across jobs and never leaks upstream bodies',
  async () => {
    let now = 0,
      calls = 0;
    const quota = new RequestQuota(freeLimits, () => now);
    const provider = groqClassifier('fixture', quota, async () => {
      calls++;
      return new Response('private detail', {
        status: 429,
        headers: { 'Retry-After': '90' },
      });
    });
    const request = () => provider.classify({ text, image: null });
    await assert.rejects(request, { message: 'provider_quota' });
    now = 89_999;
    await assert.rejects(request, { message: 'provider_quota' });
    assert.equal(calls, 1);
    now = 90_000;
    await assert.rejects(request, { message: 'provider_quota' });
    assert.equal(calls, 2);
  },
);

Deno.test(
  'last available request can be reserved by only one concurrent caller',
  async () => {
    const q = new RequestQuota({ rpm: 1, rpd: 1 });
    let calls = 0;
    const provider = groqClassifier('fixture', q, async () => {
      calls++;
      return Response.json(answer(JSON.stringify(sample)));
    });
    const outcomes = await Promise.allSettled(
      [1, 2].map(() => provider.classify({ text, image: null })),
    );
    assert.equal(calls, 1);
    assert.deepEqual(
      outcomes.map((r) => r.status),
      ['fulfilled', 'rejected'],
    );
  },
);

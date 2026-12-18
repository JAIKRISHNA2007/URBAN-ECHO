import assert from 'node:assert/strict';
import type { AiJobInput } from '../_shared/contracts/ports.ts';
import type { TriageProvider } from '../_shared/ai/provider.ts';
import { exerciseWorker } from './standalone.ts';

Deno.test(
  'standalone worker completes each lease and ranks synthetic vectors, not model accuracy',
  async () => {
    const inputs: AiJobInput[] = ['same en', 'same ta', 'different'].map(
      (description, index) => ({
        report_id: 'fixture-' + index,
        village_id: 'fictional-village',
        redacted_description: description,
        sanitized_image_bytes: new Uint8Array([255, 216, 255, index]),
        source_language: index === 1 ? 'ta' : 'en',
        category: 'roads',
      }),
    );
    const provider: TriageProvider = {
      classifyModel: 'fixture-classifier',
      embedModel: 'fixture-embedder',
      async classify() {
        return {
          category: 'roads',
          severity: 2,
          explanation: 'Controlled fixture.',
          review_flags: [],
        };
      },
      async embed(part) {
        const different =
          typeof part === 'string' ? part === 'different' : part.bytes[3] === 2;
        return [different ? 0 : 1, different ? 1 : 0, ...Array(766).fill(0)];
      },
    };
    const run = await exerciseWorker(inputs, provider);
    assert.equal(run.results.length, 3);
    assert.deepEqual(run.failures, []);
    assert.ok(
      run.results.every(
        (row) => row.text_dimensions === 768 && row.image_dimensions === 768,
      ),
    );
    assert.equal(run.ranking?.candidates.length, 1);
    assert.equal(run.ranking?.candidates[0].candidate_report_id, 'fixture-1');
    assert.equal(run.ranking?.candidates[0].strength, 'strong');
    assert.equal(run.expected_duplicate_suggested, true);
    assert.equal(run.distinct_incident_suggested, false);
  },
);

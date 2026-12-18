import assert from 'node:assert/strict';
import {
  addReviewFlags,
  promptVersion,
  triageInstructions,
} from './evidence.ts';

Deno.test(
  'triage-v2 includes impact rubric and does not equate uncertainty with spam',
  () => {
    assert.equal(promptVersion, 'triage-v2');
    assert.match(triageInstructions, /Select the lowest supported level/);
    assert.match(
      triageInstructions,
      /A report can be uncertain without being spam/,
    );
    assert.match(triageInstructions, /Tamil, mixed-language, image-only/);
  },
);

Deno.test(
  'provider cannot claim GPS uncertainty or exact image reuse without local evidence',
  () => {
    const result = addReviewFlags(
      {
        category: 'roads',
        severity: null,
        explanation: 'Reported road problem.',
        review_flags: [
          'location_uncertain',
          'reused_image',
          'category_conflict',
        ],
      },
      'streetlights',
    );
    assert.deepEqual(result.review_flags, [
      'category_conflict',
      'insufficient_evidence',
    ]);
  },
);

Deno.test(
  'explicit spam suggestion remains a staff review flag, not a rejection',
  () => {
    assert.deepEqual(
      addReviewFlags(
        {
          category: null,
          severity: null,
          explanation: 'Unrelated promotion.',
          review_flags: ['possible_spam', 'possible_spam'],
        },
        'other',
      ).review_flags,
      ['possible_spam', 'insufficient_evidence'],
    );
  },
);

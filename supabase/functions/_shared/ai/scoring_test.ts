import assert from 'node:assert/strict';
import {
  rankCandidates,
  searchWindow,
  suggestPriority,
  suggestTeam,
  normalize,
} from './scoring.ts';
import type { NearbyReportCandidate } from '../contracts/ports.ts';
import { imageHash } from './evidence.ts';

const vector = (x: number, y = 0) => [x, y, ...Array<number>(766).fill(0)];
const window = searchWindow({ source: 'gps', accuracy_m: 12 });
const source = {
  issue_id: 'self',
  report_id: 'original',
  category: 'streetlights' as const,
  embedding_model_id: 'model-a',
  text_vector: vector(1),
  image_vector: vector(1),
};
// Controlled cosine values exercise ranking only. No language or vision quality is implied.
const row: NearbyReportCandidate = {
  ...source,
  report_id: 'r1',
  issue_id: 'i1',
  distance_m: 4,
};

Deno.test(
  'T07 hybrid components, uncertain modality/location, conflicts and disjoint incidents',
  () => {
    const rank = (r: Partial<NearbyReportCandidate>, w = window) =>
      rankCandidates(source, [{ ...row, ...r }], w).candidates[0];
    assert.equal(rank({}).strength, 'strong');
    assert.equal(rank({}).score, 0.99);
    assert.equal(rank({ text_vector: null }).strength, 'possible');
    assert.equal(rank({ image_vector: null }).strength, 'possible');
    assert.equal(
      rank({}, searchWindow({ source: 'manual', accuracy_m: null })).strength,
      'possible',
    );
    assert.equal(
      rank({ embedding_model_id: 'older' }).strength,
      'location_only',
    );
    assert.equal(
      rank({ text_vector: [1], image_vector: vector(0) }).text_similarity,
      null,
    );
    assert.equal(rank({ category: 'roads' }).score, 0.84);
    assert.equal(
      rank({ text_vector: vector(-1), image_vector: vector(0, 1) }),
      undefined,
    );
    assert.equal(rank({ distance_m: 101 }), undefined);
    assert.equal(rank({ issue_id: 'self' }), undefined);
    assert.equal(rank({ report_id: 'original' }), undefined);
    assert.equal(
      rank({ image_vector: null, distance_m: 100 }).score,
      0.4 / 0.65,
    );
    assert.equal(
      rank({ image_vector: vector(0, 1), distance_m: 20 }).strength,
      'possible',
    );
    assert.deepEqual(searchWindow({ source: 'gps', accuracy_m: 230 }), {
      radius_m: 200,
      location_uncertain: true,
    });
    assert.throws(() => normalize(vector(0)));
  },
);

Deno.test(
  'T07 closest fifty then one candidate per issue, at most five, deterministic ties',
  () => {
    const rows = Array.from({ length: 53 }, (_, i) => ({
      ...row,
      issue_id: 'issue' + Math.floor(i / 2),
      report_id: 'r' + String(i).padStart(2, '0'),
      distance_m: i,
    }));
    const result = rankCandidates(source, rows.toReversed(), window);
    assert.equal(result.truncated, true);
    assert.equal(result.examined, 50);
    assert.deepEqual(
      result.candidates.map((c) => c.candidate_report_id),
      ['r00', 'r02', 'r04', 'r06', 'r08'],
    );
    assert.deepEqual(rankCandidates(source, rows, window), result);
  },
);

Deno.test(
  'T09 provisional severity, score bands, verified precedence, caps and safety override',
  () => {
    const base = {
      verified_severity: null,
      suggested_severity: null,
      user_severity: null,
      unique_supporters: 0,
      unique_reporters: 1,
      open_age_hours: 23,
    };
    assert.equal(suggestPriority(base).priority_score, 24);
    assert.equal(suggestPriority(base).severity_source, 'provisional');
    assert.equal(
      suggestPriority({
        ...base,
        verified_severity: 1,
        suggested_severity: 4,
        user_severity: 5,
      }).priority_score,
      12,
    );
    assert.equal(
      suggestPriority({ ...base, user_severity: 3 }).suggested_priority,
      'medium',
    );
    assert.equal(
      suggestPriority({ ...base, user_severity: 5 }).suggested_priority,
      'high',
    );
    assert.equal(
      suggestPriority({ ...base, verified_severity: 1, suggested_severity: 5 })
        .suggested_priority,
      'urgent',
    );
    const capped = suggestPriority({
      ...base,
      verified_severity: 5,
      unique_reporters: 100,
      unique_supporters: 100,
      open_age_hours: 1000,
    });
    assert.deepEqual(
      [
        capped.priority_score,
        capped.age_points,
        capped.report_points,
        capped.support_points,
      ],
      [100, 15, 10, 15],
    );
    assert.equal('official_priority' in capped, false);
    assert.throws(() => suggestPriority({ ...base, unique_supporters: -1 }));
  },
);

Deno.test('only active same-village routing rules can suggest a team', () => {
  const rules = [
    { category: 'roads' as const, village_id: 'a', team_id: 'works' },
  ];
  const team = { id: 'works', village_id: 'a', active: true };
  assert.equal(suggestTeam('a', 'roads', rules, [team]), 'works');
  for (const other of [
    { ...team, village_id: 'b' },
    { ...team, active: false },
  ])
    assert.equal(suggestTeam('a', 'roads', rules, [other]), null);
  assert.equal(suggestTeam('a', 'other', rules, [team]), null);
});

Deno.test('SHA-256 reuse key uses exact bytes', async () => {
  assert.equal(
    await imageHash(new TextEncoder().encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

Deno.test(
  'nearby port uses original report; repeated media only flags another issue for review',
  async () => {
    const { findMatches } = await import('./scoring.ts');
    const { reuseFlags } = await import('./evidence.ts');
    const result = await findMatches(
      {
        findNearbyReports: async (report) => {
          assert.equal(report, source.report_id);
          return [row];
        },
      },
      source,
      { source: 'gps', accuracy_m: 10 },
    );
    assert.equal(result.candidates[0].candidate_report_id, row.report_id);
    assert.deepEqual(reuseFlags('a', ['a']), []);
    assert.deepEqual(reuseFlags('a', ['a', 'b']), ['reused_image']);
  },
);

Deno.test(
  'hybrid-v1 threshold boundaries include 0.60 and 0.80, without rounding near-misses upward',
  () => {
    const at = (distance: number) =>
      rankCandidates(
        source,
        [
          {
            ...row,
            distance_m: distance,
            text_vector: vector(1),
            image_vector: vector(0, 1),
          },
        ],
        window,
      ).candidates[0];
    // With t=1 and i=0, score is 0.4 plus one quarter of geo.
    assert.equal(at(20)?.strength, 'possible');
    assert.equal(at(20.01), undefined);
    const all = (distance: number) =>
      rankCandidates(source, [{ ...row, distance_m: distance }], window)
        .candidates[0];
    assert.equal(all(80)?.strength, 'strong');
    assert.equal(all(80.01)?.strength, 'possible');
  },
);

Deno.test('T09 exact integer band boundaries and full-day ageing', () => {
  const points = (
    support: number,
    reporters: number,
    hours: number,
    level: 1 | 2 | 3 | 4 | 5,
  ) =>
    suggestPriority({
      verified_severity: level,
      suggested_severity: null,
      user_severity: null,
      unique_supporters: support,
      unique_reporters: reporters,
      open_age_hours: hours,
    });
  for (const [support, reporters, hours, level, score, band] of [
    [2, 3, 0, 2, 34, 'low'],
    [3, 2, 0, 2, 35, 'medium'],
    [5, 1, 24, 3, 54, 'medium'],
    [5, 3, 0, 3, 55, 'high'],
    [5, 5, 24, 4, 74, 'high'],
    [5, 4, 48, 4, 75, 'urgent'],
  ] as const) {
    const p = points(support, reporters, hours, level);
    assert.deepEqual([p.priority_score, p.suggested_priority], [score, band]);
  }
  assert.equal(points(0, 1, 23.99, 2).age_points, 0);
  assert.equal(points(0, 1, 24, 2).age_points, 3);
});

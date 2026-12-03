import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAll } from './staging-checks.mjs';
test('all mandatory failures survive independent successes without raw diagnostics', async () => {
  const lines = [];
  const failures = await checkAll(
    [
      ['STREAM', () => false],
      ['DASHBOARD', () => true],
      [
        'RLS',
        () => {
          throw new Error('private-canary');
        },
      ],
    ],
    (s) => lines.push(s),
  );
  assert.deepEqual(failures, ['STREAM', 'RLS']);
  assert.deepEqual(lines, ['FAIL STREAM', 'PASS DASHBOARD', 'FAIL RLS']);
});

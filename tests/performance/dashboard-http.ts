// Disposable loopback benchmark of the real v1 handler and SQL RPCs.
// Inject a fixture identity and a socket-only psql transport in place of hosted Auth/PostgREST.
import { createApiHandler } from '../../supabase/functions/api/handler.ts';
import assert from 'node:assert/strict';

assert.equal(Deno.env.get('PGDATABASE'), 'civic_volume_fixture');
assert.ok(Deno.env.get('PGHOST')?.startsWith('/'));
const guard = await new Deno.Command('psql', {
  args: [
    '-XAtqc',
    "select current_database()='civic_volume_fixture' and current_role='service_role' and inet_server_addr() is null",
  ],
  stderr: 'null',
}).output();
assert.ok(
  guard.success && new TextDecoder().decode(guard.stdout).trim() === 't',
);
const actor = '61000000-0000-4000-8000-000000000001';
const token = crypto.randomUUID();
const handler = createApiHandler({
  origins: new Set(),
  verifyUser: async (value) => (value === token ? actor : null),
  sign: async () => {
    throw new Error('read-only benchmark');
  },
  async run(input) {
    const rpc =
      input.action_name === 'admin_issues'
        ? 'civic_report_action'
        : input.action_name === 'admin_analytics'
          ? 'civic_operations'
          : null;
    assert.ok(rpc);
    const proc = new Deno.Command('psql', {
      args: [
        '-XAtq',
        '-v',
        'ON_ERROR_STOP=1',
        '-v',
        'payload=' + JSON.stringify(input.input),
        '-v',
        'actor=' + input.actor_id,
        '-v',
        'action=' + input.action_name,
        '-v',
        'id=' + input.operation_id,
      ],
      stdin: 'piped',
      stdout: 'piped',
      stderr: 'null',
    }).spawn();
    const writer = proc.stdin.getWriter();
    await writer.write(
      new TextEncoder().encode(
        `select public.${rpc}(:'actor',:'action',:'id',:'payload',null);\n`,
      ),
    );
    await writer.close();
    const out = await proc.output();
    assert.ok(out.success);
    return JSON.parse(new TextDecoder().decode(out.stdout));
  },
});
const server = Deno.serve(
  { hostname: '127.0.0.1', port: 0, onListen() {} },
  handler,
);
try {
  for (const action of ['admin_issues', 'admin_analytics']) {
    const times: number[] = [];
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let i = 0; i < 10; i++) {
          const start = performance.now();
          const res = await fetch('http://127.0.0.1:' + server.addr.port, {
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + token,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              api_version: 1,
              action,
              request_id: crypto.randomUUID(),
              payload:
                action === 'admin_issues'
                  ? { limit: 20 }
                  : {
                      from: '2020-01-01T00:00:00Z',
                      to: '2040-01-01T00:00:00Z',
                    },
            }),
          });
          const body = await res.json();
          assert.equal(res.status, 200, action + ' ' + body.error?.code);
          assert.equal(
            action === 'admin_issues'
              ? body.data.items.length
              : body.data.total,
            action === 'admin_issues' ? 20 : 8000,
          );
          times.push(performance.now() - start);
        }
      }),
    );
    times.sort((a, b) => a - b);
    console.log(
      action,
      times.length,
      'validated HTTP responses, median/p95 ms',
      times[19].toFixed(1),
      times[37].toFixed(1),
    );
  }
} finally {
  await server.shutdown();
}

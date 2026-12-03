import { z } from 'zod';

import {
  actionContracts,
  createRequestSchema,
  resultSchema,
} from '../_shared/contracts/api.ts';

export const operations = [
  'feed_list',
  'vote_set',
  'admin_duplicate_decide',
  'feedback_create',
  'admin_feedback_decide',
  'admin_analytics',
  'admin_team_set',
  'admin_routing_set',
  'admin_routing_list',
  'notifications_list',
  'notification_read',
] as const;

const actions = [
  'me',
  'join_village',
  'profile_update',
  'admin_staff_list',
  'admin_membership_set',
  'upload_reserve',
  'report_create',
  'media_read',
  'my_reports',
  'my_report_get',
  'issue_get',
  'admin_issues',
  'admin_issue_get',
  'admin_review',
  'admin_assign',
  'admin_transition',
  'admin_resolve',
  'push_register',
  'push_unregister',
  'rewards_get',
  ...operations,
] as const;
export type Action = (typeof actions)[number];

const errors = {
  invalid_request: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  request_conflict: 409,
  last_admin: 409,
  invalid_transition: 409,
  stale_version: 409,
  invalid_media: 400,
  rate_limited: 429,
  unavailable: 503,
} as const;
type ErrorCode = keyof typeof errors;

const mutations = new Set<Action>([
  'admin_duplicate_decide',
  'vote_set',
  'join_village',
  'profile_update',
  'admin_membership_set',
  'upload_reserve',
  'report_create',
  'admin_review',
  'admin_assign',
  'admin_transition',
  'admin_resolve',
  'push_register',
  'push_unregister',
  'admin_team_set',
  'admin_routing_set',
  'notification_read',
  'feedback_create',
  'admin_feedback_decide',
]);

export type ReportStage =
  | 'authentication'
  | 'request-contract'
  | 'reservation-rpc'
  | 'resolution-media-prepare'
  | 'storage-download'
  | 'image-preflight'
  | 'wasm-decoder'
  | 'media-digest'
  | 'attachment-rpc'
  | 'response-contract';

export type ReportTrace = (stage: ReportStage) => void;

export interface ApiDependencies {
  origins: ReadonlySet<string>;
  verifyUser(token: string): Promise<string | null>;
  sign(value: string): Promise<string>;
  localDiagnostics?: boolean;
  run(input: ActionInput, trace: ReportTrace): Promise<unknown>;
}

export interface ActionInput {
  actor_id: string;
  action_name: Action;
  operation_id: string;
  input: Record<string, unknown>;
  payload_hash: string | null;
}

const envelope = z.object({ action: z.enum(actions) });
const requestIdSchema = z.object({ request_id: z.uuid() });
const maxBodyLength = 8192;

async function readBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Missing request body');

  const decoder = new TextDecoder('utf-8', { fatal: true });
  let length = 0;
  let value = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > maxBodyLength) throw new Error('Request too large');
      value += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(value + decoder.decode());
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

export function createApiHandler(deps: ApiDependencies) {
  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get('origin');
    const headers = new Headers({
      'cache-control': 'no-store',
      vary: 'Origin',
    });
    if (origin && deps.origins.has(origin)) {
      headers.set('access-control-allow-origin', origin);
      headers.set('access-control-allow-methods', 'POST, OPTIONS');
      headers.set(
        'access-control-allow-headers',
        'authorization, apikey, content-type, x-client-info',
      );
    }

    let requestId: string = crypto.randomUUID();
    let stage: ReportStage | undefined;
    const failure = (code: ErrorCode) => {
      if (deps.localDiagnostics && stage)
        headers.set('x-civic-report-stage', stage);
      return Response.json(
        {
          ok: false,
          request_id: requestId,
          error: {
            code,
            message_key: `errors.${code}`,
            retryable: code === 'unavailable' || code === 'rate_limited',
          },
        },
        { status: errors[code], headers },
      );
    };

    if (origin && !deps.origins.has(origin)) return failure('forbidden');
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }
    if (request.method !== 'POST') return failure('invalid_request');

    let body: unknown;
    try {
      body = await readBody(request);
    } catch {
      return failure('invalid_request');
    }
    const isReport = z
      .object({ action: z.enum(['report_create', 'admin_resolve']) })
      .safeParse(body).success;
    const trace: ReportTrace = (next) => {
      if (deps.localDiagnostics && isReport) stage = next;
    };
    trace('authentication');
    const id = requestIdSchema.safeParse(body);
    if (id.success) requestId = id.data.request_id;

    const token = /^Bearer ([^\s,]+)$/i.exec(
      request.headers.get('authorization') ?? '',
    )?.[1];
    if (!token) return failure('unauthenticated');

    try {
      const actor = await deps.verifyUser(token);
      if (!actor) return failure('unauthenticated');

      trace('request-contract');
      const selected = envelope.safeParse(body);
      if (!selected.success) return failure('invalid_request');
      const action = selected.data.action;
      const parsed = createRequestSchema(action).safeParse(body);
      if (!parsed.success) return failure('invalid_request');

      const input: Record<string, unknown> = { ...parsed.data.payload };
      const name = input.display_name;
      const code = input.enrollment_code;
      if (
        (typeof name === 'string' && Array.from(name).length > 100) ||
        (typeof code === 'string' && code.length > 256)
      ) {
        return failure('invalid_request');
      }
      if (typeof code === 'string') {
        input.enrollment_digest = `hmac-sha256:${await deps.sign(`enrollment:${code}`)}`;
        delete input.enrollment_code;
      }
      if (action === 'report_create' && Array.isArray(input.media_ids)) {
        input.media_ids = [...input.media_ids].sort();
      }
      const mutation = mutations.has(action);
      const result = await deps.run(
        {
          actor_id: actor,
          action_name: action,
          operation_id: requestId,
          input,
          payload_hash: mutation
            ? await deps.sign(`receipt:${JSON.stringify(input)}`)
            : null,
        },
        trace,
      );
      const problem = z.object({ error: z.string() }).safeParse(result);
      if (problem.success && Object.hasOwn(errors, problem.data.error)) {
        return failure(problem.data.error as ErrorCode);
      }

      trace('response-contract');
      const data = z.object({ data: z.unknown() }).parse(result).data;
      const response = resultSchema(actionContracts[action].data).parse({
        ok: true,
        request_id: requestId,
        data,
      });
      return Response.json(response, { headers });
    } catch {
      // Never return provider messages, SQL details, request payloads or tokens.
      return failure('unavailable');
    }
  };
}

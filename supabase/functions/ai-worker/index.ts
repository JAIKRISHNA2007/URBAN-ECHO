import type {
  AiWorkerDatabasePort,
  CompleteAiJobInput,
} from '../_shared/contracts/ports.ts';
import { addReviewFlags, permittedEvidence } from '../_shared/ai/evidence.ts';
import {
  geminiProvider,
  ProviderError,
  type TriageProvider,
} from '../_shared/ai/provider.ts';

// One invocation, one lease. The database owns atomic claim, retry scheduling and fencing.
export async function runOne(
  db: AiWorkerDatabasePort,
  makeProvider: () => TriageProvider,
) {
  const job = await db.claimAiJob();
  if (!job) return 'idle';
  const lease = { job_id: job.job_id, claim_token: job.claim_token };
  const start = performance.now();
  let completion: CompleteAiJobInput;
  try {
    if (!Number.isInteger(job.attempt) || job.attempt < 1 || job.attempt > 3)
      throw new RangeError('invalid_attempt');
    const input = await db.getAiInput(job.report_id);
    if (input.report_id !== job.report_id)
      throw new RangeError('input_mismatch');
    const evidence = permittedEvidence(input);
    if (!evidence.text && !evidence.image)
      throw new RangeError('insufficient_evidence');
    const provider = makeProvider();
    let result;
    try {
      result = await provider.classify(evidence);
    } catch (error) {
      if (!(error instanceof ProviderError) || error.code !== 'invalid_json')
        throw error;
      result = await provider.classify(evidence);
    }
    const textVector = evidence.text
      ? await provider.embed(evidence.text)
      : null;
    const imageVector = evidence.image
      ? await provider.embed(evidence.image)
      : null;
    completion = {
      ...lease,
      result: addReviewFlags(result, input.category),
      model_id: provider.classifyModel,
      embedding_model_id:
        textVector || imageVector ? provider.embedModel : null,
      text_vector: textVector,
      image_vector: imageVector,
      latency_ms: Math.round(performance.now() - start),
    };
  } catch (error) {
    const inputCodes = [
      'invalid_attempt',
      'input_mismatch',
      'insufficient_evidence',
      'invalid_input',
    ];
    const invalid =
      error instanceof RangeError && inputCodes.includes(error.message);
    const code =
      error instanceof ProviderError
        ? error.code
        : invalid
          ? error.message
          : 'worker_unavailable';
    const retryable =
      job.attempt < 3 &&
      (error instanceof ProviderError ? error.retryable : !invalid);
    await db.failAiJob({ ...lease, error_code: code, retryable });
    return 'failure_recorded';
  }
  // A lost acknowledgement might follow a successful commit. Do not issue a competing failure write.
  await db.completeAiJob(completion);
  return 'completed';
}

interface WorkerDependencies {
  authorizeInternal: (request: Request) => Promise<boolean>;
  enabled: () => boolean;
  database: AiWorkerDatabasePort;
  provider: () => TriageProvider;
}

// The backend-owned composition root must supply verified service auth and the real DB port.
export function createWorkerHandler(deps: WorkerDependencies) {
  return async (request: Request): Promise<Response> => {
    const reply = (status: number) =>
      new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
    if (request.method !== 'POST') return reply(405);
    try {
      if (!(await deps.authorizeInternal(request))) return reply(403);
      if (!deps.enabled()) return reply(204);
      await runOne(deps.database, deps.provider);
      return reply(204);
    } catch {
      return reply(503);
    }
  };
}

// Supply the two backend-owned adapters from the eventual Deno.serve entry point.
// Read secrets only after authorization, the enable check, and a successful claim.
export function configuredWorker(
  database: AiWorkerDatabasePort,
  authorizeInternal: WorkerDependencies['authorizeInternal'],
  env: (key: string) => string | undefined = (key) => Deno.env.get(key),
) {
  return createWorkerHandler({
    database,
    authorizeInternal,
    enabled: () => env('AI_ENABLED') === 'true',
    provider: () =>
      geminiProvider({
        apiKey: env('GEMINI_API_KEY') ?? '',
        classifyModel: env('GEMINI_CLASSIFY_MODEL') ?? '',
        embedModel: env('GEMINI_EMBED_MODEL') ?? '',
      }),
  });
}

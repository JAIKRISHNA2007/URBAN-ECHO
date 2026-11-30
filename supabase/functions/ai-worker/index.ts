import type {
  AiWorkerDatabasePort,
  CompleteAiJobInput,
} from '../_shared/contracts/ports.ts';
import {
  addReviewFlags,
  permittedEvidence,
  type SafeEvidence,
} from '../_shared/ai/evidence.ts';
import {
  type Classifier,
  type Embedder,
  ProviderError,
  type TriageProvider,
} from '../_shared/ai/provider.ts';

import { providerFactory } from '../_shared/ai/config.ts';

// Use at most two classification calls, including any failover or JSON repair.
export async function classifyForJob(
  provider: TriageProvider,
  evidence: SafeEvidence,
) {
  let classifier: Classifier = provider;
  try {
    return {
      result: await classifier.classify(evidence),
      model: classifier.classifyModel,
    };
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    if (error.code !== 'invalid_json') {
      if (
        !provider.fallback ||
        !(error.retryable || error.code === 'provider_config')
      )
        throw error;
      classifier = provider.fallback();
    }
  }
  return {
    result: await classifier.classify(evidence),
    model: classifier.classifyModel,
  };
}

async function optionalEmbedding(
  provider: Embedder,
  part: Parameters<Embedder['embed']>[0] | null,
) {
  if (!part || !provider.embedModel) return null;
  try {
    return await provider.embed(part);
  } catch (error) {
    if (error instanceof ProviderError) {
      console.warn(
        'embedding_skipped',
        typeof part === 'string' ? 'text' : 'image',
        error.code,
      );
      return null;
    }
    throw error;
  }
}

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
    const { result, model } = await classifyForJob(provider, evidence);
    const textVector = await optionalEmbedding(provider, evidence.text);
    const imageVector = await optionalEmbedding(provider, evidence.image);
    completion = {
      ...lease,
      result: addReviewFlags(result, input.category),
      model_id: model,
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
  canClaim?: () => boolean;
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
      if (deps.canClaim && !deps.canClaim()) return reply(503);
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
  transport: typeof fetch = fetch,
) {
  const providers = providerFactory(env, transport);
  return createWorkerHandler({
    database,
    authorizeInternal,
    enabled: () => env('AI_ENABLED') === 'true',
    provider: providers.forJob,
    canClaim: providers.canClaim,
  });
}

import {
  freeLimits,
  groqClassifier,
  groqModel,
  minimumGroqTokens,
} from './groq.ts';
import {
  geminiClassifier,
  geminiEmbedder,
  type TriageProvider,
} from './provider.ts';
import { ProviderError, RequestQuota } from './transport.ts';

type Environment = (key: string) => string | undefined;
function dailyBudget(value: string | undefined, max: number) {
  if (value === undefined) return max;
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > max)
    throw new ProviderError('provider_config');
  return limit;
}

// Construct once per handler. Each claim gets fresh provider configuration, while all
// requests in this warm instance share the same budgets. No secret is read on startup.
export function providerFactory(
  env: Environment,
  transport: typeof fetch = fetch,
) {
  let groqQuota: RequestQuota | undefined;
  const geminiQuota = new RequestQuota({ rpm: 10, rpd: 100 });
  const forJob = (): TriageProvider => {
    const fallback = env('AI_LLM_FALLBACK') ?? 'none';
    const embeddings = env('AI_EMBEDDING_PROVIDER') ?? 'none';
    if (
      !['none', 'gemini'].includes(fallback) ||
      !['none', 'gemini'].includes(embeddings) ||
      (env('GROQ_CLASSIFY_MODEL') ?? groqModel) !== groqModel
    )
      throw new ProviderError('provider_config');
    groqQuota ??= new RequestQuota({
      ...freeLimits,
      rpd: dailyBudget(env('GROQ_MAX_REQUESTS_PER_DAY'), freeLimits.rpd),
    });
    const classifier = groqClassifier(
      env('GROQ_API_KEY') ?? '',
      groqQuota,
      transport,
    );
    const embedModel =
      embeddings === 'gemini'
        ? (env('GEMINI_EMBED_MODEL') ?? 'gemini-embedding-2')
        : null;
    return {
      ...classifier,
      embedModel,
      fallback:
        fallback === 'gemini'
          ? () =>
              geminiClassifier(
                env('GEMINI_API_KEY') ?? '',
                env('GEMINI_CLASSIFY_MODEL') ?? '',
                transport,
                geminiQuota,
              )
          : undefined,
      async embed(part) {
        if (embedModel === null) return null;
        return await geminiEmbedder(
          env('GEMINI_API_KEY') ?? '',
          embedModel,
          transport,
          geminiQuota,
        ).embed(part);
      },
    };
  };
  function canClaim() {
    return (
      !groqQuota ||
      groqQuota.canReserve(minimumGroqTokens) ||
      (env('AI_LLM_FALLBACK') === 'gemini' && geminiQuota.canReserve(0))
    );
  }
  return { forJob, canClaim };
}

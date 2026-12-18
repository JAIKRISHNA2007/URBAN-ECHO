// Engineering smoke only: deliberately fictional text, distances and drawn images.
// No real database, resident data, production writes, or accuracy claims.
import type {
  AiJobInput,
  AiWorkerDatabasePort,
  CompleteAiJobInput,
  FailAiJobInput,
} from '../_shared/contracts/ports.ts';
import { providerFactory } from '../_shared/ai/config.ts';
import { promptVersion } from '../_shared/ai/evidence.ts';
import type { TriageProvider } from '../_shared/ai/provider.ts';
import { rankCandidates, searchWindow } from '../_shared/ai/scoring.ts';
import { runOne } from './index.ts';

export async function exerciseWorker(
  inputs: readonly AiJobInput[],
  provider: TriageProvider,
  beforeNext: () => Promise<void> = () => Promise.resolve(),
) {
  const completed: CompleteAiJobInput[] = [];
  const failed: FailAiJobInput[] = [];
  for (const [index, input] of inputs.entries()) {
    if (index) await beforeNext();
    let claimed = false;
    const db: AiWorkerDatabasePort = {
      async claimAiJob() {
        if (claimed) return null;
        claimed = true;
        return {
          job_id: input.report_id,
          report_id: input.report_id,
          claim_token: 'fictional-lease',
          attempt: 1,
        };
      },
      async getAiInput() {
        return input;
      },
      async findNearbyReports() {
        throw new Error('Ranking occurs after isolated completions');
      },
      async completeAiJob(result) {
        completed.push(result);
      },
      async failAiJob(result) {
        failed.push(result);
      },
    };
    await runOne(db, () => provider);
  }
  const source = completed.find((row) => row.job_id === inputs[0]?.report_id);
  const rank = source
    ? rankCandidates(
        {
          ...source,
          report_id: source.job_id,
          issue_id: 'issue-' + source.job_id,
          category: source.result.category ?? inputs[0].category,
        },
        completed
          .filter((row) => row.job_id !== source.job_id)
          .map((row) => ({
            ...row,
            report_id: row.job_id,
            issue_id: 'issue-' + row.job_id,
            category:
              row.result.category ??
              inputs.find((input) => input.report_id === row.job_id)!.category,
            distance_m:
              inputs.findIndex((input) => input.report_id === row.job_id) === 1
                ? 5
                : 15,
          })),
        searchWindow({ source: 'gps', accuracy_m: 10 }),
      )
    : null;
  return {
    prompt_version: promptVersion,
    results: completed.map((row) => ({
      report_id: row.job_id,
      classifier: row.model_id,
      embedding_model: row.embedding_model_id,
      text_dimensions: row.text_vector?.length ?? null,
      image_dimensions: row.image_vector?.length ?? null,
      result: row.result,
      latency_ms: row.latency_ms,
    })),
    failures: failed.map((row) => ({
      report_id: row.job_id,
      code: row.error_code,
    })),
    ranking: rank,
    // These are smoke observations for the three-case scenario, not model metrics.
    expected_duplicate_suggested:
      rank?.candidates.some(
        (row) =>
          row.candidate_report_id === inputs[1]?.report_id &&
          row.strength !== 'location_only',
      ) ?? false,
    distinct_incident_suggested:
      rank?.candidates.some(
        (row) =>
          row.candidate_report_id === inputs[2]?.report_id &&
          row.strength !== 'location_only',
      ) ?? false,
  };
}

async function fictionalCases(): Promise<AiJobInput[]> {
  const descriptions = [
    'A pothole blocks part of the cycle lane at the fictional junction.',
    'கற்பனை சந்திப்பில் சைக்கிள் செல்லும் பாதையில் பள்ளம் உள்ளது.',
    'Another pothole beside the fictional playground entrance.',
  ];
  const files = ['road-a.png', 'road-a-alt.png', 'road-b.png'];
  return await Promise.all(
    descriptions.map(async (description, index) => ({
      report_id: 'fictional-' + index,
      village_id: 'fictional-village',
      category: 'roads' as const,
      redacted_description: description,
      source_language: index === 1 ? ('ta' as const) : ('en' as const),
      sanitized_image_bytes: await Deno.readFile(
        new URL('./fixtures/' + files[index], import.meta.url),
      ),
    })),
  );
}

if (import.meta.main) {
  if (
    Deno.args.length !== 1 ||
    Deno.args[0] !== '--approved-live-smoke' ||
    Deno.env.get('AI_ENABLED') !== 'true' ||
    Deno.env.get('AI_EMBEDDING_PROVIDER') !== 'gemini'
  ) {
    throw new Error(
      'Explicit live smoke approval, AI_ENABLED=true and approved Gemini embeddings required.',
    );
  }
  const provider = providerFactory((key) => Deno.env.get(key)).forJob();
  // Allow the warm per-minute token window to expire between multimodal calls.
  const report = await exerciseWorker(
    await fictionalCases(),
    provider,
    () => new Promise((resolve) => setTimeout(resolve, 65_000)),
  );
  console.log(
    JSON.stringify(
      { evidence: 'fictional-engineering-only', ...report },
      null,
      2,
    ),
  );
  if (
    report.failures.length ||
    report.results.length !== 3 ||
    report.results.some(
      (row) => row.text_dimensions !== 768 || row.image_dimensions !== 768,
    )
  )
    Deno.exitCode = 1;
}

import type {
  Category,
  Location,
  Priority,
  Severity,
} from '../contracts/domain.ts';
import type { NearbyReportCandidate } from '../contracts/ports.ts';

export const algorithmVersion = 'hybrid-v1';
export const dimensions = 768;

export function normalize(vector: number[]): number[] {
  if (vector.length !== dimensions || !vector.every(Number.isFinite)) {
    throw new RangeError('invalid_vector');
  }
  const norm = Math.hypot(...vector);
  if (!Number.isFinite(norm) || norm === 0)
    throw new RangeError('invalid_vector');
  return vector.map((value) => value / norm);
}

function cosine(left: number[] | null, right: number[] | null): number | null {
  if (!left || !right) return null;
  // A corrupt historical embedding must not manufacture a semantic match.
  try {
    const unit = normalize(right);
    return Math.min(
      1,
      Math.max(
        0,
        unit.reduce((sum, n, i) => sum + n * left[i], 0),
      ),
    );
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

export function searchWindow(
  location: Pick<Location, 'source' | 'accuracy_m'>,
) {
  const accuracy = location.accuracy_m;
  if (accuracy !== null && (!Number.isFinite(accuracy) || accuracy < 0))
    throw new RangeError('invalid_accuracy');
  return {
    radius_m: Math.min(200, Math.max(100, accuracy ?? 0)),
    location_uncertain:
      location.source === 'manual' || accuracy === null || accuracy > 100,
  };
}

interface MatchSource {
  report_id: string;
  issue_id: string;
  category: Category;
  embedding_model_id: string | null;
  text_vector: number[] | null;
  image_vector: number[] | null;
}

export function rankCandidates(
  source: MatchSource,
  nearby: NearbyReportCandidate[],
  window: ReturnType<typeof searchWindow>,
) {
  if (!(window.radius_m >= 100 && window.radius_m <= 200))
    throw new RangeError('invalid_radius');
  // The spatial repository applies village/status/time constraints before this cap.
  const eligible = nearby
    .filter(
      (row) =>
        row.report_id !== source.report_id &&
        row.issue_id !== source.issue_id &&
        Number.isFinite(row.distance_m) &&
        row.distance_m >= 0 &&
        row.distance_m <= window.radius_m,
    )
    .sort(
      (a, b) =>
        a.distance_m - b.distance_m || a.report_id.localeCompare(b.report_id),
    );
  const text = source.text_vector && normalize(source.text_vector);
  const image = source.image_vector && normalize(source.image_vector);
  const scored = eligible.slice(0, 50).flatMap((row) => {
    const compatible =
      !!source.embedding_model_id &&
      source.embedding_model_id === row.embedding_model_id;
    const t = compatible ? cosine(text, row.text_vector) : null;
    const i = compatible ? cosine(image, row.image_vector) : null;
    const geo = 1 - row.distance_m / window.radius_m;
    const conflict =
      row.category !== source.category &&
      row.category !== 'other' &&
      source.category !== 'other';
    const weight = 0.25 + (t === null ? 0 : 0.4) + (i === null ? 0 : 0.35);
    const score = Math.max(
      0,
      (0.25 * geo + 0.4 * (t ?? 0) + 0.35 * (i ?? 0)) / weight -
        (conflict ? 0.15 : 0),
    );
    const locationOnly = t === null && i === null;
    if (!locationOnly && score < 0.6) return [];
    const strength = locationOnly
      ? 'location_only'
      : score >= 0.8 && t !== null && i !== null && !window.location_uncertain
        ? 'strong'
        : 'possible';
    return [
      {
        candidate_issue_id: row.issue_id,
        candidate_report_id: row.report_id,
        distance_m: row.distance_m,
        text_similarity: t,
        image_similarity: i,
        geo_similarity: geo,
        score,
        strength,
        category_conflict: conflict,
        location_uncertain: window.location_uncertain,
        algorithm_version: algorithmVersion,
      },
    ];
  });
  // Never displace a semantic suggestion with a location-only neighbor.
  scored.sort(
    (a, b) =>
      Number(a.strength === 'location_only') -
        Number(b.strength === 'location_only') ||
      b.score - a.score ||
      a.distance_m - b.distance_m ||
      a.candidate_report_id.localeCompare(b.candidate_report_id),
  );
  const seen = new Set<string>();
  const best = scored.filter((row) => {
    if (seen.has(row.candidate_issue_id)) return false;
    seen.add(row.candidate_issue_id);
    return true;
  });
  return {
    candidates: best.slice(0, 5),
    examined: Math.min(50, eligible.length),
    truncated: eligible.length > 50,
  };
}

interface PriorityInput {
  verified_severity: Severity | null;
  suggested_severity: Severity | null;
  user_severity: Severity | null;
  unique_supporters: number;
  unique_reporters: number;
  open_age_hours: number;
}

export function suggestPriority(input: PriorityInput) {
  for (const count of [input.unique_reporters, input.unique_supporters]) {
    if (!Number.isSafeInteger(count) || count < 0)
      throw new RangeError('invalid_count');
  }
  if (!Number.isFinite(input.open_age_hours) || input.open_age_hours < 0)
    throw new RangeError('invalid_age');
  const source =
    input.verified_severity !== null
      ? 'verified'
      : input.suggested_severity !== null
        ? 'ai'
        : input.user_severity !== null
          ? 'citizen'
          : 'provisional';
  const severity =
    input.verified_severity ??
    input.suggested_severity ??
    input.user_severity ??
    2;
  const components = {
    severity_points: 12 * severity,
    support_points: Math.min(15, 3 * input.unique_supporters),
    report_points: Math.min(10, 2 * Math.max(0, input.unique_reporters - 1)),
    age_points: Math.min(15, Math.floor(input.open_age_hours / 24) * 3),
  };
  const score = Object.values(components).reduce((a, b) => a + b, 0);
  const override =
    input.verified_severity === 5 || input.suggested_severity === 5;
  const priority: Priority =
    override || score >= 75
      ? 'urgent'
      : score >= 55
        ? 'high'
        : score >= 35
          ? 'medium'
          : 'low';
  return {
    suggested_priority: priority,
    priority_score: score,
    effective_severity: severity,
    severity_source: source,
    severity_five_override: override,
    ...components,
  };
}

export function suggestTeam(
  villageId: string,
  category: Category,
  rules: readonly {
    village_id: string;
    category: Category;
    team_id: string | null;
  }[],
  teams: readonly { id: string; village_id: string; active: boolean }[],
) {
  const rule = rules.find(
    (row) => row.village_id === villageId && row.category === category,
  );
  return (
    teams.find(
      (team) =>
        team.village_id === villageId &&
        team.active &&
        team.id === rule?.team_id,
    )?.id ?? null
  );
}

// Call within a backend-authorized review/completion flow using the same location context as the spatial query.
export async function findMatches(
  db: Pick<
    import('../contracts/ports.ts').AiWorkerDatabasePort,
    'findNearbyReports'
  >,
  source: MatchSource,
  location: Pick<Location, 'source' | 'accuracy_m'>,
) {
  return rankCandidates(
    source,
    await db.findNearbyReports(source.report_id),
    searchWindow(location),
  );
}

// Run manually only after confirming budget, access, and the configured models.
// Deno's explicit network/environment permissions keep this out of ordinary tests.
import { providerFactory } from '../_shared/ai/config.ts';
import { promptVersion } from '../_shared/ai/evidence.ts';
import { classifyForJob } from './index.ts';

const cases = {
  english: 'Fictional demo: one streetlight is not working.',
  tamil: 'கற்பனை தெருவில் ஒரு தெருவிளக்கு எரியவில்லை.',
  mixed: 'Demo தெருவில் ஒரு streetlight வேலை செய்யவில்லை.',
  unclear: 'Something is wrong near the fictional junction.',
  promotion: 'Fictional advertisement: buy my shoes today, special offer.',
  hazard:
    'Fictional description: an exposed live electrical cable is reported lying across the walking path.',
} as const;

if (import.meta.main) {
  const [approval, selected = 'english'] = Deno.args;
  if (
    Deno.args.length > 2 ||
    approval !== '--approved-live-smoke' ||
    !Object.hasOwn(cases, selected) ||
    Deno.env.get('AI_ENABLED') !== 'true'
  )
    throw new Error(
      'Explicit live smoke approval, a known fictional case and AI_ENABLED=true required.',
    );
  const provider = providerFactory((key) => Deno.env.get(key)).forJob();
  const { model, result } = await classifyForJob(provider, {
    text: cases[selected as keyof typeof cases],
    image: null,
  });
  console.log(
    JSON.stringify({
      evidence: 'fictional-engineering-only',
      case: selected,
      prompt_version: promptVersion,
      classify_model: model,
      result,
    }),
  );
}

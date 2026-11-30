// Run manually only after confirming budget, access, and the configured models.
// Deno's explicit network/environment permissions keep this out of ordinary test runs.
import { providerFactory } from '../_shared/ai/config.ts';
import { classifyForJob } from './index.ts';

if (import.meta.main) {
  if (
    Deno.args.length !== 1 ||
    Deno.args[0] !== '--approved-live-smoke' ||
    Deno.env.get('AI_ENABLED') !== 'true'
  )
    throw new Error(
      'Explicit live smoke approval and AI_ENABLED=true required.',
    );
  const provider = providerFactory((key) => Deno.env.get(key)).forJob();
  const { model } = await classifyForJob(provider, {
    text: 'Fictional demo: the streetlight has gone dark.',
    image: null,
  });
  console.log(JSON.stringify({ classify_model: model }));
}

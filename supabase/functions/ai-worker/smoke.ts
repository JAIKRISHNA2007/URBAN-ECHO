// Run manually only after confirming budget, access, and the configured models.
// Deno's explicit network/environment permissions keep this out of ordinary test runs.
import { geminiProvider } from '../_shared/ai/provider.ts';

if (import.meta.main) {
  if (
    Deno.args.length !== 1 ||
    Deno.args[0] !== '--approved-live-smoke' ||
    Deno.env.get('AI_ENABLED') !== 'true'
  )
    throw new Error(
      'Explicit live smoke approval and AI_ENABLED=true required.',
    );
  const provider = geminiProvider({
    apiKey: Deno.env.get('GEMINI_API_KEY') ?? '',
    classifyModel: Deno.env.get('GEMINI_CLASSIFY_MODEL') ?? '',
    embedModel: Deno.env.get('GEMINI_EMBED_MODEL') ?? '',
  });
  const text = 'Fictional demo: the streetlight has gone dark.';
  await provider.classify({ text, image: null });
  const vector = await provider.embed(text);
  if (!vector) throw new Error('Missing text embedding.');
  console.log(
    JSON.stringify({
      classify_model: provider.classifyModel,
      embedding_model: provider.embedModel,
      dimensions: vector.length,
    }),
  );
}

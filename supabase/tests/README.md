# Stage 1 database tests

From the repository root, install the pinned dependencies and start the local
Supabase stack with Docker running.

```sh
npm ci
npm run supabase -- start
npm run supabase -- test db
```

To apply edited migrations from an empty application database, run
`npm run supabase -- db reset --local` against your disposable local stack.
The local seed adds two fictional villages with teams and 24/168-hour demo
routing rules. It leaves enrollment disabled and creates zero sign-in accounts.

The pgTAP suite creates passwordless Auth row references and domain fixtures in
a transaction that rolls back. It tests browser grants and notification RLS by
setting the database role and simulated user ID. It also checks village-scoped
relationships, private bucket settings, immutable references, duplicate
candidates, and uniqueness. Real sign-in integration tests should provision
fictional users through the local Auth Admin API.

The next backend stage will test the authenticated API, signed Storage flows,
and concurrent workflow transactions against the full Supabase stack.

## Hosted Storage prerequisite

The access migration checks that `storage.objects` has RLS enabled and no
permissive policies before creating the private `issue-media` bucket. It
does not create policies on Supabase's managed table. Keep any future
permissive Storage policies explicitly scoped to their own buckets and
review them for effects on `issue-media`.

The Edge API must check the verified user, active village membership,
ownership or assigned role, and the reserved object path before issuing a
signed URL or upload token. Use the server Storage client for signing and
leave upload overwrites disabled. Signed links are bearer capabilities
until expiration. Full-stack tests need to exercise signed uploads and
downloads and rejection of cross-village requests.

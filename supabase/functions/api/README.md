# Authenticated API Edge Function

This function implements the existing v1 actions `me`, `join_village`,
`profile_update`, `admin_staff_list`, and `admin_membership_set`. It uses
Supabase Auth to verify the bearer token and requires a non-anonymous account
that Supabase has marked confirmed. When Confirm email is off, Supabase
auto-confirms password signups and returns a session immediately. In this
controlled demo configuration, email ownership is unverified. The database resolves current
membership and role from its own rows and checks the target village inside the
transaction. A staff or admin role in user metadata has no effect.

## Local configuration

Use an isolated local Supabase stack with the repository migrations applied.
Serve the function locally using the CLI and an ignored Edge environment file:

```sh
npm run supabase -- functions serve api --env-file supabase/functions/.env.local
```

Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and
`SUPABASE_SERVICE_ROLE_KEY` in the Edge runtime. Set these locally only if
using a standalone runtime. Configure the following custom settings:

- `CIVIC_ALLOWED_ORIGINS` is a comma-separated list of exact browser origins,
  such as `http://127.0.0.1:5173`. Use the approved HTTPS origins in staging
  and pilot environments.
- `CIVIC_AUTH_HMAC_SECRET` is the base64 or base64url encoding of at least 32
  cryptographically random bytes. The implementation uses the UTF-8 bytes of
  the encoded string as the HMAC key. Store it as an Edge secret and keep it
  stable across restarts. Rotate enrollment codes together with any key
  rotation. Rotation also changes mutation fingerprints for existing receipts.

The browser uses the existing `VITE_SUPABASE_URL`,
`VITE_SUPABASE_PUBLISHABLE_KEY`, and `VITE_DATA_MODE=live`. It receives no Edge
secret. In the citizen-owned UI, instantiate `createSupabaseAuthPort` with the
same browser Supabase client used by the live API, keep it stable across renders,
subscribe to its snapshot, and dispose it on teardown. Keep each mutation's
request UUID for retries. A successful `me` with a null role indicates pending
membership. A missing `currentUser` on a signed-in snapshot indicates that
`me` has not returned usable data. The existing shared API client surfaces
non-2xx responses as a generic gateway error. The Edge response already carries
the v1 error envelope for an adapter update coordinated with the frontend owner.

## Controlled demo and production

The local config sets `auth.email.enable_confirmations = false`. To use the
same behavior on an approved hosted demo, turn off **Confirm email** under
**Authentication → Sign In / Providers → Email**. The adapter expects
`signUp` to return a session. If it does not, registration fails with the
generic sign-up error. After successful signup, the browser can enroll
immediately. Later sign-ins still require the password.

Before production, restore email confirmation, configure confirmation
redirects and SMTP, and wire the confirmation-pending state into the
registration UI and adapter. Independently verify or re-enroll demo
accounts before carrying them into production, since Supabase has already
marked them confirmed without verifying email ownership.

## Owner actions before a future approved rollout

1. In Supabase Auth settings, enable email/password and choose the confirmation
   policy for the environment as described above. Set the Site URL and review
   signup abuse protections appropriate to that environment.
2. Use a controlled server-side setup to create the approved villages and first
   admin memberships for approved Auth user IDs whose identities were checked independently. Keep enrollment closed until the
   pilot owner authorizes it. The first admin cannot be bootstrapped through a
   browser action.
3. Generate a strong random enrollment code per approved village and share it
   privately with approved residents. In a trusted process using the Edge secret,
   compute HMAC-SHA-256 over UTF-8 `enrollment:` followed by the trimmed,
   case-sensitive code. Store only `hmac-sha256:` plus the lowercase hex digest
   in `villages.enrollment_code_hash`. Values without this format are disabled.
4. After migration and Edge deployment are approved separately, test signup,
   immediate session creation, password login, enrollment, protected actions, and sign-out with
   fictional users on an isolated stack. Confirm the browser sends a user JWT
   alongside its publishable API key.

The database caps enrollment attempts at five per account per 15 minutes.
Profile and membership writes are capped at 60 per account per 15 minutes.
Profile changes, enrollment and role changes store an audit event and an
idempotency receipt on success. The log does not contain raw codes or profile
content.

### Verify the controlled demo configuration

Keep the Email provider and signup enabled for the approved demo window.
Keep Confirm email, anonymous sign-ins, and manual linking disabled for
this demo. The browser should receive a session directly from password
signup and use its JWT to call `me`. Signing out and signing back in should
require the password. The Edge verifier accepts Supabase's auto-confirmed
account state. Roles still come from active village membership.

For local development, the repository config uses
`http://127.0.0.1:5173` as both the frontend URL and its origin.
For a hosted demo, use the actual frontend page URL in Auth URL
Configuration and its exact browser origin in `CIVIC_ALLOWED_ORIGINS`.
Wait until the hosted URL is confirmed before setting it.

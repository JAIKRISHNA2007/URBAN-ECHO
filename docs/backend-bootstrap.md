# Backend checkpoint and bootstrap procedure

## Stage 3 live verification

CIVIC CONNECT project reference is `ryhkgewtloifyohswxhk`. The hosted `api`
function is version 2 with JWT verification enabled. The Cloud terminal
verified signup with an immediate session, password login, rejection of an
incorrect password, and logout. Calls to `me` returned HTTP 200 with the
expected user ID before and after re-login. The account had a null role and
village. Both `admin_staff_list` and a self-promotion attempt via
`admin_membership_set` returned HTTP 403.

Email ownership was unverified because this college demo uses automatic
confirmation. Independently verify administrator identity and ownership of
the intended Auth account before assigning a role. Restore email confirmation
for production and independently verify or re-enroll existing demo accounts.

Browser integration remains pending. Cloud Chromium rejected HTTPS for
Supabase Auth and Edge with `ERR_CERT_AUTHORITY_INVALID` before CORS could
complete. The Cloud terminal received HTTP 204 for the equivalent approved
preflight and completed live Auth over verified HTTPS. Retest from a browser
that trusts the environment's approved certificate chain. Keep TLS
verification and browser security checks enabled.

## Information required after separate bootstrap approval

- Village code, unique and stable, plus the display names in English and Tamil.
- Representative center latitude and longitude in decimal degrees. A village
  boundary may be supplied later as approved SRID 4326 MultiPolygon geometry.
- Administrator's existing Supabase Auth UUID, display name, and preferred
  language (`en` or `ta`). The project owner should independently confirm the
  intended person's identity, approval for Panchayat admin access, and control
  of the account. The operator can cross-check the UUID in Authentication →
  Users. Account credentials and enrollment codes stay out of the runbook.

If the intended account does not yet exist, prepare it in Supabase Auth only
under separate approval. Never promote the temporary smoke-test identity.

## Reviewed SQL template

**Draft for approval.** Only an authorized database operator should run this
in the SQL Editor for project `ryhkgewtloifyohswxhk` after replacing the input
placeholders and reviewing the generated statement. Run the entire transaction
together. The placeholders are intentionally invalid. This one-time script
requires an empty village table, a new profile, and an existing non-anonymous
Auth account that Supabase has marked confirmed. The timestamp is a technical
account check. The operator's independent identity check remains required.
The transaction fails if the administrator already has a membership or profile.

```sql
begin;

do $bootstrap$
declare
  village_code text := '<VILLAGE_CODE>';
  village_name_en text := '<VILLAGE_NAME_EN>';
  village_name_ta text := '<VILLAGE_NAME_TA>';
  latitude double precision := null;  -- Replace with the approved center latitude.
  longitude double precision := null; -- Replace with the approved center longitude.
  admin_id uuid := null;              -- Replace with the approved Auth UUID.
  admin_name text := '<ADMIN_DISPLAY_NAME>';
  admin_language text := 'en';        -- Use en or ta.
  new_village_id uuid;
begin
  if latitude is null or longitude is null or admin_id is null
    or admin_language not in ('en', 'ta')
    or exists (
      select 1 from unnest(array[
        village_code, village_name_en, village_name_ta, admin_name
      ]) as input(value)
      where value is null or btrim(value) = '' or value like '<%>'
    ) then
    raise exception 'Replace all bootstrap placeholders with approved inputs';
  end if;

  lock table public.villages in share row exclusive mode;
  if exists (select 1 from public.villages) then
    raise exception 'First-village bootstrap requires an empty village table';
  end if;

  if not exists (
    select 1 from auth.users
    where id = admin_id and email_confirmed_at is not null
      and is_anonymous is false and deleted_at is null
  ) then
    raise exception 'Administrator Auth account does not meet bootstrap prerequisites';
  end if;

  if exists (select 1 from public.memberships where user_id = admin_id)
    or exists (select 1 from public.profiles where user_id = admin_id) then
    raise exception 'Administrator already has application data';
  end if;

  insert into public.villages (
    code, name_en, name_ta, center_lat, center_lng, enrollment_code_hash
  )
  values (
    btrim(village_code), btrim(village_name_en), btrim(village_name_ta),
    latitude, longitude, 'disabled'
  )
  returning id into new_village_id;

  insert into public.profiles (user_id, display_name, preferred_language)
  values (admin_id, btrim(admin_name), admin_language);

  insert into public.memberships (village_id, user_id, role, active)
  values (new_village_id, admin_id, 'admin', true);
end;
$bootstrap$;

commit;
```

Verify the village code and disabled enrollment marker, the profile UUID, and
exactly one active admin linked to the intended village. After the administrator
signs in, `me` should return the expected UUID, village and `admin` role.

## Somangalam bootstrap result

On 28 November 2026, the approved transaction created exactly one active
village in CIVIC CONNECT. Somangalam (சோமங்கலம்) uses code `LGD224108` and
reference coordinates `12.94829, 80.03415`. The boundary is unset, and
public enrollment remains disabled. One profile with display name `Admin`
and language `en` was created. The only membership is active and has the
`admin` role scoped to Somangalam. No Auth account was created by the
transaction.

Post-bootstrap checks confirmed RLS on all 19 application tables and the
private quota table, a private evidence bucket, no direct browser writes,
and a service-only Auth RPC. The only direct authenticated table read is
notifications, still subject to its existing RLS policy.

### Administrator sign-in verification

The administrator confirmed all seven live checks passed using the pinned
Colab notebook at `1bc95809a1e0ace5a9c0a812e47df32aedcfe4ec`. Stage 4
administrator acceptance is complete, including direct table denial and logout.

#### Browser-only check

1. Open the [administrator notebook](../scripts/verify-somangalam-admin.ipynb)
   at the reviewed commit in Google Colab. The pinned link uses
   `https://colab.research.google.com/github/JAIKRISHNA2007/URBAN-ECHO/blob/<full-commit-sha>/scripts/verify-somangalam-admin.ipynb`.
   Use your own browser and a fresh, private CPU runtime. Google operates the
   runtime and processes credentials in memory. Keep Drive, sharing and AI
   assistants disconnected. The notebook needs no installs or repository access.
2. In [Supabase API Keys](https://supabase.com/dashboard/project/ryhkgewtloifyohswxhk/settings/api-keys),
   locate the project's publishable key. Run the one code cell once.
   Use only its masked prompts for the `sb_publishable_` key, administrator
   email and application password. Stop if the prompt is unmasked.
3. Wait for logout. Return only the fixed PASS or FAIL lines. Keep credentials,
   notebook contents, screenshots, network traces and session data private.
   Select **Runtime → Disconnect and delete runtime**. If logout fails or was
   interrupted after sign-in, review the session in Auth before another attempt.
4. Require all seven PASS lines and zero FAIL lines. An unexpected directory
   requires reconciliation with the approved roster. The notebook checks the
   live backend from its runtime. Browser-origin CORS and dashboard acceptance
   have separate evidence.

The cell uses the Jupyter kernel's masked input channel, a fixed project host,
certificate and hostname verification, and no redirects or automatic retries.
It keeps the access token in function scope and discards the refresh token.
It attempts local-scope logout even after a failed read. HTTP 204 confirms
logout for this session. An issued JWT can remain valid until its expiry.
Offline regression command: `python3 -B tests/integration/test_admin_notebook.py`.

#### Equivalent private terminal check

The administrator can also run `bash scripts/verify-somangalam-admin.sh` from
an existing trusted Bash terminal with the repository dependencies installed.

1. Use a trusted terminal with working TLS and the repository's pinned
   Supabase client. Cloud Chromium's certificate trust issue remains pending.
   Use the project's browser publishable key and the designated
   administrator's existing email/password account.
2. Have the administrator enter credentials through a private prompt with
   password echo disabled. Keep credentials and session data in process memory.
   Disable shell tracing and SDK debug logging. Keep credentials out of
   command arguments, environment files, transcripts, and chat. Use a
   non-persistent Supabase client and the returned session JWT only inside
   the process. The administrator should run the credential-entry step
   themselves.
3. Sign in via `signInWithPassword`. Invoke `api` twice using the authenticated
   client, first with action `me` and then `admin_staff_list`. Send
   `api_version: 1`, a fresh UUID request ID, and an empty payload for each.
   Verify HTTP 200 for both. Compare the returned user ID with the locally
   authenticated session user in memory. Expect `me` to show `Admin`, `en`,
   Somangalam and the `admin` role. Expect the directory to contain only the
   current Somangalam admin and no teams at bootstrap. Report only statuses
   and pass/fail checks.
4. Check `my_reports` and `admin_issues` with a one-item page limit. Require
   successful v1 envelopes with matching request IDs and valid pagination.
   A direct one-row `memberships` query must return HTTP 403, PostgreSQL
   code `42501` and no data. An empty successful response fails this check.
5. Sign out the test session locally and verify the client session is empty.
   Stop on any failure. Do not repeat login attempts automatically.

## Enrollment and isolation test plan

Keep the personal administrator check separate from fictional enrollment tests.

### Preferred isolated test

Run the SQL suites in a disposable Cloud PostgreSQL 17 instance with the three
reviewed migrations, the local seed, and Supabase-compatible roles. Where a full
isolated Supabase runtime is available, run the same checks end to end with its
Auth and Edge services. Use only locally generated credentials and digests.
A database fixture can verify RPC grants, transactions and isolation. The
full runtime is needed to verify the complete JWT-to-Edge flow for these roles.

Use two fictional villages A and B. Keep both closed initially, then configure
a temporary digest for A alone. Use four disposable identities: village A admin,
village A staff, one unenrolled user who becomes a village A resident, and one
village B resident. Use the A admin to deactivate the A resident after the
enrollment and replay checks. There is no need to use the real administrator
or Somangalam as a fixture. After verification, sign out the fixture sessions
and discard the isolated stack so its audit rows and request receipts are
removed along with the rest of the disposable database.

### Hosted fallback only after separate approval

If the full runtime cannot be tested in Cloud, use a separately approved
non-production environment. Approve its exact project reference, the two
fictional village rows, four disposable Auth users, their profiles and
memberships, and the temporary village A digest before creating anything.
An authorized operator provisions only the required memberships. During the
test, clients use a publishable key and their own JWTs. Keep privileged
credentials server-side and deliver the raw code privately.

A hosted test can create persistent profiles, audit rows and request receipts.
Enabling a digest also makes enrollment possible for anyone who acquires its
code. Keep the test window short, sign out the fixture users, revoke test
sessions, and restore the disabled digest before reviewing the records.
Prefer retiring the disposable environment so append-only audit history and
foreign-key dependencies are resolved together. If the environment must
remain, agree on an operator-owned cleanup and retention plan first. Check
for dependent rows before deleting Auth users. Do not change Somangalam's
enrollment or memberships to run this test.

| Test                                                                                        | Expected result                                                                                                                      |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Submit a code against the disabled village                                                  | Enrollment is denied and no membership is created.                                                                                   |
| Enable a strong code for one approved test village using the documented HMAC digest process | A new user can enroll only as a resident of that village. Replaying the same request ID produces one membership and one audit event. |
| Attempt invalid enrollment repeatedly                                                       | The first five bad attempts are denied and the sixth is rate-limited.                                                                |
| Use a resident session to call admin actions or invoke the service RPC directly             | Access is denied. No role or membership changes.                                                                                     |
| Use a staff session to call admin-only membership actions                                   | HTTP 403. Staff status comes from active membership.                                                                                 |
| Use a village A admin to update a member of village B                                       | Target is inaccessible. Village B records remain outside village A's staff list.                                                     |
| Deactivate a member and replay an earlier write                                             | The write is denied and `me` has no active village or role. Demoting the last active admin is also denied.                           |

Hosted role testing remains pending. Signed image uploads and downloads also
remain pending until the evidence API is implemented. The private bucket and
database permissions have been verified, but no end-to-end signed image
transfer has been verified.

## Proposed GitHub checkpoint

Branch `feature/backend`. Proposed message:
`feat(backend): establish civic schema and village-scoped authentication`.

- Stage 1 and 2: 19 domain tables, village-scoped constraints, RLS,
  private evidence storage and notification publication. Preserve the deployed
  migration filenames and their SQL checksums. Include local seed and tests.
- Stage 3: service-only Auth transactions, email/password session adapter,
  admin role controls, quota, audit receipts, and the deployed Edge structure.
  Include the explicit contract import fix and test coverage.
- Include the bootstrap runbook and masked administrator verifier. Exclude Cloud scratch harnesses, secret
  values, environment files, test account identifiers, tokens, and generated
  test artifacts. Review staging explicitly before any separately approved
  commit or push.

#!/usr/bin/env bash
set +x
set -euo pipefail
if [[ ! -t 0 || ! -t 2 ]]; then
  printf '%s\n' 'Use a private interactive terminal with password echo disabled.' >&2
  exit 1
fi

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if [[ "$(git branch --show-current)" != feature/backend ]]; then
  printf '%s\n' 'Run this check from feature/backend.' >&2
  exit 1
fi

IFS= read -r -p 'Supabase publishable key: ' civic_public_key
[[ "$civic_public_key" == sb_publishable_* ]] || exit 1
IFS= read -r -p 'Administrator email: ' civic_email
IFS= read -rs -p 'Administrator password: ' civic_password
printf '\n' >&2
[[ -n "$civic_email" && -n "$civic_password" ]] || exit 1

printf '%s\n' "$civic_public_key" "$civic_email" "$civic_password" |
  node --input-type=module -e '
import { createClient } from "@supabase/supabase-js";
import { text } from "node:stream/consumers";

const [key, email, password] = (await text(process.stdin)).split("\n");
const client = createClient("https://ryhkgewtloifyohswxhk.supabase.co", key, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

let step = "Password sign-in";
let signedIn = false;
function check(ok) {
  if (!ok) throw new Error();
  console.log("PASS " + step);
}
async function action(name, payload = {}) {
  const id = crypto.randomUUID();
  const { data, error, response } = await client.functions.invoke("api", {
    body: { api_version: 1, request_id: id, action: name, payload },
  });
  if (error || response?.status !== 200 || data?.ok !== true || data.request_id !== id) {
    throw new Error();
  }
  return data.data;
}

try {
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  signedIn = Boolean(data.session);
  check(!error && signedIn && data.user?.id);
  const userId = data.user.id;

  step = "me returned the Somangalam administrator";
  const me = await action("me");
  check(me.user_id === userId && me.display_name === "Admin" &&
    me.language === "en" && me.village_name === "Somangalam" &&
    me.role === "admin" && typeof me.village_id === "string");

  step = "admin_staff_list returned only the bootstrap membership";
  const directory = await action("admin_staff_list");
  check(directory.items?.length === 1 && directory.items[0].user_id === userId &&
    directory.items[0].display_name === "Admin" &&
    directory.items[0].role === "admin" && directory.items[0].active === true &&
    directory.teams?.length === 0);

  for (const name of ["my_reports", "admin_issues"]) {
    step = name + " returned an authorized Stage 4 page";
    const page = await action(name, { limit: 1 });
    check(Array.isArray(page.items) && page.items.length <= 1 &&
      (page.next_cursor === null || typeof page.next_cursor === "string"));
  }

  step = "direct application table read was denied";
  const direct = await client.from("memberships").select("user_id").limit(1);
  check(direct.status === 403 && direct.error?.code === "42501" && direct.data === null);
} catch {
  console.log("FAIL " + step);
  process.exitCode = 1;
} finally {
  if (signedIn) {
    step = "logout cleared the in-memory session";
    try {
      const { error } = await client.auth.signOut({ scope: "local" });
      const session = await client.auth.getSession();
      check(!error && !session.error && session.data.session === null);
    } catch {
      console.log("FAIL " + step);
      process.exitCode = 1;
    }
  }
}
'

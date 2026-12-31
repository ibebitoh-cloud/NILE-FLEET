import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { checkPassword } from './passwordPolicy';
import { supabasePublishableKey, supabaseUrl } from './supabaseClient';

export type ChangePasswordError = 'WRONG_CURRENT' | 'WEAK' | 'SAME' | 'RATE_LIMIT' | 'NO_SESSION' | 'FAILED';

/**
 * Changes the signed-in user's own password after proving they know the current
 * one, then signs the account out on every other device.
 */
export async function changeOwnPassword(client: SupabaseClient, current: string, next: string):
  Promise<{ ok: true; othersSignedOut: boolean } | { ok: false; error: ChangePasswordError; detail?: string }> {
  const { data } = await client.auth.getUser();
  const email = data.user?.email;
  if (!email) return { ok: false, error: 'NO_SESSION' };
  if (checkPassword(next, email).length) return { ok: false, error: 'WEAK' };
  if (current === next) return { ok: false, error: 'SAME' };

  // Check the current password on a throwaway client, so the app's own session
  // is not replaced and its sign-in listeners do not fire.
  const probe = createClient(supabaseUrl, supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'nf-password-check' },
  });
  const check = await probe.auth.signInWithPassword({ email, password: current });
  if (check.error) {
    if (check.error.status === 429) return { ok: false, error: 'RATE_LIMIT' };
    if (check.error.code === 'invalid_credentials') return { ok: false, error: 'WRONG_CURRENT' };
    return { ok: false, error: 'FAILED', detail: check.error.message };
  }

  const { error } = await client.auth.updateUser({ password: next, current_password: current });
  if (error) {
    await probe.auth.signOut({ scope: 'local' });
    if (error.status === 429) return { ok: false, error: 'RATE_LIMIT' };
    if (error.code === 'same_password') return { ok: false, error: 'SAME' };
    if (error.code === 'weak_password') return { ok: false, error: 'WEAK', detail: error.message };
    return { ok: false, error: 'FAILED', detail: error.message };
  }
  const others = await client.auth.signOut({ scope: 'others' });
  return { ok: true, othersSignedOut: !others.error };
}

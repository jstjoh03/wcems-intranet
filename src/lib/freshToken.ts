import { supabase } from '@/lib/supabase'

/* A long-open tab can hold an EXPIRED access token — background-tab
   timer throttling stalls supabase-js's auto-refresh, and raw fetches
   to edge functions don't refresh anything, so cert-import answered
   "unauthorized" to an admin (Justin, 2026-11-17). Refresh when the
   token is stale, and let callers retry once on a 401 with force. */
export async function freshToken(force = false): Promise<string> {
  if (!force) {
    const { data } = await supabase.auth.getSession()
    const s = data.session
    if (s?.access_token && (s.expires_at ?? 0) * 1000 - Date.now() > 60_000) {
      return s.access_token
    }
  }
  const { data: r, error } = await supabase.auth.refreshSession()
  if (error || !r.session) throw new Error('Session expired — reload the page and sign in again.')
  return r.session.access_token
}

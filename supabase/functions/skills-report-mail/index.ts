// skills-report-mail — email the protocol-skills completion report to
// every supervisor, from education@wallercountyems.com via Graph
// app-only Mail.Send (same creds as cert-notify).
//
// POST { subject, html, pdfBase64?, filename? }
//
// Recipients are ALWAYS resolved server-side: active app_users with
// role='supervisor', plus a copy to the caller — the client supplies
// content only, so this endpoint can never be aimed at an arbitrary
// mailbox. Auth: a signed-in admin's / clinical editor's / Skills-Day
// evaluator's JWT. Deploy verify_jwt:false (we check the JWT ourselves
// so a demo account's 'admin-shaped' token is still refused: demo is
// not role 'admin').

// @ts-expect-error resolved by Edge Runtime
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// @ts-expect-error Deno global
const env = Deno.env

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey',
  'Access-Control-Allow-Methods': 'POST',
}

const SENDER = 'education@wallercountyems.com'
const MAX_PDF_BYTES = 6 * 1024 * 1024

async function graphToken(): Promise<string> {
  const body = new URLSearchParams({
    client_id: env.get('LIFECYCLE_CLIENT_ID')!,
    client_secret: env.get('LIFECYCLE_CLIENT_SECRET')!,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  })
  const res = await fetch(
    `https://login.microsoftonline.com/${env.get('GRAPH_TENANT_ID')}/oauth2/v2.0/token`,
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() },
  )
  if (!res.ok) throw new Error(`token ${res.status}: ${(await res.text()).slice(0, 250)}`)
  return (await res.json()).access_token
}

// @ts-expect-error Deno.serve in Edge Runtime
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
  if (req.method !== 'POST')
    return Response.json({ ok: false, error: 'POST only' }, { status: 405, headers: CORS })

  const supabase = createClient(env.get('SUPABASE_URL')!, env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  })

  /* Caller must be a real admin, clinical editor, or Skills-Day
     evaluator — resolved from the JWT, demo role excluded. */
  const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!jwt) return Response.json({ ok: false, error: 'Not authorized' }, { status: 401, headers: CORS })
  const { data: authData } = await supabase.auth.getUser(jwt)
  if (!authData.user)
    return Response.json({ ok: false, error: 'Not authorized' }, { status: 401, headers: CORS })
  const { data: caller } = await supabase
    .from('app_users')
    .select('id, role, active, email, full_name')
    .eq('auth_user_id', authData.user.id)
    .maybeSingle()
  if (!caller?.active || !caller.email)
    return Response.json({ ok: false, error: 'Not authorized' }, { status: 401, headers: CORS })
  let authorized = caller.role === 'admin' || caller.role === 'supervisor'
  if (!authorized) {
    const [{ data: ed }, { data: ev }] = await Promise.all([
      supabase.from('pipeline_editors').select('user_id').eq('user_id', caller.id).maybeSingle(),
      supabase.from('skills_evaluators').select('user_id').eq('user_id', caller.id).maybeSingle(),
    ])
    authorized = !!ed || !!ev
  }
  if (!authorized)
    return Response.json({ ok: false, error: 'Not authorized' }, { status: 401, headers: CORS })

  let body: { subject?: string; html?: string; pdfBase64?: string; filename?: string }
  try {
    body = await req.json()
  } catch {
    return Response.json({ ok: false, error: 'Invalid JSON' }, { status: 400, headers: CORS })
  }
  if (!body.subject || !body.html)
    return Response.json({ ok: false, error: 'subject and html required' }, { status: 400, headers: CORS })
  if (body.pdfBase64 && body.pdfBase64.length > MAX_PDF_BYTES * 1.4)
    return Response.json({ ok: false, error: 'Attachment too large' }, { status: 400, headers: CORS })

  /* Recipients: every active supervisor; the caller gets a copy. */
  const { data: sups, error: sErr } = await supabase
    .from('app_users')
    .select('email, full_name')
    .eq('role', 'supervisor')
    .eq('active', true)
    .eq('account_type', 'person')
  if (sErr) return Response.json({ ok: false, error: sErr.message }, { status: 500, headers: CORS })
  const recipients = [
    ...new Set(
      [...(sups ?? []).map((s) => (s.email as string) ?? ''), caller.email].filter(Boolean).map((e) =>
        e.toLowerCase(),
      ),
    ),
  ]
  if (recipients.length === 0)
    return Response.json({ ok: false, error: 'No supervisors found' }, { status: 400, headers: CORS })

  const attachments = body.pdfBase64
    ? [
        {
          '@odata.type': '#microsoft.graph.fileAttachment',
          name: body.filename || 'skills-completion-report.pdf',
          contentType: 'application/pdf',
          contentBytes: body.pdfBase64,
        },
      ]
    : []

  const tok = await graphToken()
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${SENDER}/sendMail`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject: body.subject,
        body: { contentType: 'HTML', content: body.html },
        toRecipients: recipients.map((address) => ({ emailAddress: { address } })),
        attachments,
      },
      saveToSentItems: true,
    }),
  })
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300)
    return Response.json({ ok: false, error: `Graph ${res.status}: ${detail}` }, { status: 502, headers: CORS })
  }

  const supCount = recipients.filter((r) => r !== caller.email!.toLowerCase()).length
  return Response.json({ ok: true, sentCount: supCount, recipients: recipients.length }, { headers: CORS })
})

// adhoc-mailer — secret-gated utility to send one HTML email via Graph from
// education@wallercountyems.com. Used for one-off sends composed in a Claude
// session (e.g. briefing-format emails Justin forwards company-wide).
//
// verify_jwt must stay OFF (called with x-sync-secret, no Supabase session).
// POST { to, subject, html } with header x-sync-secret: $ROSTER_SYNC_SECRET.

const env = Deno.env
const SENDER = 'education@wallercountyems.com'

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('nope', { status: 405 })
  if (req.headers.get('x-sync-secret') !== env.get('ROSTER_SYNC_SECRET')) {
    return new Response('forbidden', { status: 403 })
  }
  const { to, subject, html } = await req.json()
  if (!to || !subject || !html) return Response.json({ ok: false, error: 'to, subject, html required' }, { status: 400 })

  const tokenBody = new URLSearchParams({
    client_id: env.get('LIFECYCLE_CLIENT_ID')!,
    client_secret: env.get('LIFECYCLE_CLIENT_SECRET')!,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  })
  const tokRes = await fetch(
    `https://login.microsoftonline.com/${env.get('GRAPH_TENANT_ID')}/oauth2/v2.0/token`,
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: tokenBody.toString() },
  )
  if (!tokRes.ok) return Response.json({ ok: false, error: `token ${tokRes.status}` }, { status: 502 })
  const token = (await tokRes.json()).access_token

  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${SENDER}/sendMail`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject: String(subject),
        body: { contentType: 'HTML', content: String(html) },
        toRecipients: [{ emailAddress: { address: String(to) } }],
      },
      saveToSentItems: false,
    }),
  })
  return Response.json({ ok: res.status === 202, status: res.status })
})

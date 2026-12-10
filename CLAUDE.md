# WCEMS Intranet — working notes for Claude

## Operational rules (from Justin)

- **PDFs:** every generated PDF goes on the approved minimal letterhead —
  the B&W treatment in `src/lib/requiredTrainingSignOffPdf.ts` (grayscale
  patch crest + WALLER COUNTY / EMERGENCY MEDICAL SERVICES / Hempstead,
  Texas block, right-aligned dept/doc/date lines, black double rule, ink
  palette BLACK/INK/INK_SOFT/LINE). No colored report styling.

- **Rosters, invites, and anything naming "who is on duty":** always
  cross-check `sched_entries` time-off rows (including partial-day
  entries) against EVERY name on the list — people added via pickups,
  trades, riders, and events too, not just rotation occupants. Re-verify
  against the live schedule immediately before sending invites or
  notifications; the schedule changes between planning and sending.
  (Lesson from 2026-12-07: calendar invites went to people marked off.)

- **Schedule math:** platoon rotation is B,B,C,C,A,A anchored 2026-04-06
  (America/Chicago), per `platoonFor` in `src/composables/useSchedule.ts`.
  An entry with (seat_id, work_date) replaces the rotation occupant of
  that seat; an explicit `kind='rotation'` entry re-asserts the occupant
  after a vacated/displaced day. Entry kinds include rotation, pickup,
  trade, giveaway_cover, event, rider, extra, timeoff, vacated, blocked,
  student — don't filter to a subset without checking what exists.

- **Branding:** the department wordmark is "TRAINING & EDUCATION" — never
  "Education & Training" — wherever it appears (email headers, pages,
  letterheads). Agency line above it: WALLER COUNTY EMS.

- **Dialogs:** never an OK/Cancel popup where OK does one action and
  Cancel another — people click before reading. Every confirmation uses
  buttons that state exactly what they do ("Order it — carry -$X into
  next year" / "Go back"). In the uniform admin this is the `openChoice`
  modal; follow the pattern anywhere a two-way decision appears.

- **Uniform flow v2 (2026-12-10):** items carry a fulfillment lane —
  `galls` (price→order→received→optional embroidery→ready),
  `office_embroidery` (polos), `office` (undershirts/provided, straight
  to ready). Hand-off records WHICH supervisor took the items (status
  `out`), both parties are emailed to confirm; `uniform-reminders` cron
  (6:42 CT) nudges accounting every 2 business days cc Justin, reminds
  unconfirmed deliveries at 3d, nudges Laurel at 7d. Reimbursements are
  editable ONLY by Accounting (uniform_accounting: Rhonda Becvar, Tori
  Bell) — enforced in RLS, mirrored in UI via `isAccounting`.
  Over-allowance orders submit flagged; the admin decides carry_negative
  vs zero_out at order time and the employee email states the choice.

- **Email:** automated/company email sends via MS Graph (LIFECYCLE app
  creds in edge-function secrets). Training mail from
  education@wallercountyems.com; note at the bottom that automated mail
  is from an unmonitored account. The Outlook connector strips inline
  styles from drafts; fully styled mail must go through Graph.

- **Fragile:** `send-announcement-push`, `training-wix-bookings`,
  `training-class-reminders` (and the other pg_net-called or public
  functions) must keep verify_jwt OFF — an MCP redeploy can silently
  reset it. The ai-agent cron jobs carry an anon Authorization header as
  a guard. Never redeploy a function without checking its verify_jwt
  requirement in the source header comment.

- **Edge functions can't serve HTML:** the Supabase gateway rewrites
  function responses to `text/plain` with a sandbox CSP, so a browser
  shows raw source. Browser-facing pages live on the portal (e.g.
  public/cancel-registration.html) and call functions via JSON; a
  function GET may only redirect (302) to a portal page.

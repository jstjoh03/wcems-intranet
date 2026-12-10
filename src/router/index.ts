import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

/* The AI assistant team briefing room is personal to its owner —
   stricter than adminOnly (the demo account must not see it either).
   agent_briefs RLS enforces the same id server-side. */
export const AI_TEAM_OWNER_ID = '12ccb424-26cf-49ab-b662-f00f829778e7'

const routes: RouteRecordRaw[] = [
  {
    path: '/signin',
    name: 'signin',
    component: () => import('@/views/SignInView.vue'),
    meta: { public: true },
  },
  {
    path: '/',
    name: 'dashboard',
    component: () => import('@/views/DashboardView.vue'),
  },
  {
    path: '/hospitals',
    name: 'hospitals',
    component: () => import('@/views/HospitalsView.vue'),
  },
  {
    path: '/insights',
    name: 'insights',
    component: () => import('@/views/InsightsView.vue'),
  },
  {
    path: '/admin-staff',
    name: 'admin-staff',
    component: () => import('@/views/AdminStaffView.vue'),
  },
  {
    path: '/directory',
    name: 'directory',
    component: () => import('@/views/DirectoryView.vue'),
  },
  {
    /* One person's profile — phones route the list tap here; desktop
       shows the same card beside the list and this serves deep links. */
    path: '/directory/:id',
    name: 'directory-profile',
    component: () => import('@/views/DirectoryProfileView.vue'),
  },
  {
    path: '/gallery',
    name: 'gallery',
    component: () => import('@/views/GalleryView.vue'),
  },
  {
    path: '/training',
    name: 'training',
    component: () => import('@/views/TrainingView.vue'),
  },
  {
    path: '/training/recordings',
    name: 'training-recordings',
    component: () => import('@/views/TrainingRecordingsView.vue'),
  },
  /* ── Admin Console (/admin): one shell, every management screen a
        child route. URLs are unchanged — the old flat /admin/* routes
        became children, so bookmarks and deep links keep working. The
        chromeless tools (protocols manager, badge maker) stay
        top-level: they bring their own full-viewport chrome. Access
        metas live on the children, NOT the parent, because the
        required-training roster is supervisor-readable. */
  {
    path: '/admin',
    component: () => import('@/views/admin/AdminShellView.vue'),
    children: [
      {
        path: '',
        name: 'admin-home',
        component: () => import('@/views/admin/AdminHomeView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'stations',
        name: 'admin-stations',
        component: () => import('@/views/admin/ManageStationsView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'contact-cards',
        name: 'admin-contact-cards',
        component: () => import('@/views/admin/ManageContactCardsView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'hospitals',
        name: 'admin-hospitals',
        component: () => import('@/views/admin/ManageHospitalsView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'employees',
        name: 'admin-employees',
        component: () => import('@/views/admin/ManageEmployeesView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'call-volume',
        name: 'admin-call-volume',
        component: () => import('@/views/admin/ManageCallVolumeView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'training',
        name: 'admin-training',
        component: () => import('@/views/admin/ManageTrainingView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'training-recordings',
        name: 'admin-training-recordings',
        component: () => import('@/views/admin/ManageTrainingRecordingsView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'kudos',
        name: 'manage-kudos',
        component: () => import('@/views/admin/ManageKudosView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'qotw',
        name: 'manage-qotw',
        component: () => import('@/views/admin/ManageQotwView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'quick-links',
        name: 'admin-quick-links',
        component: () => import('@/views/admin/ManageQuickLinksView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'usage',
        name: 'admin-usage',
        component: () => import('@/views/admin/AdminUsageView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'assistant',
        name: 'admin-assistant',
        component: () => import('@/views/admin/AdminAssistantView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'required-training',
        name: 'admin-required-training',
        component: () => import('@/views/admin/ManageRequiredTrainingView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'required-training/:id',
        name: 'admin-required-training-roster',
        component: () => import('@/views/admin/RequiredTrainingRosterView.vue'),
        /* Supervisors read completion progress; manage stays admin (the
           view hides overrides/mark-complete for them). */
        meta: { supervisorOnly: true },
      },
      {
        path: 'policies',
        name: 'admin-policies',
        component: () => import('@/views/admin/ManagePoliciesView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'policies/:id',
        name: 'admin-policy-roster',
        component: () => import('@/views/admin/PolicyRosterView.vue'),
        meta: { adminOnly: true },
      },
      {
        path: 'admin-staff',
        name: 'admin-admin-staff',
        component: () => import('@/views/admin/ManageAdminStaffView.vue'),
        meta: { adminOnly: true },
      },
    ],
  },
  {
    path: '/training/required',
    name: 'required-training',
    component: () => import('@/views/RequiredTrainingView.vue'),
  },
  {
    path: '/training/required/:id',
    name: 'required-training-detail',
    component: () => import('@/views/RequiredTrainingDetailView.vue'),
  },
  /* Command module — operational picture + the native Supervisor Daily
     Summary (command staff = supervisors + admins). */
  {
    path: '/command',
    name: 'command',
    component: () => import('@/views/command/CommandView.vue'),
    meta: { supervisorOnly: true },
  },
  {
    path: '/command/daily-summary',
    name: 'command-daily-summary',
    component: () => import('@/views/command/CommandDailySummaryView.vue'),
    meta: { supervisorOnly: true },
  },
  {
    path: '/command/summaries',
    name: 'command-archive',
    component: () => import('@/views/command/CommandArchiveView.vue'),
    meta: { supervisorOnly: true },
  },
  {
    path: '/ai-team',
    name: 'ai-team',
    component: () => import('@/views/AiTeamView.vue'),
    meta: { adminOnly: true, aiTeamOwner: true },
  },
  {
    path: '/policies',
    name: 'policies',
    component: () => import('@/views/PoliciesView.vue'),
  },
  {
    path: '/policies/:id',
    name: 'policy-detail',
    component: () => import('@/views/PolicyDetailView.vue'),
  },
  {
    path: '/mih-referral',
    name: 'mih-referral',
    component: () => import('@/views/MihReferralView.vue'),
  },
  /* Adaptive: full board for supervisors/editors/FTOs, own "My
     Progress" for everyone else. RLS mirrors the split server-side,
     so no route-level role gate is needed. */
  {
    path: '/clinical-development',
    name: 'clinical-development',
    component: () => import('@/views/ClinicalDevelopmentView.vue'),
  },
  /* ── Scheduling module (Aladtec replacement) ─────────────────────
     Soft-launched: reachable by URL only, no nav entry until the
     parallel run against Aladtec finishes. The view itself gates to
     Global admins / Schedulers during the build; RLS enforces
     server-side. */
  {
    path: '/schedule',
    name: 'schedule',
    component: () => import('@/views/schedule/ScheduleView.vue'),
  },
  {
    path: '/my-certs',
    name: 'my-certs',
    component: () => import('@/views/MyCertsView.vue'),
  },
  /* ── Redesigned Clinical Development section (phase 1) ───────────
     Soft-launched: reachable by URL for board viewers while the
     legacy board above stays in the nav. Views redirect non-viewers
     to /clinical-development; RLS enforces server-side. */
  {
    path: '/clinical',
    name: 'clinical-home',
    component: () => import('@/views/clinical/ClinicalHomeView.vue'),
  },
  {
    path: '/clinical/board',
    name: 'clinical-board',
    component: () => import('@/views/clinical/ClinicalBoardView.vue'),
  },
  {
    /* The CDO work queue as its own page — dismissals, compliance
       report, notifications, requirement catalog. */
    path: '/clinical/action-center',
    name: 'clinical-action-center',
    component: () => import('@/views/clinical/ActionCenterView.vue'),
  },
  {
    /* Paycom / EMS1 report imports + auditable run history. */
    path: '/clinical/imports',
    name: 'clinical-imports',
    component: () => import('@/views/clinical/ClinicalImportsView.vue'),
  },
  {
    path: '/clinical/people',
    name: 'clinical-people',
    component: () => import('@/views/clinical/ClinicalPeopleView.vue'),
  },
  {
    path: '/clinical/people/:id',
    name: 'clinical-file',
    component: () => import('@/views/clinical/ClinicalFileView.vue'),
  },
  {
    /* Full-page PIP builder/record. No role gate: five-party RLS decides
       what renders, so the named supervisor can reach it from their
       Clinical Development card without being a clinical board viewer. */
    path: '/clinical/pip/:userId',
    name: 'clinical-pip',
    component: () => import('@/views/clinical/ClinicalPipView.vue'),
  },
  {
    /* Push/email landing for FTEP message threads — one link fanned to
       every recipient; the view redirects per role. */
    path: '/clinical/thread/:recordId',
    name: 'clinical-thread',
    component: () => import('@/views/clinical/ClinicalThreadRedirectView.vue'),
  },
  {
    /* Board-packet builder + archive. No role gate (like /clinical/pip):
       RLS on the report tables decides; ClinicalNav only shows it to
       clinical editors. */
    path: '/clinical/reports',
    name: 'clinical-reports',
    component: () => import('@/views/clinical/TrainingReportsView.vue'),
  },
  {
    /* Pipeline-wide FTEP progress report builder (board viewers). */
    path: '/clinical/reports/ftep',
    name: 'clinical-reports-ftep',
    component: () => import('@/views/clinical/FtepProgressReportView.vue'),
  },
  {
    /* Certification & compliance report builder (board viewers). */
    path: '/clinical/reports/compliance',
    name: 'clinical-reports-compliance',
    component: () => import('@/views/clinical/CertComplianceReportView.vue'),
  },
  {
    /* Admin view of the cert wallet (/my-certs) uploads — volunteers
       track their cards there instead of Paycom (board viewers). */
    path: '/clinical/cert-uploads',
    name: 'clinical-cert-uploads',
    component: () => import('@/views/clinical/CertUploadsView.vue'),
  },
  {
    path: '/clinical/ftep',
    name: 'clinical-ftep',
    component: () => import('@/views/clinical/FtepHomeView.vue'),
  },
  /* FTEP mini-site tabs. NOTE: these literal segments must stay
     distinct from the report runner's :kind(dor|icr) param below. */
  {
    path: '/clinical/ftep/reports',
    name: 'clinical-ftep-reports',
    component: () => import('@/views/clinical/FtepReportsView.vue'),
  },
  {
    path: '/clinical/ftep/resources',
    name: 'clinical-ftep-resources',
    component: () => import('@/views/clinical/FtepResourcesView.vue'),
  },
  {
    path: '/clinical/ftep/roster',
    name: 'clinical-ftep-roster',
    component: () => import('@/views/clinical/FtepRosterView.vue'),
  },
  {
    path: '/clinical/submissions',
    name: 'clinical-submissions',
    component: () => import('@/views/clinical/FtepSubmissionsView.vue'),
  },
  /* Protocol examinations manager (editors). */
  {
    path: '/clinical/exams',
    name: 'clinical-exams',
    component: () => import('@/views/clinical/ClinicalExamsView.vue'),
  },
  /* Megacode evaluation — full page, laid out like the paper form. */
  {
    path: '/clinical/megacode/:userId?',
    name: 'clinical-megacode',
    component: () => import('@/views/clinical/MegacodeRunView.vue'),
  },
  /* Clinical conversation — staff documentation page (editors + supervisors). */
  {
    path: '/clinical/conversation/:id',
    name: 'clinical-conversation',
    component: () => import('@/views/clinical/ClinicalConversationView.vue'),
  },
  /* The employee's own view of a conversation documented with them. */
  {
    path: '/clinical-development/conversation/:id',
    name: 'my-clinical-conversation',
    component: () => import('@/views/clinical/MyClinicalConversationView.vue'),
  },
  /* Trainee-facing: Trainee Evaluation of FTO (goes to the CDO only). */
  {
    path: '/clinical-development/fto-eval',
    name: 'fto-eval',
    component: () => import('@/views/clinical/FtoEvalView.vue'),
  },
  /* Candidate-facing: proctored protocol examination runner. */
  {
    path: '/exam/:id',
    name: 'exam-runner',
    component: () => import('@/views/clinical/ExamRunnerView.vue'),
  },
  {
    path: '/clinical/ftep/:kind(dor|icr)/:traineeId',
    name: 'clinical-ftep-report',
    component: () => import('@/views/clinical/FtepReportView.vue'),
  },
  {
    path: '/clinical/ftep/recommend/:traineeId',
    name: 'clinical-ftep-recommendation',
    component: () => import('@/views/clinical/FtepRecommendationView.vue'),
  },
  {
    path: '/clinical/credential-checklist/:transition',
    name: 'clinical-credential-checklist-print',
    component: () => import('@/views/clinical/CredentialChecklistPrintView.vue'),
  },
  /* Skills Day: adaptive — station runner + live board for
     evaluators (admins/supervisors/FTOs/grants), own results for
     candidates. RLS enforces the write rules server-side. */
  {
    path: '/skills',
    name: 'skills-day',
    component: () => import('@/views/SkillsDayView.vue'),
  },
  /* Protocol-update skills verification: campaign board + check-off
     runner for every credentialed employee (static segment — must
     outrank /skills/:checkoffId/:candidateId). */
  {
    path: '/skills/protocol-updates',
    name: 'protocol-skills',
    component: () => import('@/views/skills/ProtocolSkillsView.vue'),
  },
  /* Full-page check-off, laid out like the paper verification form. */
  {
    path: '/skills/protocol-updates/run/:checkoffId/:userId',
    name: 'protocol-skill-run',
    component: () => import('@/views/skills/ProtocolSkillRunView.vue'),
  },
  {
    /* Completion report: FT by shift & level, PT at the bottom; PDF +
       email-to-supervisors. Evaluators/clinical staff (view enforces). */
    path: '/skills/protocol-updates/report',
    name: 'protocol-skills-report',
    component: () => import('@/views/skills/ProtocolSkillsReportView.vue'),
  },
  {
    path: '/skills/scan/:userId',
    name: 'skills-scan',
    component: () => import('@/views/skills/SkillsScanView.vue'),
  },
  {
    path: '/skills/station-setup',
    name: 'skills-station-setup',
    component: () => import('@/views/skills/SkillsStationSetupView.vue'),
  },
  {
    path: '/skills/rhythms',
    name: 'skills-rhythm-quiz',
    component: () => import('@/views/skills/RhythmQuizView.vue'),
  },
  {
    path: '/skills/day/:dayId/badges',
    name: 'skills-day-badges',
    component: () => import('@/views/skills/SkillsBadgesView.vue'),
  },
  {
    path: '/skills/:checkoffId/:candidateId',
    name: 'skills-evaluate',
    component: () => import('@/views/SkillsEvaluateView.vue'),
  },
  /* ── Uniform program (migrated from uniforms.wallercountyems.com) ─
     Everyone signed in sees their own account/orders via RLS;
     /uniforms/admin is gated in-view (portal admin or uniform admin). */
  {
    path: '/uniforms',
    name: 'uniforms-home',
    component: () => import('@/views/uniforms/UniformsHomeView.vue'),
  },
  {
    path: '/uniforms/request',
    name: 'uniforms-request',
    component: () => import('@/views/uniforms/UniformShopView.vue'),
  },
  {
    path: '/uniforms/reimbursement',
    name: 'uniforms-reimbursement',
    component: () => import('@/views/uniforms/UniformReimbursementView.vue'),
  },
  {
    path: '/uniforms/history',
    name: 'uniforms-history',
    component: () => import('@/views/uniforms/UniformHistoryView.vue'),
  },
  {
    path: '/uniforms/admin',
    name: 'uniforms-admin',
    component: () => import('@/views/uniforms/UniformAdminView.vue'),
  },
  /* Approve/Deny landing for add-item request emails. Public: the
     Chief clicks from Outlook with no session — the single-use token
     in the URL is the auth, verified server-side. Chromeless like
     /signin; Supabase can't serve this page itself (functions' HTML
     is sandboxed to text/plain on *.supabase.co). */
  {
    path: '/uniform-decide',
    name: 'uniform-decide',
    component: () => import('@/views/uniforms/UniformDecideView.vue'),
    meta: { public: true, chromeless: true },
  },
  /* ── Event equipment check-out (chain of custody) ────────────────
     In the masthead + drawer nav and the mobile dashboard strip.
     The board, check-out records, and item pages are open to everyone
     signed in; check-out and the registry are for equipment handlers
     (supervisors, admins, granted staff). RLS + RPCs enforce it all
     server-side. "new" is a static segment, so it outranks :id. */
  {
    path: '/equipment',
    name: 'equipment',
    component: () => import('@/views/equipment/EquipmentBoardView.vue'),
  },
  {
    path: '/equipment/checkout/new',
    name: 'equipment-new',
    component: () => import('@/views/equipment/EquipmentNewCheckoutView.vue'),
    meta: { equipmentHandler: true },
  },
  {
    path: '/equipment/checkout/:id',
    name: 'equipment-checkout',
    component: () => import('@/views/equipment/EquipmentCheckoutView.vue'),
  },
  {
    path: '/equipment/item/:tag',
    name: 'equipment-item',
    component: () => import('@/views/equipment/EquipmentItemView.vue'),
  },
  {
    path: '/equipment/manage',
    name: 'equipment-manage',
    component: () => import('@/views/equipment/EquipmentManageView.vue'),
    meta: { equipmentHandler: true },
  },
  /* ── Protocols section (absorbed standalone app) ─────────────────
     Chromeless: these views are a self-contained full-viewport dark
     app (own header, 100dvh scroll) — the portal chrome stays out of
     the way, same as /signin. Auth guard still applies. */
  {
    path: '/protocols',
    name: 'protocols',
    component: () => import('@/views/protocols/ProtocolsHomeView.vue'),
    meta: { chromeless: true },
  },
  {
    path: '/protocols/protocol/:id',
    name: 'protocols-protocol',
    component: () => import('@/views/protocols/ProtocolView.vue'),
    meta: { chromeless: true },
  },
  {
    path: '/protocols/medication/:id',
    name: 'protocols-medication',
    component: () => import('@/views/protocols/MedicationView.vue'),
    meta: { chromeless: true },
  },
  {
    path: '/admin/protocols',
    name: 'admin-protocols',
    component: () => import('@/views/protocols/ManageProtocolsView.vue'),
    meta: { adminOnly: true, chromeless: true },
  },
  /* Badge maker: full-viewport dark tool with its own print CSS —
     chromeless like the protocols app. */
  {
    path: '/admin/badge-maker',
    name: 'admin-badge-maker',
    component: () => import('@/views/admin/BadgeMakerView.vue'),
    meta: { adminOnly: true, chromeless: true },
  },
  /* ── Training management (AHA card classes + lectures, ported from
        the standalone training PWA — same tables, same edge functions).
        Gated by the training_instructors allowlist, not app_users.role. */
  {
    path: '/training/manage',
    name: 'training-manage',
    component: () => import('@/training/views/DashboardView.vue'),
    meta: { trainingInstructor: true },
  },
  {
    path: '/training/manage/create',
    name: 'training-create',
    component: () => import('@/training/views/CreateSessionView.vue'),
    meta: { trainingInstructor: true },
  },
  {
    path: '/training/manage/controls',
    name: 'controls',
    component: () => import('@/training/views/SessionControlsView.vue'),
    meta: { trainingInstructor: true },
  },
  {
    path: '/training/manage/registrations',
    name: 'registrations',
    component: () => import('@/training/views/RegistrationsView.vue'),
    meta: { trainingInstructor: true },
  },
  {
    /* Invite-only event RSVP tracking (cadaver labs). RLS limits the data
       to portal admins; the view itself shows only for the CDO. */
    path: '/training/manage/invites',
    name: 'training-invites',
    component: () => import('@/training/views/InvitesView.vue'),
    meta: { trainingInstructor: true },
  },
  {
    path: '/training/manage/hub',
    name: 'training-archive',
    component: () => import('@/training/views/TrainingHubView.vue'),
    meta: { trainingInstructor: true },
  },
  {
    path: '/training/manage/roster-export',
    name: 'roster-export',
    component: () => import('@/training/views/RosterExportView.vue'),
    meta: { trainingInstructor: true },
  },
  {
    path: '/training/manage/evals-export',
    name: 'evals-export',
    component: () => import('@/training/views/EvalsExportView.vue'),
    meta: { trainingInstructor: true },
  },
  {
    path: '/training/manage/access',
    name: 'training-access',
    component: () => import('@/training/views/InstructorsAdminView.vue'),
    meta: { trainingInstructor: true, trainingAdmin: true },
  },
  /* Anonymous student pages — token/session validated server-side by
     the training-public edge function. Paths must stay at the origin
     root: every QR code and link embeds `${origin}/checkin?...` etc. */
  {
    path: '/register',
    name: 'register',
    component: () => import('@/training/views/RegisterView.vue'),
    meta: { public: true },
  },
  {
    path: '/checkin',
    name: 'checkin',
    component: () => import('@/training/views/CheckInView.vue'),
    meta: { public: true },
  },
  {
    path: '/eval',
    name: 'eval',
    component: () => import('@/training/views/EvalView.vue'),
    meta: { public: true },
  },
  {
    path: '/quiz',
    name: 'quiz',
    component: () => import('@/training/views/QuizView.vue'),
    meta: { public: true },
  },
  {
    path: '/engage',
    name: 'engage',
    component: () => import('@/training/views/EngageView.vue'),
    meta: { public: true },
  },
  {
    path: '/display',
    name: 'display',
    component: () => import('@/training/views/QrDisplayView.vue'),
    meta: { public: true },
  },
  // Dev-only harness for the Scout mascot stage — never registered in builds.
  ...(import.meta.env.DEV
    ? [
        {
          path: '/dev/scout',
          name: 'dev-scout',
          component: () => import('@/views/dev/ScoutStageDevView.vue'),
          meta: { public: true },
        },
      ]
    : []),
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: () => import('@/views/NotFoundView.vue'),
  },
]

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(to) {
    if (to.hash) return { el: to.hash, top: 84, behavior: 'smooth' }
    return { top: 0 }
  },
})

/**
 * Auth guard. The auth store is initialized in `main.ts` before
 * mount, so by the time this fires `auth.ready` is already true.
 *
 * - Public routes (currently just /signin) bypass the guard.
 * - Unauthenticated users get pushed to /signin with a `next` query so
 *   we bounce them back after sign-in.
 * - Admin-only routes 404 for non-admins instead of redirecting (we
 *   don't want to leak which routes exist).
 */
router.beforeEach(async (to) => {
  const auth = useAuthStore()

  if (to.meta.public) return true

  if (!auth.isAuthenticated) {
    // Stash the deep link: the Microsoft OAuth round trip always lands
    // back on '/', so ?next= alone never survives it. Page-out links
    // and shared /schedule URLs restore from here after sign-in.
    if (to.fullPath !== '/') {
      try {
        sessionStorage.setItem(
          'wcems:post-login',
          JSON.stringify({ path: to.fullPath, ts: Date.now() }),
        )
      } catch {
        /* storage blocked (private mode) — sign-in still works, just lands home */
      }
    }
    return {
      name: 'signin',
      query: to.fullPath !== '/' ? { next: to.fullPath } : undefined,
    }
  }

  // First authenticated navigation after the OAuth landing: consume the
  // stashed deep link (kept fresh — 15 min — so an abandoned sign-in
  // attempt doesn't hijack a later session).
  try {
    const raw = sessionStorage.getItem('wcems:post-login')
    if (raw) {
      sessionStorage.removeItem('wcems:post-login')
      const saved = JSON.parse(raw) as { path?: string; ts?: number }
      if (
        typeof saved.path === 'string' &&
        saved.path.startsWith('/') &&
        !saved.path.startsWith('//') &&
        typeof saved.ts === 'number' &&
        Date.now() - saved.ts < 15 * 60 * 1000 &&
        to.fullPath !== saved.path
      ) {
        return saved.path
      }
    }
  } catch {
    /* malformed stash or blocked storage — continue to the requested route */
  }

  if (to.meta.adminOnly && !auth.isAdmin) {
    return { name: 'not-found' }
  }

  /* supervisorOnly = supervisors AND admins (isSupervisor includes both). */
  if (to.meta.supervisorOnly && !auth.isSupervisor) {
    return { name: 'not-found' }
  }

  /* Personal page: only its owner, by app_users id (demo included out).
     Dev stub passes, like every view gate, so the page is previewable. */
  if (to.meta.aiTeamOwner && auth.appUser?.id !== AI_TEAM_OWNER_ID && !auth.usingDevStub) {
    return { name: 'not-found' }
  }

  /* Equipment check-out + registry: supervisors/admins by role, plus
     the equipment_handlers grant list (needs a fetch, so it's lazy). */
  if (to.meta.equipmentHandler) {
    const { canHandleEquipment } = await import('@/composables/useEquipment')
    if (!(await canHandleEquipment())) return { name: 'equipment' }
  }

  /* Training management (/training/manage/*) — gated by the
     training_instructors allowlist, independent of app_users.role,
     exactly as the standalone training PWA gated it. */
  if (to.meta.trainingInstructor || to.meta.trainingAdmin) {
    const { useAuthStore: useTrainingAuth } = await import('@/training/stores/auth')
    const t = useTrainingAuth()
    if (!t.ready) await t.init()
    if (!t.isInstructor) return { name: 'training' }
    if (to.meta.trainingAdmin && !t.isAdmin) return { name: 'training-manage' }
  }

  return true
})

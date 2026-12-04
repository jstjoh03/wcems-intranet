<script setup lang="ts">
import { ref, computed, onMounted, nextTick } from 'vue'
import { marked } from 'marked'
import {
  Crown,
  ClipboardList,
  CalendarClock,
  ShieldCheck,
  Activity,
  Newspaper,
  Mail,
  RefreshCw,
  Send,
} from 'lucide-vue-next'
import { supabase } from '@/lib/supabase'
import { freshToken } from '@/lib/freshToken'
import { useAuthStore } from '@/stores/auth'

/**
 * AI assistant team briefing room (Justin, 2026-12-04). Personal page:
 * the route is gated to the AI-team owner and agent_briefs RLS only
 * returns rows to him — everyone else gets an empty page even if they
 * reach it. Briefs are written by the ai-agents edge function on
 * pg_cron schedules; this view is read-only history.
 */

interface BriefFlag {
  severity: 'high' | 'watch'
  who: string
  note: string
}

interface AgentBrief {
  id: string
  agent_key: string
  run_date: string
  status: 'ok' | 'empty' | 'error'
  headline: string | null
  brief_md: string | null
  flags: BriefFlag[]
  model: string | null
  input_tokens: number
  output_tokens: number
  est_cost_usd: number
  emailed: boolean
  created_at: string
}

const AGENT_META: Record<string, { label: string; cadence: string; blurb: string; icon: unknown }> = {
  'chief-of-staff': {
    label: 'Chief of Staff',
    cadence: 'Daily, ~6:45 AM',
    blurb: 'Your one daily email: rolls up the team and what needs you',
    icon: Crown,
  },
  'ftep-review': {
    label: 'FTEP Review',
    cadence: 'Daily, ~6 AM',
    blurb: 'Reviews every DOR and ICR, works the backlog, audits pipeline coding, marks reports reviewed',
    icon: ClipboardList,
  },
  'test-scheduler': {
    label: 'Testing Scheduler',
    cadence: 'Mondays',
    blurb: 'Pipeline pace, who is testable, and a dated testing plan',
    icon: CalendarClock,
  },
  'compliance-chaser': {
    label: 'Compliance Chaser',
    cadence: 'Daily, ~6 AM',
    blurb: 'Training stragglers, expiring certs and licenses, idle exams',
    icon: ShieldCheck,
  },
  'automation-sentinel': {
    label: 'Automation Sentinel',
    cadence: 'Daily, quiet unless broken',
    blurb: 'Watches every portal automation heartbeat',
    icon: Activity,
  },
  'ops-brief': {
    label: 'Weekly Ops Brief',
    cadence: 'Mondays',
    blurb: 'The Monday morning rollup across the whole operation',
    icon: Newspaper,
  },
}
const AGENT_ORDER = ['chief-of-staff', 'ftep-review', 'test-scheduler', 'compliance-chaser', 'automation-sentinel', 'ops-brief']

const briefs = ref<AgentBrief[]>([])
const loading = ref(true)
const loadError = ref<string | null>(null)
const selectedAgent = ref('ftep-review')
const selectedRunId = ref<string | null>(null)

async function load() {
  loading.value = true
  loadError.value = null
  const { data, error } = await supabase
    .from('agent_briefs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(120)
  if (error) {
    loadError.value = error.message
  } else {
    briefs.value = (data ?? []) as AgentBrief[]
    /* Land on the most recent run that actually has a brief. */
    const first = briefs.value.find((b) => b.status === 'ok') ?? briefs.value[0]
    if (first) {
      selectedAgent.value = first.agent_key
      selectedRunId.value = first.id
    }
  }
  loading.value = false
}
onMounted(() => {
  void load()
  void loadChat()
})

const latestByAgent = computed(() => {
  const m = new Map<string, AgentBrief>()
  for (const b of briefs.value) {
    if (!m.has(b.agent_key)) m.set(b.agent_key, b)
  }
  return m
})

const runsForSelected = computed(() => briefs.value.filter((b) => b.agent_key === selectedAgent.value))

const selectedRun = computed(
  () => runsForSelected.value.find((b) => b.id === selectedRunId.value) ?? runsForSelected.value[0] ?? null,
)

function pickAgent(key: string) {
  selectedAgent.value = key
  selectedRunId.value = runsForSelected.value[0]?.id ?? null
}

const briefHtml = computed(() => {
  const md = selectedRun.value?.brief_md
  if (!md) return ''
  /* Our own model output (never user-authored) — same trust level as
     the Ask WCEMS panel, which also renders marked output directly. */
  return marked.parse(md, { breaks: true }) as string
})

const monthCost = computed(() => {
  const cutoff = Date.now() - 30 * 86400_000
  return briefs.value
    .filter((b) => Date.parse(b.created_at) >= cutoff)
    .reduce((s, b) => s + Number(b.est_cost_usd ?? 0), 0)
})

function fmtWhen(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Chicago',
  })
}

function dotClass(b: AgentBrief | undefined): string {
  if (!b) return 'ait__dot--none'
  if (b.status === 'error') return 'ait__dot--error'
  if (b.status === 'empty') return 'ait__dot--empty'
  return 'ait__dot--ok'
}

/* ── live thread with the chief of staff (Justin, 2026-12-04) ─────────
   Messages persist in agent_chat_messages (RLS: owner-only read; rows
   written only by the agent-chat edge function with the service role).
   Sending POSTs to agent-chat, which answers synchronously with the
   same portal data the daily briefs use. */

interface ChatMsg {
  id: string
  role: 'user' | 'assistant'
  content: string
  est_cost_usd: number | null
  created_at: string
}

const auth = useAuthStore()
const chatMsgs = ref<ChatMsg[]>([])
const chatDraft = ref('')
const chatBusy = ref(false)
const chatError = ref<string | null>(null)
const chatBody = ref<HTMLElement | null>(null)

function scrollChat() {
  void nextTick(() => chatBody.value?.scrollTo({ top: chatBody.value.scrollHeight }))
}

async function loadChat() {
  if (auth.usingDevStub) {
    chatMsgs.value = [
      { id: 'dev-1', role: 'user', content: 'Who still has unreviewed DORs this week?', est_cost_usd: null, created_at: new Date().toISOString() },
      { id: 'dev-2', role: 'assistant', content: '**Two trainees** have unreviewed reports:\n- Dennis Ho, 3 DORs (latest Dec 2)\n- April Mancini, 1 ICR\n\nWant me to mark any of them reviewed?', est_cost_usd: 0.11, created_at: new Date().toISOString() },
    ]
    return
  }
  const { data } = await supabase
    .from('agent_chat_messages')
    .select('id, role, content, est_cost_usd, created_at')
    .order('created_at', { ascending: false })
    .limit(200)
  chatMsgs.value = ((data ?? []) as ChatMsg[]).reverse()
  scrollChat()
}

async function sendChat() {
  const msg = chatDraft.value.trim()
  if (!msg || chatBusy.value || auth.usingDevStub) return
  chatBusy.value = true
  chatError.value = null
  chatDraft.value = ''
  chatMsgs.value.push({ id: `local-u-${Date.now()}`, role: 'user', content: msg, est_cost_usd: null, created_at: new Date().toISOString() })
  scrollChat()
  try {
    const base = import.meta.env.VITE_SUPABASE_URL as string
    const send = (token: string) =>
      fetch(`${base}/functions/v1/agent-chat`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msg }),
      })
    let res = await send(await freshToken())
    if (res.status === 401) res = await send(await freshToken(true))
    const data = (await res.json()) as { reply?: string; error?: string; est_cost_usd?: number }
    if (!data.reply) throw new Error(String(data.error ?? `HTTP ${res.status}`))
    chatMsgs.value.push({
      id: `local-a-${Date.now()}`,
      role: 'assistant',
      content: String(data.reply),
      est_cost_usd: data.est_cost_usd ?? null,
      created_at: new Date().toISOString(),
    })
    scrollChat()
  } catch (e) {
    chatError.value = (e as Error).message
  } finally {
    chatBusy.value = false
  }
}

/* Same trust level as briefHtml: our own model's output. */
function chatHtml(m: ChatMsg): string {
  return marked.parse(m.content, { breaks: true }) as string
}
</script>

<template>
  <div class="ait">
    <header class="ait__head">
      <div>
        <h1 class="ait__title display">AI Assistant Team</h1>
        <p class="ait__sub">
          The specialists file their briefs here; your chief of staff reads them and sends you
          one daily email. This page is yours alone — no one else can open it or read the briefs.
        </p>
      </div>
      <button type="button" class="ait__refresh" :disabled="loading" @click="load">
        <RefreshCw :size="15" :class="{ 'ait__spin': loading }" />
        Refresh
      </button>
    </header>

    <!-- Live thread with the chief of staff -->
    <section class="ait__chat">
      <div class="ait__chat-head">
        <Crown :size="15" class="ait__chat-crown" />
        <b>Chief of Staff · live thread</b>
        <span class="ait__chat-hint">
          Ask about trainees, reports, briefs or compliance — it can also mark reports reviewed for you.
        </span>
      </div>
      <div ref="chatBody" class="ait__chat-body">
        <p v-if="!chatMsgs.length" class="ait__chat-empty">
          No messages yet — ask your chief of staff anything, any time. It answers with live portal
          data, and the thread picks up where you left off.
        </p>
        <div
          v-for="m in chatMsgs"
          :key="m.id"
          class="ait__msg"
          :class="m.role === 'user' ? 'ait__msg--me' : 'ait__msg--cos'"
        >
          <!-- eslint-disable-next-line vue/no-v-html — our own model output, like the briefs -->
          <div v-if="m.role === 'assistant'" class="ait__md ait__msg-md" v-html="chatHtml(m)" />
          <template v-else>{{ m.content }}</template>
        </div>
        <div v-if="chatBusy" class="ait__msg ait__msg--cos ait__msg--typing">Working on it…</div>
      </div>
      <p v-if="chatError" class="ait__chat-err">{{ chatError }}</p>
      <form class="ait__chat-form" @submit.prevent="sendChat">
        <textarea
          v-model="chatDraft"
          rows="1"
          maxlength="4000"
          class="ait__chat-input"
          placeholder="Message your chief of staff…"
          :disabled="chatBusy || auth.usingDevStub"
          @keydown.enter.exact.prevent="sendChat"
        />
        <button type="submit" class="ait__chat-send" :disabled="chatBusy || !chatDraft.trim() || auth.usingDevStub">
          <Send :size="15" />
        </button>
      </form>
      <p v-if="auth.usingDevStub" class="ait__chat-stub">Dev preview — sending works on the live portal only.</p>
    </section>

    <div v-if="loadError" class="ait__error">Couldn't load briefs: {{ loadError }}</div>

    <!-- Agent picker -->
    <div class="ait__agents">
      <button
        v-for="key in AGENT_ORDER"
        :key="key"
        type="button"
        class="ait__agent"
        :class="{ 'ait__agent--active': selectedAgent === key }"
        @click="pickAgent(key)"
      >
        <div class="ait__agent-top">
          <component :is="AGENT_META[key].icon" :size="17" :stroke-width="1.9" class="ait__agent-icon" />
          <span class="ait__dot" :class="dotClass(latestByAgent.get(key))" />
        </div>
        <div class="ait__agent-name">{{ AGENT_META[key].label }}</div>
        <div class="ait__agent-cadence">{{ AGENT_META[key].cadence }}</div>
        <div class="ait__agent-line">
          {{ latestByAgent.get(key)?.headline ?? AGENT_META[key].blurb }}
        </div>
      </button>
    </div>

    <div v-if="!loading && !briefs.length && !loadError" class="ait__empty">
      No briefs filed yet. The first daily runs land tomorrow around 6:00 AM, and the weekly
      agents report Monday morning. Each run also emails you directly.
    </div>

    <div v-else-if="runsForSelected.length" class="ait__body">
      <!-- Run history -->
      <aside class="ait__runs">
        <button
          v-for="r in runsForSelected"
          :key="r.id"
          type="button"
          class="ait__run"
          :class="{ 'ait__run--active': selectedRun?.id === r.id }"
          @click="selectedRunId = r.id"
        >
          <div class="ait__run-date">
            <span class="ait__dot" :class="dotClass(r)" />
            {{ fmtWhen(r.created_at) }}
          </div>
          <div class="ait__run-headline">{{ r.headline ?? '—' }}</div>
        </button>
      </aside>

      <!-- Brief -->
      <article v-if="selectedRun" class="ait__brief">
        <div class="ait__brief-head">
          <div class="ait__brief-headline">{{ selectedRun.headline }}</div>
          <div class="ait__brief-meta">
            {{ fmtWhen(selectedRun.created_at) }}
            <span v-if="selectedRun.emailed" class="ait__mailed"><Mail :size="12" /> emailed</span>
          </div>
        </div>

        <div v-if="selectedRun.flags?.length" class="ait__flags">
          <div
            v-for="(f, i) in selectedRun.flags"
            :key="i"
            class="ait__flag"
            :class="f.severity === 'high' ? 'ait__flag--high' : 'ait__flag--watch'"
          >
            <span class="ait__flag-sev">{{ f.severity === 'high' ? 'ACTION' : 'WATCH' }}</span>
            <span class="ait__flag-who">{{ f.who }}</span>
            <span class="ait__flag-note">{{ f.note }}</span>
          </div>
        </div>

        <!-- eslint-disable-next-line vue/no-v-html — our own model output, like the assistant panel -->
        <div v-if="briefHtml" class="ait__md" v-html="briefHtml" />
        <div v-else-if="selectedRun.status === 'empty'" class="ait__quiet">
          Quiet run — nothing to report, so no brief was written and no email sent.
        </div>
        <div v-else-if="selectedRun.status === 'error'" class="ait__quiet">
          This run failed; the Automation Sentinel will flag it if it keeps happening.
        </div>

        <div v-if="selectedRun.model" class="ait__cost">
          {{ selectedRun.model }} · {{ selectedRun.input_tokens.toLocaleString() }} in /
          {{ selectedRun.output_tokens.toLocaleString() }} out ·
          ${{ Number(selectedRun.est_cost_usd).toFixed(4) }}
        </div>
      </article>
    </div>

    <footer v-if="briefs.length" class="ait__foot">
      Team cost, last 30 days: <b>${{ monthCost.toFixed(2) }}</b>
    </footer>
  </div>
</template>

<style scoped>
.ait { max-width: 1060px; margin: 0 auto; padding: 22px 18px 48px; }
.ait__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 18px; }
.ait__title { font-size: 26px; font-weight: 700; color: var(--color-ink, #1a2238); margin: 0 0 4px; }
.ait__sub { color: var(--color-ink-soft, #5a6372); font-size: 14px; margin: 0; max-width: 560px; }
.ait__refresh {
  display: inline-flex; align-items: center; gap: 7px; border: 1px solid var(--color-line, #e2e5ec);
  background: #fff; border-radius: 10px; padding: 8px 14px; font-size: 13px; font-weight: 600;
  color: var(--color-ink, #1a2238); cursor: pointer; white-space: nowrap;
}
.ait__refresh:hover { border-color: var(--color-brand-600, #24345c); }
.ait__spin { animation: ait-spin 0.9s linear infinite; }
@keyframes ait-spin { to { transform: rotate(360deg); } }

.ait__error { background: #fdf1f1; border: 1px solid #e4b7b7; color: #8a2b2b; border-radius: 10px; padding: 12px 16px; margin-bottom: 16px; font-size: 13.5px; }

/* Chief-of-staff thread */
.ait__chat { border: 1px solid var(--color-line, #e2e5ec); background: #fff; border-radius: 14px; padding: 14px 16px; margin-bottom: 20px; }
.ait__chat-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; font-size: 13.5px; color: var(--color-ink, #1a2238); margin-bottom: 10px; }
.ait__chat-crown { color: var(--color-gold-700, #a8842c); align-self: center; }
.ait__chat-hint { font-size: 12px; color: var(--color-ink-soft, #8a8f99); }
.ait__chat-body { max-height: 46vh; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding: 4px 2px 8px; }
.ait__chat-empty { font-size: 13px; color: var(--color-ink-soft, #8a8f99); padding: 10px 4px; margin: 0; }
.ait__msg { max-width: 78%; border-radius: 12px; padding: 8px 12px; font-size: 13.5px; line-height: 1.5; white-space: pre-wrap; }
.ait__msg--me { align-self: flex-end; background: var(--color-brand-600, #24345c); color: #fff; border-bottom-right-radius: 4px; }
.ait__msg--cos { align-self: flex-start; background: #f3f5f9; color: #273142; border: 1px solid var(--color-line, #e8eaf0); border-bottom-left-radius: 4px; white-space: normal; }
.ait__msg--typing { color: var(--color-ink-soft, #8a8f99); font-style: italic; }
.ait__msg-md { font-size: 13.5px; }
.ait__msg-md :deep(p:last-child), .ait__msg-md :deep(ul:last-child) { margin-bottom: 0; }
.ait__chat-err { color: #8a2b2b; font-size: 12.5px; margin: 6px 2px 0; }
.ait__chat-form { display: flex; gap: 8px; margin-top: 10px; align-items: flex-end; }
.ait__chat-input {
  flex: 1; resize: none; border: 1px solid var(--color-line, #d8dce5); border-radius: 10px;
  padding: 9px 12px; font: inherit; font-size: 13.5px; min-height: 38px; max-height: 120px;
}
.ait__chat-input:focus { outline: 2px solid var(--color-brand-400, #6a7ba3); outline-offset: 0; }
.ait__chat-send {
  display: inline-flex; align-items: center; justify-content: center; width: 38px; height: 38px;
  border: none; border-radius: 10px; background: var(--color-brand-600, #24345c); color: #fff; cursor: pointer; flex: none;
}
.ait__chat-send:disabled { opacity: 0.45; cursor: default; }
.ait__chat-stub { font-size: 11.5px; color: var(--color-ink-soft, #8a8f99); margin: 6px 2px 0; }

.ait__agents { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-bottom: 20px; }
.ait__agent {
  text-align: left; border: 1px solid var(--color-line, #e2e5ec); background: #fff;
  border-radius: 12px; padding: 12px 14px; cursor: pointer; transition: border-color 0.15s, box-shadow 0.15s;
}
.ait__agent:hover { border-color: var(--color-brand-400, #6a7ba3); }
.ait__agent--active { border-color: var(--color-brand-600, #24345c); box-shadow: 0 0 0 1px var(--color-brand-600, #24345c); }
.ait__agent-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 7px; }
.ait__agent-icon { color: var(--color-brand-600, #24345c); }
.ait__agent-name { font-weight: 700; font-size: 13.5px; color: var(--color-ink, #1a2238); }
.ait__agent-cadence { font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--color-gold-700, #a8842c); font-weight: 600; margin: 2px 0 6px; }
.ait__agent-line { font-size: 12px; color: var(--color-ink-soft, #5a6372); line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }

.ait__dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; flex: none; }
.ait__dot--ok { background: #2e7d4f; }
.ait__dot--empty { background: #b9bec9; }
.ait__dot--error { background: #b03a3a; }
.ait__dot--none { background: #e2e5ec; }

.ait__empty { border: 1px dashed var(--color-line, #d8dce5); border-radius: 12px; padding: 28px 24px; text-align: center; color: var(--color-ink-soft, #5a6372); font-size: 14px; }

.ait__body { display: grid; grid-template-columns: 250px 1fr; gap: 14px; align-items: start; }
@media (max-width: 760px) { .ait__body { grid-template-columns: 1fr; } }

.ait__runs { display: flex; flex-direction: column; gap: 6px; max-height: 70vh; overflow-y: auto; }
.ait__run { text-align: left; border: 1px solid var(--color-line, #e2e5ec); background: #fff; border-radius: 10px; padding: 9px 12px; cursor: pointer; }
.ait__run--active { border-color: var(--color-brand-600, #24345c); background: #f6f8fc; }
.ait__run-date { display: flex; align-items: center; gap: 7px; font-size: 11.5px; font-weight: 700; color: var(--color-ink, #1a2238); letter-spacing: 0.02em; }
.ait__run-headline { font-size: 12px; color: var(--color-ink-soft, #5a6372); margin-top: 3px; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }

.ait__brief { border: 1px solid var(--color-line, #e2e5ec); background: #fff; border-radius: 14px; padding: 20px 24px; }
.ait__brief-head { border-bottom: 1px solid var(--color-line, #edeff4); padding-bottom: 12px; margin-bottom: 14px; }
.ait__brief-headline { font-size: 16px; font-weight: 700; color: var(--color-ink, #1a2238); }
.ait__brief-meta { font-size: 12px; color: var(--color-ink-soft, #8a8f99); margin-top: 3px; display: flex; align-items: center; gap: 10px; }
.ait__mailed { display: inline-flex; align-items: center; gap: 4px; color: #2e7d4f; font-weight: 600; }

.ait__flags { display: flex; flex-direction: column; gap: 6px; margin-bottom: 16px; }
.ait__flag { display: flex; align-items: baseline; gap: 8px; border-radius: 8px; padding: 7px 11px; font-size: 12.5px; line-height: 1.4; }
.ait__flag--high { background: #fdf1f1; border: 1px solid #e8c2c2; }
.ait__flag--watch { background: #fdf8ec; border: 1px solid #e8dab3; }
.ait__flag-sev { font-size: 10px; font-weight: 800; letter-spacing: 0.1em; flex: none; }
.ait__flag--high .ait__flag-sev { color: #b03a3a; }
.ait__flag--watch .ait__flag-sev { color: #a8842c; }
.ait__flag-who { font-weight: 700; color: var(--color-ink, #1a2238); flex: none; }
.ait__flag-note { color: var(--color-ink-soft, #4a5264); }

.ait__quiet { color: var(--color-ink-soft, #8a8f99); font-size: 13.5px; font-style: italic; padding: 8px 0 4px; }

.ait__md { font-size: 14px; line-height: 1.6; color: #273142; }
.ait__md :deep(h2) { font-size: 15.5px; font-weight: 700; color: var(--color-brand-700, #182644); border-bottom: 2px solid var(--color-gold-500, #c9a648); padding-bottom: 4px; margin: 20px 0 10px; }
.ait__md :deep(h2:first-child) { margin-top: 0; }
.ait__md :deep(h3) { font-size: 13.5px; font-weight: 700; color: var(--color-ink, #1a2238); margin: 14px 0 6px; }
.ait__md :deep(p) { margin: 0 0 10px; }
.ait__md :deep(ul), .ait__md :deep(ol) { margin: 6px 0 12px; padding-left: 22px; }
.ait__md :deep(li) { margin: 3px 0; }
.ait__md :deep(blockquote) { border-left: 3px solid var(--color-gold-500, #c9a648); margin: 8px 0; padding: 4px 12px; color: #4a5264; font-style: italic; }
.ait__md :deep(code) { background: #f0f1f5; padding: 1px 5px; border-radius: 4px; font-size: 12.5px; }

.ait__cost { margin-top: 18px; padding-top: 12px; border-top: 1px solid var(--color-line, #edeff4); font-size: 11.5px; color: #8a8f99; }
.ait__foot { margin-top: 18px; font-size: 12.5px; color: var(--color-ink-soft, #5a6372); text-align: right; }
</style>

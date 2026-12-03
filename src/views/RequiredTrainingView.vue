<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { ShieldCheck, Check, Clock, AlertTriangle, ChevronRight, FileQuestion, Users } from 'lucide-vue-next'
import AppCard from '@/components/primitives/AppCard.vue'
import Eyebrow from '@/components/primitives/Eyebrow.vue'
import { useRequiredTraining } from '@/composables/useRequiredTraining'
import { useAuthStore } from '@/stores/auth'

const auth = useAuthStore()
const { ready, trainings, activeForUser, isComplete, completionFor, testPending } = useRequiredTraining()

/* Supervisors (and admins) get a quiet link per active module into the
   completion roster — read-only progress for the whole audience
   (Justin, 2026-11-04). */
const supervisorModules = computed(() =>
  auth.isSupervisor ? trainings.value.filter((t) => t.active) : [],
)

interface RowVM {
  id: string
  title: string
  description: string
  requiredBy: string | null
  thumbnailUrl: string | null
  status: 'complete' | 'test_pending' | 'in_progress' | 'not_started' | 'overdue'
  statusLabel: string
  completedAt: string | null
  testScore: number | null
}

function formatRequiredBy(iso: string | null): string {
  if (!iso) return 'No deadline'
  const d = new Date(iso)
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

function formatRelative(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

function isOverdue(requiredBy: string | null): boolean {
  if (!requiredBy) return false
  const due = new Date(requiredBy).getTime()
  // Compare against today at midnight to avoid 1-minute-after-midnight surprises.
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return due < today.getTime()
}

const rows = computed<RowVM[]>(() =>
  activeForUser.value.map((t) => {
    const completion = completionFor(t.id)
    const complete = isComplete(t.id)
    const overdue = !complete && isOverdue(t.requiredBy)
    /* A signed module whose knowledge test hasn't been passed stays in
       the outstanding list — the test is tracked separately from the
       attestation (Justin, 11/02). */
    const status: RowVM['status'] = complete
      ? testPending(t)
        ? 'test_pending'
        : 'complete'
      : overdue
        ? 'overdue'
        : completion
          ? 'in_progress'
          : 'not_started'
    const statusLabel = {
      complete: 'Complete',
      test_pending: 'Test pending',
      overdue: 'Overdue',
      in_progress: 'In progress',
      not_started: 'Not started',
    }[status]
    return {
      id: t.id,
      title: t.title,
      description: t.description,
      requiredBy: t.requiredBy,
      thumbnailUrl: t.thumbnailUrl,
      status,
      statusLabel,
      completedAt: completion?.completedAt ?? null,
      testScore: completion?.quizScore != null ? Math.round(Number(completion.quizScore)) : null,
    }
  }),
)

const outstanding = computed(() => rows.value.filter((r) => r.status !== 'complete'))
const done = computed(() => rows.value.filter((r) => r.status === 'complete'))
</script>

<template>
  <div class="rt">
    <header class="rt__header">
      <div class="flex items-center gap-2">
        <ShieldCheck :size="22" :stroke-width="1.85" style="color: var(--color-brand-600)" />
        <h1 class="display rt__title">Required Training</h1>
      </div>
      <p class="rt__sub">
        Compliance modules from the Chief and Medical Director. Complete the video or course
        and sign the attestation — some modules also carry a short knowledge test. A
        certificate downloads automatically when you finish.
      </p>
    </header>

    <div v-if="!auth.appUser" class="rt__gate">Sign in to view your required training.</div>

    <template v-else>
      <div v-if="!ready" class="rt__empty">Loading…</div>

      <template v-else>
        <div v-if="supervisorModules.length" class="rt-sup">
          <div class="rt-sup__head">
            <Users :size="17" :stroke-width="1.9" class="rt-sup__icon" />
            <div>
              <div class="rt-sup__label">Crew completion</div>
              <div class="rt-sup__hint">
                Supervisor view — open a module to see who has finished and who is still
                outstanding.
              </div>
            </div>
          </div>
          <div class="rt-sup__links">
            <RouterLink
              v-for="t in supervisorModules"
              :key="t.id"
              :to="`/admin/required-training/${t.id}`"
              class="rt-sup__link"
            >
              {{ t.title }}
              <ChevronRight :size="14" :stroke-width="2.2" />
            </RouterLink>
          </div>
        </div>

        <Eyebrow class="mt-6 mb-2">
          Outstanding · {{ outstanding.length }}
        </Eyebrow>
        <div v-if="!outstanding.length" class="rt__empty rt__empty--good">
          You're all caught up. Nothing outstanding right now.
        </div>
        <div v-else class="rt__list">
          <RouterLink
            v-for="r in outstanding"
            :key="r.id"
            :to="`/training/required/${r.id}`"
            class="rt-row-link"
          >
            <AppCard class="rt-row" :class="`rt-row--${r.status}`">
              <img v-if="r.thumbnailUrl" :src="r.thumbnailUrl" alt="" class="rt-row__thumb" loading="lazy" />
              <div class="rt-row__main">
                <div class="rt-row__head">
                  <span class="rt-row__title display">{{ r.title }}</span>
                  <span class="rt-row__chip" :class="`rt-row__chip--${r.status}`">
                    <Clock v-if="r.status === 'in_progress'" :size="12" :stroke-width="2" />
                    <AlertTriangle v-else-if="r.status === 'overdue'" :size="12" :stroke-width="2" />
                    <FileQuestion v-else-if="r.status === 'test_pending'" :size="12" :stroke-width="2" />
                    {{ r.statusLabel }}
                  </span>
                </div>
                <p v-if="r.description" class="rt-row__desc">{{ r.description }}</p>
                <div class="rt-row__meta">
                  <span v-if="r.status === 'test_pending'">
                    Video signed off — a short knowledge test was added. Tap to take it.
                  </span>
                  <span v-else>Due: <strong>{{ formatRequiredBy(r.requiredBy) }}</strong></span>
                </div>
              </div>
              <ChevronRight :size="18" :stroke-width="1.85" class="rt-row__chev" />
            </AppCard>
          </RouterLink>
        </div>

        <template v-if="done.length">
          <Eyebrow class="mt-8 mb-2">
            Completed · {{ done.length }}
          </Eyebrow>
          <div class="rt__list">
            <RouterLink
              v-for="r in done"
              :key="r.id"
              :to="`/training/required/${r.id}`"
              class="rt-row-link"
            >
              <AppCard class="rt-row rt-row--complete">
                <img v-if="r.thumbnailUrl" :src="r.thumbnailUrl" alt="" class="rt-row__thumb" loading="lazy" />
                <div class="rt-row__main">
                  <div class="rt-row__head">
                    <span class="rt-row__title display">{{ r.title }}</span>
                    <span class="rt-row__chip rt-row__chip--complete">
                      <Check :size="12" :stroke-width="2.5" />
                      {{ formatRelative(r.completedAt) }}
                    </span>
                    <span v-if="r.testScore != null" class="rt-row__chip rt-row__chip--complete">
                      Test {{ r.testScore }}%
                    </span>
                  </div>
                </div>
                <ChevronRight :size="18" :stroke-width="1.85" class="rt-row__chev" />
              </AppCard>
            </RouterLink>
          </div>
        </template>
      </template>
    </template>
  </div>
</template>

<style scoped>
.rt {
  max-width: 880px;
  margin: 0 auto;
  padding: 24px 16px 80px;
}
@media (min-width: 768px) {
  .rt {
    padding: 40px 40px 80px;
  }
}
.rt__title {
  font-size: 28px;
  letter-spacing: -0.01em;
}
@media (min-width: 768px) {
  .rt__title {
    font-size: 36px;
  }
}
.rt__sub {
  margin-top: 4px;
  font-size: 13px;
  color: var(--color-muted);
}
/* Supervisor card — prominent roster entry point for supervisors + admins
   (this is their only path to the roster: /admin itself stays admin-only). */
.rt-sup {
  margin-top: 18px;
  padding: 14px 16px;
  border: 1px solid var(--color-brand-200, var(--color-line));
  border-left: 4px solid var(--color-brand-600);
  border-radius: 12px;
  background: var(--color-surface);
  box-shadow: 0 1px 3px rgb(15 26 51 / 0.06);
}
.rt-sup__head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.rt-sup__icon {
  margin-top: 2px;
  flex-shrink: 0;
  color: var(--color-brand-600);
}
.rt-sup__label {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-brand-700);
}
.rt-sup__hint {
  margin-top: 2px;
  font-size: 12.5px;
  color: var(--color-muted);
}
.rt-sup__links {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}
.rt-sup__link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  font-size: 13px;
  font-weight: 600;
  color: #fff;
  background: var(--color-brand-700);
  border-radius: 999px;
  text-decoration: none;
  transition: background 0.15s ease;
}
.rt-sup__link:hover {
  background: var(--color-brand-600);
}

.rt__gate {
  margin-top: 32px;
  padding: 32px;
  text-align: center;
  font-size: 13px;
  color: var(--color-muted);
  border: 1px dashed var(--color-line);
  border-radius: 12px;
}
.rt__empty {
  padding: 24px 18px;
  text-align: center;
  font-size: 13px;
  color: var(--color-muted);
  border: 1px dashed var(--color-line);
  border-radius: 12px;
}
.rt__empty--good {
  color: var(--color-success-500);
  font-weight: 600;
}
.rt__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.rt-row-link {
  text-decoration: none;
  color: inherit;
  display: block;
}
.rt-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px !important;
  transition: border-color 120ms var(--ease-out);
}
.rt-row__thumb {
  width: 76px;
  height: 52px;
  flex-shrink: 0;
  object-fit: cover;
  border-radius: 8px;
  border: 1px solid var(--color-line);
  background: var(--color-brand-950);
}
@media (max-width: 420px) {
  .rt-row__thumb {
    width: 56px;
    height: 44px;
  }
}
.rt-row:hover {
  border-color: var(--color-muted-soft);
}
.rt-row--overdue {
  border-color: var(--color-danger-500);
}
.rt-row--complete {
  opacity: 0.85;
}
.rt-row__main {
  flex: 1;
  min-width: 0;
}
.rt-row__head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.rt-row__title {
  font-size: 16px;
  letter-spacing: -0.005em;
  color: var(--color-ink);
}
.rt-row__chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--color-line);
  background: var(--color-surface-soft);
  color: var(--color-muted);
}
.rt-row__chip--in_progress {
  color: var(--color-brand-700);
  border-color: var(--color-brand-100);
  background: var(--color-brand-50);
}
.rt-row__chip--test_pending {
  color: oklch(0.5 0.13 60);
  border-color: oklch(0.88 0.05 60);
  background: oklch(0.98 0.02 85);
}
.rt-row__chip--overdue {
  color: var(--color-danger-500);
  border-color: oklch(0.85 0.07 20);
  background: oklch(0.97 0.04 20);
}
.rt-row__chip--complete {
  color: var(--color-success-500);
  border-color: #c6e4d2;
  background: #f0f8f3;
}
.rt-row__desc {
  margin-top: 4px;
  font-size: 13px;
  color: var(--color-ink-soft);
  line-height: 1.5;
}
.rt-row__meta {
  margin-top: 6px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-muted);
}
.rt-row__chev {
  color: var(--color-muted);
}
</style>

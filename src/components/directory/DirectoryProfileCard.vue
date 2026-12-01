<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Phone, MessageSquare, Mail, Maximize2, X } from 'lucide-vue-next'
import Avatar from '@/components/primitives/Avatar.vue'
import type { DirectoryEntry } from '@/composables/useEmployeeDirectory'
import { dutyStatusFor } from '@/lib/dutyStatus'

/**
 * The directory profile card (redesign step 4, mockup approved
 * 2026-12-01) — M365-profile-card pattern in the portal's language:
 * navy gradient banner with the gold hairline, the photo overlapping it
 * (click opens it full size — the old directory's photos were tiny and
 * dead), quick actions, detail rows, and who else is on duty right now.
 * Renders as the desktop side panel AND as the /directory/:id page.
 */

const props = defineProps<{
  entry: DirectoryEntry
  /** Everyone currently on duty (the card filters itself out). */
  onDutyNow?: DirectoryEntry[]
}>()

const emit = defineEmits<{
  (e: 'pick', entry: DirectoryEntry): void
}>()

const duty = computed(() => dutyStatusFor(props.entry.shift))

const mates = computed(() =>
  (props.onDutyNow ?? []).filter((p) => p.id !== props.entry.id).slice(0, 6),
)

const telHref = computed(() =>
  props.entry.phone ? `tel:${props.entry.phone.replace(/[^\d+]/g, '')}` : null,
)
const smsHref = computed(() =>
  props.entry.phone ? `sms:${props.entry.phone.replace(/[^\d+]/g, '')}` : null,
)

/* ── Photo lightbox ────────────────────────────────────────────────── */
const lightbox = ref(false)
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') lightbox.value = false
}
onMounted(() => document.addEventListener('keydown', onKey))
onBeforeUnmount(() => document.removeEventListener('keydown', onKey))
</script>

<template>
  <section class="dpc">
    <div class="dpc__banner">
      <div class="dpc__banner-rule" aria-hidden="true"></div>
    </div>
    <div class="dpc__body">
      <div class="dpc__photo-row">
        <button
          type="button"
          class="dpc__photo"
          :class="{ 'dpc__photo--zoom': entry.photoUrl }"
          :title="entry.photoUrl ? 'View photo full size' : undefined"
          :aria-label="entry.photoUrl ? `View ${entry.fullName}'s photo full size` : entry.fullName"
          :disabled="!entry.photoUrl"
          @click="entry.photoUrl && (lightbox = true)"
        >
          <Avatar :photo-url="entry.photoUrl" :initials="entry.initials" :size="76" round :alt="entry.fullName" />
          <span v-if="entry.photoUrl" class="dpc__zoom" aria-hidden="true">
            <Maximize2 :size="11" :stroke-width="2.2" />
          </span>
        </button>
      </div>

      <h2 class="display dpc__name">{{ entry.fullName }}</h2>
      <div class="dpc__meta">
        <span v-if="entry.title">{{ entry.title }}</span>
        <span v-else class="dpc__role">{{ entry.role }}</span>
        <span v-if="entry.station" class="dpc__station"> · {{ entry.station }}</span>
      </div>
      <div v-if="duty.label" class="dpc__status" :class="{ 'dpc__status--on': duty.onDuty }">
        <span v-if="duty.onDuty" class="dpc__dot" aria-hidden="true"></span>{{ duty.label }}
      </div>

      <div class="dpc__actions">
        <a v-if="telHref" :href="telHref" class="dpc__qa">
          <span class="dpc__qa-circle"><Phone :size="14" :stroke-width="2" /></span>Call
        </a>
        <a v-if="smsHref" :href="smsHref" class="dpc__qa">
          <span class="dpc__qa-circle"><MessageSquare :size="14" :stroke-width="2" /></span>Text
        </a>
        <a :href="`mailto:${entry.email}`" class="dpc__qa">
          <span class="dpc__qa-circle"><Mail :size="14" :stroke-width="2" /></span>Email
        </a>
      </div>

      <dl class="dpc__details">
        <div v-if="entry.shift" class="dpc__det">
          <dt>Shift</dt>
          <dd>{{ entry.shift }} shift</dd>
        </div>
        <div v-if="entry.station" class="dpc__det">
          <dt>Station</dt>
          <dd>{{ entry.station }}</dd>
        </div>
        <div v-if="duty.nextOn" class="dpc__det">
          <dt>Next on duty</dt>
          <dd>{{ duty.nextOn }}</dd>
        </div>
        <div v-if="entry.phone" class="dpc__det">
          <dt>Phone</dt>
          <dd>{{ entry.phone }}</dd>
        </div>
        <div class="dpc__det">
          <dt>Email</dt>
          <dd class="dpc__det-break">{{ entry.email }}</dd>
        </div>
      </dl>

      <div v-if="mates.length" class="dpc__mates">
        <span class="dpc__mates-label">On duty right now</span>
        <button v-for="m in mates" :key="m.id" type="button" class="dpc__mate" @click="emit('pick', m)">
          <Avatar :photo-url="m.photoUrl" :initials="m.initials" :size="24" round :alt="''" />
          <span class="dpc__mate-name">{{ m.fullName }}</span>
          <span v-if="m.station" class="dpc__mate-sub">· {{ m.station }}</span>
        </button>
      </div>
    </div>

    <!-- Photo lightbox -->
    <Teleport to="body">
      <div v-if="lightbox && entry.photoUrl" class="dpc__lightbox" role="dialog" aria-label="Photo" @click="lightbox = false">
        <img :src="entry.photoUrl" :alt="entry.fullName" class="dpc__lightbox-img" />
        <button type="button" class="dpc__lightbox-close" aria-label="Close photo" @click.stop="lightbox = false">
          <X :size="18" :stroke-width="2" />
        </button>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.dpc {
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 12px;
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}
.dpc__banner {
  height: 64px;
  background: linear-gradient(135deg, var(--color-brand-800), var(--color-brand-950));
  position: relative;
}
.dpc__banner-rule {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent,
    rgba(200, 164, 77, 0.5) 25%,
    rgba(200, 164, 77, 0.5) 75%,
    transparent
  );
}
.dpc__body {
  padding: 0 20px 18px;
}
.dpc__photo-row {
  margin-top: -34px;
}
.dpc__photo {
  position: relative;
  display: inline-block;
  padding: 3px;
  background: var(--color-surface);
  border: none;
  border-radius: 999px;
  box-shadow: 0 2px 8px oklch(0.18 0.015 260 / 0.18);
  cursor: default;
}
.dpc__photo--zoom {
  cursor: zoom-in;
}
.dpc__zoom {
  position: absolute;
  right: -1px;
  bottom: 3px;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-ink-soft);
}
.dpc__name {
  margin: 10px 0 0;
  font-size: 23px;
  color: var(--color-ink);
  line-height: 1.15;
}
.dpc__meta {
  margin-top: 3px;
  font-size: 12.5px;
  color: var(--color-ink-soft);
}
.dpc__role {
  text-transform: capitalize;
}
.dpc__station {
  color: var(--color-muted);
}
.dpc__status {
  margin-top: 7px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-muted);
}
.dpc__status--on {
  color: var(--color-success-500);
}
.dpc__dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--color-success-500);
  margin-right: 6px;
}
.dpc__actions {
  display: flex;
  justify-content: center;
  gap: 14px;
  margin: 15px 0 13px;
  padding: 12px 0;
  border-top: 1px solid var(--color-line-soft);
  border-bottom: 1px solid var(--color-line-soft);
}
.dpc__qa {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--color-brand-500);
  text-decoration: none;
  padding: 2px 10px;
}
.dpc__qa:hover {
  color: var(--color-brand-700);
}
.dpc__qa:hover .dpc__qa-circle {
  border-color: var(--color-brand-500);
  background: var(--color-brand-50);
}
.dpc__qa-circle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 999px;
  border: 1px solid var(--color-line);
  color: var(--color-brand-500);
  background: var(--color-surface);
  transition: all 150ms var(--ease-out);
}
.dpc__details {
  margin: 0;
}
.dpc__det {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 0;
  border-top: 1px solid var(--color-line-soft);
  font-size: 12.5px;
}
.dpc__det:first-child {
  border-top: none;
}
.dpc__det dt {
  margin: 0;
  color: var(--color-muted);
}
.dpc__det dd {
  margin: 0;
  color: var(--color-ink);
  font-weight: 500;
  text-align: right;
}
.dpc__det-break {
  word-break: break-all;
}
.dpc__mates {
  margin-top: 12px;
}
.dpc__mates-label {
  display: block;
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--color-muted);
  margin-bottom: 7px;
}
.dpc__mate {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  background: none;
  border: none;
  padding: 3px 0;
  cursor: pointer;
  text-align: left;
  font-family: var(--font-sans);
}
.dpc__mate:hover .dpc__mate-name {
  color: var(--color-brand-600);
}
.dpc__mate-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-ink);
}
.dpc__mate-sub {
  font-size: 11.5px;
  color: var(--color-muted);
}
.dpc__lightbox {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: oklch(0.11 0.05 250 / 0.88);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 28px;
  cursor: zoom-out;
}
.dpc__lightbox-img {
  max-width: min(92vw, 640px);
  max-height: 86vh;
  border-radius: 10px;
  box-shadow: 0 18px 60px oklch(0 0 0 / 0.5);
}
.dpc__lightbox-close {
  position: absolute;
  top: 18px;
  right: 18px;
  width: 36px;
  height: 36px;
  border-radius: 999px;
  border: 1px solid oklch(1 0 0 / 0.25);
  background: oklch(1 0 0 / 0.1);
  color: white;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
</style>

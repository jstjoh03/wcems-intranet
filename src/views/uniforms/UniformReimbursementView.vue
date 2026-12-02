<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { RouterLink } from 'vue-router'
import { Upload, X, Plus, CheckCircle2, Loader2 } from 'lucide-vue-next'
import { useUniforms, fmtMoney } from '@/composables/useUniforms'

/**
 * Uniform reimbursement (ported from the legacy PWA, 2026-12-02):
 * receipt photo + the items on it. Submitting stores the photo in the
 * uniform-receipts bucket and creates a pending order; uniform-mail
 * routes it to accounting (cc Justin).
 */

const uni = useUniforms()
onMounted(() => uni.load())

interface Line { key: number; item_name: string; amount: string }
let keyN = 0
const lines = ref<Line[]>([{ key: keyN++, item_name: '', amount: '' }])
const notes = ref('')
const receiptFile = ref<File | null>(null)
const receiptPreview = ref<string | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const dragging = ref(false)
const submitting = ref(false)
const submitted = ref(false)
const error = ref('')

const total = computed(() => lines.value.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0))
const overBalance = computed(
  () => total.value > 0 && !!uni.account.value && total.value > uni.account.value.current_balance,
)

function pickFile() { fileInput.value?.click() }
function onFile(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0]
  if (!f) return
  if (f.size === 0) {
    // iOS hands over an empty file when the photo hasn't synced from iCloud.
    error.value = 'That photo didn’t load from your library — try again or pick a different one.'
    ;(e.target as HTMLInputElement).value = ''
    return
  }
  setFile(f)
}
function onDrop(e: DragEvent) {
  dragging.value = false
  const f = e.dataTransfer?.files?.[0]
  if (f && f.type.startsWith('image/')) setFile(f)
}
function setFile(f: File) {
  receiptFile.value = f
  receiptPreview.value = URL.createObjectURL(f)
  error.value = ''
}
function addLine() { lines.value.push({ key: keyN++, item_name: '', amount: '' }) }
function removeLine(key: number) { lines.value = lines.value.filter((l) => l.key !== key) }

async function submit() {
  error.value = ''
  if (!receiptFile.value) { error.value = 'A receipt photo is required.'; return }
  const items = lines.value
    .map((l) => ({ item_name: l.item_name.trim(), amount: parseFloat(l.amount) }))
    .filter((l) => l.item_name && Number.isFinite(l.amount) && l.amount > 0)
  if (!items.length) { error.value = 'List at least one item with a valid amount.'; return }
  submitting.value = true
  const err = await uni.submitReimbursement(receiptFile.value, items, notes.value)
  submitting.value = false
  if (err) { error.value = err; return }
  submitted.value = true
}
function resetForm() {
  lines.value = [{ key: keyN++, item_name: '', amount: '' }]
  notes.value = ''
  receiptFile.value = null
  receiptPreview.value = null
  submitted.value = false
  error.value = ''
}
</script>

<template>
  <div class="urb">
    <nav class="urb__crumbs">
      <RouterLink to="/uniforms" class="urb__crumb">Uniforms</RouterLink>
      <span class="urb__crumb-sep">/</span>
      <span class="urb__crumb urb__crumb--here">Reimbursement</span>
    </nav>

    <header class="urb__head">
      <div>
        <h1 class="urb__title display">Reimbursement</h1>
        <p class="urb__sub">Upload your receipt and list what you bought — admin reviews it against your balance.</p>
      </div>
      <div v-if="uni.account.value" class="urb__balance">
        <span class="urb__balance-label">Available</span>
        <span class="urb__balance-amount">${{ fmtMoney(uni.account.value.current_balance) }}</span>
      </div>
    </header>

    <div v-if="submitted" class="urb__success">
      <CheckCircle2 :size="30" class="urb__success-icon" />
      <h2 class="urb__success-title">Request submitted</h2>
      <p class="urb__success-sub">Pending admin review — you'll be notified once it's approved.</p>
      <div class="urb__success-actions">
        <button type="button" class="urb__btn urb__btn--primary" @click="resetForm">New request</button>
        <RouterLink to="/uniforms/history" class="urb__btn">View history</RouterLink>
      </div>
    </div>

    <template v-else>
      <div class="urb__label">Receipt photo <span class="urb__req">*</span></div>
      <div
        class="urb__drop"
        :class="{ 'urb__drop--active': dragging, 'urb__drop--filled': receiptPreview }"
        @click="pickFile"
        @dragover.prevent="dragging = true"
        @dragleave.prevent="dragging = false"
        @drop.prevent="onDrop"
      >
        <input ref="fileInput" type="file" accept="image/*" class="urb__file" @change="onFile" @click.stop />
        <template v-if="receiptPreview">
          <img :src="receiptPreview" class="urb__preview" alt="Receipt preview" />
          <span class="urb__replace"><Upload :size="13" /> Replace photo</span>
        </template>
        <template v-else>
          <Upload :size="20" class="urb__drop-icon" />
          <span class="urb__drop-cta">Tap to upload the receipt</span>
          <span class="urb__drop-sub">or drag and drop · JPG, PNG, HEIC</span>
        </template>
      </div>

      <div class="urb__label urb__label--gap">Items on the receipt <span class="urb__req">*</span></div>
      <div class="urb__lines">
        <div v-for="(l, i) in lines" :key="l.key" class="urb__line">
          <span class="urb__line-n">{{ i + 1 }}</span>
          <input v-model="l.item_name" type="text" class="urb__input urb__line-name" placeholder="Item description" />
          <div class="urb__amount">
            <span class="urb__amount-prefix">$</span>
            <input v-model="l.amount" type="number" min="0.01" step="0.01" class="urb__input urb__line-amount" placeholder="0.00" />
          </div>
          <button v-if="lines.length > 1" type="button" class="urb__line-remove" aria-label="Remove line" @click="removeLine(l.key)">
            <X :size="14" />
          </button>
        </div>
      </div>
      <button type="button" class="urb__add" @click="addLine"><Plus :size="13" /> Add another item</button>

      <div class="urb__total">
        <span>Request total</span>
        <b :class="{ 'urb__total--over': overBalance }">${{ fmtMoney(total) }}</b>
      </div>
      <p v-if="overBalance" class="urb__warn">
        This total exceeds your available balance — admin may partially approve or deny the request.
      </p>

      <textarea v-model="notes" class="urb__textarea" rows="2" placeholder="Context for admin — vendor, reason for purchase… (optional)"></textarea>

      <p v-if="error" class="urb__error">{{ error }}</p>
      <button type="button" class="urb__btn urb__btn--primary urb__btn--full" :disabled="submitting" @click="submit">
        <Loader2 v-if="submitting" :size="14" class="urb__spin" />
        {{ submitting ? 'Submitting…' : 'Submit request' }}
      </button>
      <p class="urb__footnote">Your balance isn't affected until admin approves this request.</p>
    </template>
  </div>
</template>

<style scoped>
.urb { max-width: 640px; margin: 0 auto; padding: 24px 16px 80px; }
@media (min-width: 768px) { .urb { padding: 24px 32px 80px; } }

.urb__crumbs { display: flex; gap: 7px; font-size: 12px; margin-bottom: 10px; }
.urb__crumb { color: var(--color-muted); text-decoration: none; }
.urb__crumb--here { color: var(--color-ink); font-weight: 600; }
.urb__crumb-sep { color: var(--color-line); }

.urb__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 20px; }
.urb__title { font-size: 30px; line-height: 1.1; color: var(--color-ink); }
.urb__sub { margin-top: 4px; font-size: 13px; color: var(--color-muted); max-width: 420px; }
.urb__balance { display: flex; flex-direction: column; align-items: flex-end; gap: 1px; flex-shrink: 0; }
.urb__balance-label { font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-muted); }
.urb__balance-amount { font-size: 22px; font-weight: 700; color: var(--color-ink); }

.urb__success { text-align: center; padding: 60px 0; }
.urb__success-icon { color: #1d6b3a; }
.urb__success-title { font-size: 20px; color: var(--color-ink); margin: 10px 0 4px; }
.urb__success-sub { font-size: 13px; color: var(--color-muted); }
.urb__success-actions { display: flex; gap: 10px; justify-content: center; margin-top: 18px; }

.urb__label { font-size: 12px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-ink); border-bottom: 2px solid var(--color-ink); padding-bottom: 6px; margin-bottom: 12px; }
.urb__label--gap { margin-top: 26px; }
.urb__req { color: #8a2b2b; }

.urb__drop {
  border: 1.5px dashed var(--color-line); background: var(--color-surface); min-height: 130px;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
  cursor: pointer; padding: 18px; text-align: center; transition: border-color 120ms;
}
.urb__drop:hover, .urb__drop--active { border-color: var(--color-ink); }
.urb__drop--filled { border-style: solid; }
.urb__file { display: none; }
.urb__drop-icon { color: var(--color-muted); }
.urb__drop-cta { font-size: 13.5px; font-weight: 600; color: var(--color-ink); }
.urb__drop-sub { font-size: 11.5px; color: var(--color-muted); }
.urb__preview { max-height: 220px; max-width: 100%; object-fit: contain; }
.urb__replace { display: inline-flex; align-items: center; gap: 5px; margin-top: 8px; font-size: 12px; font-weight: 600; color: var(--color-ink-soft); }

.urb__lines { display: flex; flex-direction: column; gap: 8px; }
.urb__line { display: flex; align-items: center; gap: 8px; }
.urb__line-n { width: 20px; font-size: 12px; color: var(--color-muted); text-align: center; flex-shrink: 0; }
.urb__line-name { flex: 1; }
.urb__amount { position: relative; }
.urb__amount-prefix { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); font-size: 13px; color: var(--color-muted); }
.urb__line-amount { width: 104px; padding-left: 22px; }
.urb__line-remove { background: none; border: none; color: var(--color-muted); cursor: pointer; padding: 4px; }
.urb__line-remove:hover { color: #8a2b2b; }

.urb__input {
  font: inherit; font-size: 13px; color: var(--color-ink); background: var(--color-surface);
  border: 1px solid var(--color-line); border-radius: 2px; padding: 8px 10px;
}
.urb__input:focus { outline: none; border-color: var(--color-ink); }

.urb__add { display: inline-flex; align-items: center; gap: 5px; background: none; border: none; font: inherit; font-size: 12.5px; font-weight: 600; color: var(--color-ink-soft); cursor: pointer; padding: 10px 0 0; }
.urb__add:hover { color: var(--color-ink); }

.urb__total { display: flex; justify-content: space-between; align-items: baseline; margin-top: 16px; padding-top: 10px; border-top: 1px solid var(--color-line); font-size: 13px; color: var(--color-ink-soft); }
.urb__total b { font-size: 18px; color: var(--color-ink); }
.urb__total--over { color: #8a2b2b !important; }
.urb__warn { margin-top: 6px; font-size: 12.5px; color: #8a6a1d; }

.urb__textarea {
  font: inherit; font-size: 13px; color: var(--color-ink); background: var(--color-surface);
  border: 1px solid var(--color-line); border-radius: 2px; padding: 8px 10px; width: 100%; resize: vertical; margin-top: 16px;
}
.urb__textarea:focus { outline: none; border-color: var(--color-ink); }

.urb__btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; font: inherit; font-size: 12.5px; font-weight: 600;
  color: var(--color-ink-soft); background: var(--color-surface); border: 1px solid var(--color-line); border-radius: 2px;
  padding: 9px 16px; cursor: pointer; text-decoration: none;
}
.urb__btn:hover:not(:disabled) { color: var(--color-ink); border-color: var(--color-ink); }
.urb__btn:disabled { opacity: 0.45; cursor: default; }
.urb__btn--primary { background: var(--color-ink); border-color: var(--color-ink); color: var(--color-surface); }
.urb__btn--primary:hover:not(:disabled) { color: var(--color-surface); opacity: 0.9; }
.urb__btn--full { width: 100%; margin-top: 12px; }
.urb__spin { animation: urb-spin 0.9s linear infinite; }
@keyframes urb-spin { to { transform: rotate(360deg); } }
.urb__error { margin-top: 10px; font-size: 12.5px; color: #8a2b2b; }
.urb__footnote { margin-top: 8px; font-size: 11.5px; color: var(--color-muted); text-align: center; }
</style>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { RouterLink } from 'vue-router'
import { ShoppingBag, Plus, X, Link2, Loader2, CheckCircle2, Send } from 'lucide-vue-next'
import { useUniforms, fmtMoney, type UniformApprovedItem, type UniformCatalogItem } from '@/composables/useUniforms'

/**
 * The uniform shop (Justin, 2026-12-02: "like an amazon or ecommerce
 * experience for field staff while keeping it simple for Laurel").
 * Three ways into the cart:
 *   1. Approved jackets — the Chief's list, tap to add.
 *   2. Popular gear — the unfurled Galls catalog, tap to add.
 *   3. Paste a Galls link — unfurls into a product card via the
 *      uniform-unfurl edge function; manual entry stays as fallback.
 * Submitting creates a pending order; the uniform-mail trigger emails
 * Laurel (cc Justin) with the clickable list.
 */

const uni = useUniforms()
onMounted(() => uni.load())

interface CartItem {
  key: number
  item_name: string
  item_url: string | null
  image: string | null
  price: number | null
  size: string
  qty: number
  is_jacket: boolean
}
let keyN = 0
const cart = ref<CartItem[]>([])
const notes = ref('')
const submitting = ref(false)
const submitted = ref(false)
const submitError = ref('')
const sizePrompt = ref<CartItem | null>(null)

function addToCart(name: string, url: string | null, opts: { image?: string | null; price?: number | null; jacket?: boolean } = {}) {
  /* Tapping a card that's already in the request bumps its quantity —
     repeated taps once produced three separate size-less lines
     (Ratsamy, first live order, 2026-12-02). */
  const dup = cart.value.find((i) => i.item_name === name && i.item_url === url)
  if (dup) {
    dup.qty = Math.min(99, (dup.qty || 1) + 1)
    sizePrompt.value = dup
    return
  }
  const item: CartItem = {
    key: keyN++, item_name: name, item_url: url,
    image: opts.image ?? null, price: opts.price ?? null,
    size: '', qty: 1, is_jacket: !!opts.jacket,
  }
  cart.value.push(item)
  sizePrompt.value = item
}
function addApproved(j: UniformApprovedItem) {
  addToCart(j.name, j.item_url, { jacket: j.category === 'jacket' })
}
function addCatalog(c: UniformCatalogItem) {
  addToCart(c.name ?? c.item_url, c.item_url, { image: c.image_url, price: c.price })
}
function removeItem(key: number) {
  cart.value = cart.value.filter((i) => i.key !== key)
  if (sizePrompt.value?.key === key) sizePrompt.value = null
}

/* Paste-a-link unfurl */
const pasteUrl = ref('')
const unfurling = ref(false)
const unfurlError = ref('')
async function unfurlPaste() {
  const url = pasteUrl.value.trim()
  if (!url) return
  if (!/^https?:\/\/(www\.)?galls\.com\//i.test(url)) {
    unfurlError.value = 'Paste a galls.com product link.'
    return
  }
  unfurling.value = true
  unfurlError.value = ''
  const res = await uni.unfurl(url)
  unfurling.value = false
  if ('error' in res) {
    unfurlError.value = res.error
    return
  }
  addToCart(res.name, res.url, { image: res.image, price: res.price })
  pasteUrl.value = ''
}

/* Manual fallback */
const manualOpen = ref(false)
const manualName = ref('')
const manualUrl = ref('')
function addManual() {
  if (!manualName.value.trim()) return
  addToCart(manualName.value.trim(), manualUrl.value.trim() || null)
  manualName.value = ''
  manualUrl.value = ''
  manualOpen.value = false
}

const estTotal = computed(() => cart.value.reduce((s, i) => s + (i.price ?? 0) * i.qty, 0))
const hasUnpriced = computed(() => cart.value.some((i) => i.price === null))

/* Laurel places the orders from these emails — a line without a size
   or quantity isn't actionable, so both are required on every item. */
const triedSubmit = ref(false)
const lineInvalid = (i: CartItem) => !i.size.trim() || !(Number(i.qty) >= 1)

async function submit() {
  if (!cart.value.length || submitting.value) return
  if (cart.value.some(lineInvalid)) {
    triedSubmit.value = true
    submitError.value = 'Enter a size and quantity for every item before submitting.'
    return
  }
  submitting.value = true
  submitError.value = ''
  const err = await uni.submitOrder(
    cart.value.map((i) => ({ item_name: i.item_name, item_url: i.item_url, size: i.size.trim(), qty: i.qty, is_jacket: i.is_jacket })),
    notes.value,
  )
  submitting.value = false
  if (err) { submitError.value = err; return }
  submitted.value = true
}
function resetForm() {
  cart.value = []
  notes.value = ''
  submitted.value = false
  submitError.value = ''
  triedSubmit.value = false
}

/* Request-an-item (to the approved list) */
const reqName = ref('')
const reqUrl = ref('')
const reqReason = ref('')
const reqSending = ref(false)
const reqSent = ref(false)
const reqError = ref('')
async function sendItemRequest() {
  if (!reqName.value.trim() || reqSending.value) return
  reqSending.value = true
  reqError.value = ''
  const err = await uni.submitItemRequest(reqName.value, reqUrl.value, reqReason.value)
  reqSending.value = false
  if (err) { reqError.value = err; return }
  reqSent.value = true
  reqName.value = ''; reqUrl.value = ''; reqReason.value = ''
}
</script>

<template>
  <div class="ush">
    <nav class="ush__crumbs">
      <RouterLink to="/uniforms" class="ush__crumb">Uniforms</RouterLink>
      <span class="ush__crumb-sep">/</span>
      <span class="ush__crumb ush__crumb--here">Shop &amp; request</span>
    </nav>

    <header class="ush__head">
      <div>
        <h1 class="ush__title display">Shop &amp; Request</h1>
        <p class="ush__sub">
          Tap items to build your order — admin confirms pricing and places it with Galls on your behalf.
        </p>
      </div>
      <div v-if="uni.account.value" class="ush__balance">
        <span class="ush__balance-label">Available</span>
        <span class="ush__balance-amount">${{ fmtMoney(uni.account.value.current_balance) }}</span>
      </div>
    </header>

    <!-- Submitted -->
    <div v-if="submitted" class="ush__success">
      <CheckCircle2 :size="30" class="ush__success-icon" />
      <h2 class="ush__success-title">Request submitted</h2>
      <p class="ush__success-sub">Your order went to admin for processing — track it in Order history.</p>
      <div class="ush__success-actions">
        <button type="button" class="ush__btn ush__btn--primary" @click="resetForm">New request</button>
        <RouterLink to="/uniforms/history" class="ush__btn">View history</RouterLink>
      </div>
    </div>

    <template v-else>
      <!-- Approved jackets -->
      <section class="ush__section">
        <div class="ush__section-hd">
          <h2 class="ush__section-title">Approved jackets</h2>
          <span v-if="uni.jacketBenefitAvailable.value" class="ush__pill">First jacket: company pays half</span>
        </div>
        <p v-if="uni.approvedItems.value.length === 0" class="ush__empty">No approved jackets are set up yet.</p>
        <div v-else class="ush__grid">
          <button v-for="j in uni.approvedItems.value" :key="j.id" type="button" class="ush__card" @click="addApproved(j)">
            <span class="ush__card-tag">Approved</span>
            <span class="ush__card-name">{{ j.name }}</span>
            <span v-if="j.price_note" class="ush__card-price">{{ j.price_note }}</span>
            <span class="ush__card-add"><Plus :size="13" /> Add to request</span>
          </button>
        </div>
      </section>

      <!-- Popular gear -->
      <section v-if="uni.catalog.value.length" class="ush__section">
        <div class="ush__section-hd">
          <h2 class="ush__section-title">Commonly ordered gear</h2>
        </div>
        <div class="ush__grid">
          <button v-for="c in uni.catalog.value" :key="c.id" type="button" class="ush__card" @click="addCatalog(c)">
            <img v-if="c.image_url" :src="c.image_url" alt="" class="ush__card-img" loading="lazy" />
            <span class="ush__card-name">{{ c.name ?? c.item_url }}</span>
            <span v-if="c.price != null" class="ush__card-price">${{ fmtMoney(c.price) }}</span>
            <span class="ush__card-add"><Plus :size="13" /> Add to request</span>
          </button>
        </div>
      </section>

      <!-- Paste a link -->
      <section class="ush__section">
        <div class="ush__section-hd">
          <h2 class="ush__section-title">Something else from Galls?</h2>
        </div>
        <p class="ush__hint">Paste the product link — we'll pull the name, photo and price for you.</p>
        <div class="ush__paste">
          <Link2 :size="15" class="ush__paste-icon" />
          <input
            v-model="pasteUrl"
            type="url"
            class="ush__input ush__paste-input"
            placeholder="https://www.galls.com/..."
            @keydown.enter.prevent="unfurlPaste"
          />
          <button type="button" class="ush__btn ush__btn--primary" :disabled="unfurling || !pasteUrl.trim()" @click="unfurlPaste">
            <Loader2 v-if="unfurling" :size="14" class="ush__spin" />
            {{ unfurling ? 'Looking up…' : 'Preview & add' }}
          </button>
        </div>
        <p v-if="unfurlError" class="ush__error">{{ unfurlError }}</p>
        <button type="button" class="ush__manual-toggle" @click="manualOpen = !manualOpen">
          {{ manualOpen ? 'Hide manual entry' : 'Or type it in manually' }}
        </button>
        <div v-if="manualOpen" class="ush__manual">
          <input v-model="manualName" type="text" class="ush__input" placeholder="Item name (e.g. Propper Class B Shirt)" />
          <input v-model="manualUrl" type="url" class="ush__input" placeholder="Link (optional)" />
          <button type="button" class="ush__btn" :disabled="!manualName.trim()" @click="addManual"><Plus :size="13" /> Add</button>
        </div>
      </section>

      <!-- Cart -->
      <section class="ush__section ush__cart" :class="{ 'ush__cart--empty': cart.length === 0 }">
        <div class="ush__section-hd">
          <h2 class="ush__section-title"><ShoppingBag :size="13" style="vertical-align:-2px" /> Your request ({{ cart.length }})</h2>
          <span v-if="estTotal > 0" class="ush__cart-total">
            est. ${{ fmtMoney(estTotal) }}{{ hasUnpriced ? ' +' : '' }}
          </span>
        </div>
        <p v-if="cart.length === 0" class="ush__empty">Nothing yet — tap an item above to add it.</p>
        <div v-else class="ush__cart-list">
          <div v-for="i in cart" :key="i.key" class="ush__cart-row" :class="{ 'ush__cart-row--active': sizePrompt?.key === i.key }">
            <img v-if="i.image" :src="i.image" alt="" class="ush__cart-img" />
            <div class="ush__cart-main">
              <span class="ush__cart-name">{{ i.item_name }}<span v-if="i.is_jacket" class="ush__cart-jacket">jacket</span></span>
              <a v-if="i.item_url" :href="i.item_url" target="_blank" rel="noopener" class="ush__cart-link">View on Galls</a>
            </div>
            <div class="ush__cart-fields">
              <input v-model="i.size" type="text" class="ush__input ush__input--size" :class="{ 'ush__input--invalid': triedSubmit && !i.size.trim() }" placeholder="Size *" @focus="sizePrompt = i" />
              <input v-model.number="i.qty" type="number" min="1" max="99" class="ush__input ush__input--qty" :class="{ 'ush__input--invalid': triedSubmit && !(Number(i.qty) >= 1) }" aria-label="Quantity" />
            </div>
            <span v-if="i.price != null" class="ush__cart-price">${{ fmtMoney(i.price * i.qty) }}</span>
            <button type="button" class="ush__cart-remove" :aria-label="`Remove ${i.item_name}`" @click="removeItem(i.key)">
              <X :size="14" />
            </button>
          </div>
        </div>
        <template v-if="cart.length">
          <textarea v-model="notes" class="ush__textarea" rows="2" placeholder="Notes for admin — color preference, urgency… (optional)"></textarea>
          <p v-if="submitError" class="ush__error">{{ submitError }}</p>
          <button type="button" class="ush__btn ush__btn--primary ush__btn--full" :disabled="submitting" @click="submit">
            <Loader2 v-if="submitting" :size="14" class="ush__spin" />
            {{ submitting ? 'Submitting…' : 'Submit request' }}
          </button>
          <p class="ush__footnote">Your balance isn't touched until admin confirms pricing on each item.</p>
        </template>
      </section>

      <!-- Request an item be added -->
      <section class="ush__section ush__reqadd">
        <div class="ush__section-hd">
          <h2 class="ush__section-title">Ask for an item to be added</h2>
        </div>
        <p class="ush__hint">
          Want a jacket or other item on the approved list? Send it up for approval — if it's
          approved, it shows up here automatically.
        </p>
        <div v-if="reqSent" class="ush__req-sent">
          <CheckCircle2 :size="16" /> Request sent — you'll get a notification when it's decided.
          <button type="button" class="ush__manual-toggle" @click="reqSent = false">Send another</button>
        </div>
        <div v-else class="ush__req-form">
          <input v-model="reqName" type="text" class="ush__input" placeholder="Item name *" />
          <input v-model="reqUrl" type="url" class="ush__input" placeholder="Galls link (optional)" />
          <input v-model="reqReason" type="text" class="ush__input" placeholder="Why it should be approved (optional)" />
          <button type="button" class="ush__btn" :disabled="reqSending || !reqName.trim()" @click="sendItemRequest">
            <Send :size="13" /> {{ reqSending ? 'Sending…' : 'Send for approval' }}
          </button>
        </div>
        <p v-if="reqError" class="ush__error">{{ reqError }}</p>
        <div v-if="uni.myRequests.value.length" class="ush__req-list">
          <div v-for="r in uni.myRequests.value" :key="r.id" class="ush__req-row">
            <span class="ush__req-name">{{ r.item_name }}</span>
            <span class="ush__status" :class="`ush__status--${r.status}`">{{ r.status }}</span>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.ush { max-width: 860px; margin: 0 auto; padding: 24px 16px 80px; }
@media (min-width: 768px) { .ush { padding: 24px 32px 80px; } }

.ush__crumbs { display: flex; gap: 7px; font-size: 12px; margin-bottom: 10px; }
.ush__crumb { color: var(--color-muted); text-decoration: none; }
.ush__crumb:hover { color: var(--color-ink); }
.ush__crumb--here { color: var(--color-ink); font-weight: 600; }
.ush__crumb-sep { color: var(--color-line); }

.ush__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 6px; }
.ush__title { font-size: 30px; line-height: 1.1; color: var(--color-ink); }
.ush__sub { margin-top: 4px; font-size: 13px; color: var(--color-muted); max-width: 520px; }
.ush__balance { display: flex; flex-direction: column; align-items: flex-end; gap: 1px; flex-shrink: 0; }
.ush__balance-label { font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-muted); }
.ush__balance-amount { font-size: 22px; font-weight: 700; color: var(--color-ink); }

.ush__success { text-align: center; padding: 60px 0; }
.ush__success-icon { color: #1d6b3a; }
.ush__success-title { font-size: 20px; color: var(--color-ink); margin: 10px 0 4px; }
.ush__success-sub { font-size: 13px; color: var(--color-muted); }
.ush__success-actions { display: flex; gap: 10px; justify-content: center; margin-top: 18px; }

.ush__section { margin-top: 28px; }
.ush__section-hd { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; border-bottom: 2px solid var(--color-ink); padding-bottom: 6px; margin-bottom: 12px; }
.ush__section-title { font-size: 12px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-ink); }
.ush__pill {
  font-size: 11px; font-weight: 700; color: #8a6a1d; background: color-mix(in oklab, #c9a84c 14%, var(--color-surface));
  border: 1px solid color-mix(in oklab, #c9a84c 45%, var(--color-surface)); border-radius: 20px; padding: 3px 10px;
}
.ush__empty { font-size: 13px; color: var(--color-muted); padding: 8px 0; }
.ush__hint { font-size: 12.5px; color: var(--color-muted); margin: 0 0 10px; }

.ush__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px; }
.ush__card {
  display: flex; flex-direction: column; align-items: flex-start; gap: 4px; text-align: left;
  font: inherit; padding: 12px 13px; border: 1px solid var(--color-line); background: var(--color-surface);
  cursor: pointer; transition: border-color 120ms;
}
.ush__card:hover { border-color: var(--color-ink); }
.ush__card-img { width: 100%; height: 110px; object-fit: contain; background: #fff; margin-bottom: 2px; }
.ush__card-tag { font-size: 9.5px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: #8a6a1d; }
.ush__card-name { font-size: 13px; font-weight: 600; color: var(--color-ink); line-height: 1.3; }
.ush__card-price { font-size: 12px; color: var(--color-ink-soft); }
.ush__card-add { display: inline-flex; align-items: center; gap: 4px; margin-top: 4px; font-size: 11.5px; font-weight: 700; color: var(--color-ink-soft); }
.ush__card:hover .ush__card-add { color: var(--color-ink); }

.ush__paste { display: flex; gap: 8px; align-items: center; }
.ush__paste-icon { color: var(--color-muted); flex-shrink: 0; }
.ush__paste-input { flex: 1; }
.ush__manual-toggle { background: none; border: none; font: inherit; font-size: 12px; color: var(--color-ink-soft); cursor: pointer; padding: 6px 0 0; text-decoration: underline; }
.ush__manual { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
.ush__manual .ush__input { flex: 1; min-width: 180px; }

.ush__input {
  font: inherit; font-size: 13px; color: var(--color-ink); background: var(--color-surface);
  border: 1px solid var(--color-line); border-radius: 2px; padding: 8px 10px;
}
.ush__input:focus { outline: none; border-color: var(--color-ink); }
.ush__input--size { width: 90px; }
.ush__input--qty { width: 56px; text-align: center; }
.ush__input--invalid { border-color: #b3261e; background: color-mix(in oklab, #b3261e 6%, var(--color-surface)); }
.ush__textarea {
  font: inherit; font-size: 13px; color: var(--color-ink); background: var(--color-surface);
  border: 1px solid var(--color-line); border-radius: 2px; padding: 8px 10px; width: 100%; resize: vertical; margin-top: 10px;
}
.ush__textarea:focus { outline: none; border-color: var(--color-ink); }

.ush__btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; font: inherit; font-size: 12.5px; font-weight: 600;
  color: var(--color-ink-soft); background: var(--color-surface); border: 1px solid var(--color-line); border-radius: 2px;
  padding: 8px 14px; cursor: pointer; text-decoration: none; transition: color 120ms, border-color 120ms;
}
.ush__btn:hover:not(:disabled) { color: var(--color-ink); border-color: var(--color-ink); }
.ush__btn:disabled { opacity: 0.45; cursor: default; }
.ush__btn--primary { background: var(--color-ink); border-color: var(--color-ink); color: var(--color-surface); }
.ush__btn--primary:hover:not(:disabled) { color: var(--color-surface); opacity: 0.9; }
.ush__btn--full { width: 100%; margin-top: 10px; }
.ush__spin { animation: ush-spin 0.9s linear infinite; }
@keyframes ush-spin { to { transform: rotate(360deg); } }

.ush__cart { border: 1px solid var(--color-line); padding: 14px 16px 16px; background: var(--color-surface); }
.ush__cart--empty { border-style: dashed; }
.ush__cart-total { font-size: 13px; font-weight: 700; color: var(--color-ink); }
.ush__cart-list { display: flex; flex-direction: column; }
.ush__cart-row { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-bottom: 1px solid var(--color-line-soft); }
.ush__cart-row--active { background: color-mix(in oklab, var(--color-line-soft) 30%, var(--color-surface)); }
.ush__cart-img { width: 38px; height: 38px; object-fit: contain; background: #fff; border: 1px solid var(--color-line-soft); flex-shrink: 0; }
.ush__cart-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.ush__cart-name { font-size: 13px; font-weight: 600; color: var(--color-ink); }
.ush__cart-jacket { margin-left: 7px; font-size: 9.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #8a6a1d; }
.ush__cart-link { font-size: 11.5px; color: var(--color-muted); text-decoration: none; }
.ush__cart-link:hover { color: var(--color-ink); }
.ush__cart-fields { display: flex; gap: 6px; }
.ush__cart-price { font-size: 12.5px; color: var(--color-ink-soft); min-width: 58px; text-align: right; }
.ush__cart-remove { background: none; border: none; color: var(--color-muted); cursor: pointer; padding: 4px; }
.ush__cart-remove:hover { color: #8a2b2b; }
.ush__footnote { margin-top: 8px; font-size: 11.5px; color: var(--color-muted); text-align: center; }
.ush__error { margin-top: 8px; font-size: 12.5px; color: #8a2b2b; }

.ush__reqadd { border-top: 1px solid var(--color-line-soft); padding-top: 8px; }
.ush__req-form { display: flex; gap: 8px; flex-wrap: wrap; }
.ush__req-form .ush__input { flex: 1; min-width: 170px; }
.ush__req-sent { display: flex; align-items: center; gap: 8px; font-size: 13px; color: #1d6b3a; }
.ush__req-list { margin-top: 12px; display: flex; flex-direction: column; }
.ush__req-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 7px 0; border-bottom: 1px solid var(--color-line-soft); }
.ush__req-name { font-size: 12.5px; color: var(--color-ink); }
.ush__status { font-size: 10px; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase; padding: 2px 8px; border-radius: 20px; border: 1px solid var(--color-line); color: var(--color-ink-soft); }
.ush__status--approved { color: #1d6b3a; border-color: color-mix(in oklab, #1d6b3a 35%, var(--color-surface)); }
.ush__status--denied { color: #8a2b2b; border-color: color-mix(in oklab, #8a2b2b 35%, var(--color-surface)); }
.ush__status--pending { color: #8a6a1d; border-color: color-mix(in oklab, #c9a84c 50%, var(--color-surface)); }
</style>

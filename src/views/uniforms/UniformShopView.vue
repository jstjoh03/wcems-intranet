<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { RouterLink } from 'vue-router'
import { ShoppingBag, Plus, Minus, X, Link2, Loader2, CheckCircle2, Send, ExternalLink } from 'lucide-vue-next'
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
  is_provided: boolean
}
let keyN = 0
const cart = ref<CartItem[]>([])
const notes = ref('')
const submitting = ref(false)
const submitted = ref(false)
const submitError = ref('')

/* ── Add-to-request modal ───────────────────────────────────────────
   Size and quantity are asked up front, before anything lands in the
   request (Justin, 2026-12-02: "a modal asking those things before it
   added to the cart — then the cart at the bottom is just a
   confirmation before submitting"). */
interface PendingAdd {
  name: string
  url: string | null
  image: string | null
  price: number | null
  jacket: boolean
  /** Company stock: no charge, qty capped at maxQty per order. */
  provided?: boolean
  maxQty?: number | null
}
const pendingAdd = ref<PendingAdd | null>(null)
const modalSize = ref('')
const modalQty = ref(1)
const modalTried = ref(false)
function openAdd(p: PendingAdd) {
  pendingAdd.value = p
  modalSize.value = ''
  modalQty.value = 1
  modalTried.value = false
}
function closeAdd() {
  pendingAdd.value = null
}
function onModalKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && pendingAdd.value) closeAdd()
}
onMounted(() => window.addEventListener('keydown', onModalKey))
onUnmounted(() => window.removeEventListener('keydown', onModalKey))

/* Toast — the confirmation that something landed in the request,
   visible without scrolling to the cart. */
const toast = ref('')
let toastTimer: ReturnType<typeof setTimeout> | undefined
function showToast(msg: string) {
  toast.value = msg
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 3200)
}

/** Both polo cuts (men's/women's) share one per-order cap, so count them as a pool. */
function providedPoolQty(name: string): number {
  const polo = /polo/i.test(name)
  return cart.value.reduce((s, i) => {
    if (!i.is_provided) return s
    const match = polo ? /polo/i.test(i.item_name) : i.item_name === name
    return match ? s + (i.qty || 1) : s
  }, 0)
}
/** Max addable now for a provided item: its per-order cap minus what's in the cart. */
function providedRemaining(p: PendingAdd): number {
  const max = p.maxQty ?? 99
  return Math.max(0, max - providedPoolQty(p.name))
}
const modalMaxQty = computed(() => (pendingAdd.value?.provided ? providedRemaining(pendingAdd.value) : 99))

function confirmAdd() {
  const p = pendingAdd.value
  if (!p) return
  if (!modalSize.value.trim() || !(Number(modalQty.value) >= 1)) {
    modalTried.value = true
    return
  }
  const size = modalSize.value.trim()
  const cap = p.provided ? providedRemaining(p) : 99
  const qty = Math.min(cap, Math.max(1, Math.round(Number(modalQty.value))))
  if (qty < 1) { closeAdd(); return }
  /* Same item + same size merges into one line — repeated adds once
     produced three separate size-less lines (Ratsamy, first live
     order, 2026-12-02). A different size gets its own line. */
  const dup = cart.value.find((i) => i.item_name === p.name && i.item_url === p.url && i.size.trim().toLowerCase() === size.toLowerCase())
  if (dup) {
    dup.qty = Math.min(p.provided ? (p.maxQty ?? 99) : 99, (dup.qty || 1) + qty)
  } else {
    cart.value.push({
      key: keyN++, item_name: p.name, item_url: p.url,
      image: p.image, price: p.price, size, qty, is_jacket: p.jacket,
      is_provided: !!p.provided,
    })
  }
  closeAdd()
  showToast(`Added to your request — ${p.name} (${size} × ${qty})`)
}

/** How many of this item are already in the request (badge on the card). */
function inCartQty(name: string, url: string | null): number {
  return cart.value.reduce((s, i) => (i.item_name === name && i.item_url === url ? s + (i.qty || 1) : s), 0)
}

/* The approved list splits into the Chief's jackets and WCEMS-provided
   stock (undershirts, uniform polos — no charge, qty capped). */
const approvedJackets = computed(() => uni.approvedItems.value.filter((a) => !a.provided))
const providedItems = computed(() => uni.approvedItems.value.filter((a) => a.provided))

function addApproved(j: UniformApprovedItem) {
  openAdd({ name: j.name, url: j.item_url, image: j.image_url ?? null, price: j.price ?? null, jacket: j.category === 'jacket' })
}
function addProvided(p: UniformApprovedItem) {
  const pending: PendingAdd = { name: p.name, url: p.item_url, image: p.image_url ?? null, price: null, jacket: false, provided: true, maxQty: p.max_per_order }
  if (providedRemaining(pending) < 1) {
    showToast(`Max ${p.max_per_order} per order — ${p.name} is already at the limit in your request.`)
    return
  }
  openAdd(pending)
}
function addCatalog(c: UniformCatalogItem) {
  openAdd({ name: c.name ?? c.item_url, url: c.item_url, image: c.image_url, price: c.price, jacket: false })
}
function removeItem(key: number) {
  cart.value = cart.value.filter((i) => i.key !== key)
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
  openAdd({ name: res.name, url: res.url, image: res.image, price: res.price, jacket: false })
  pasteUrl.value = ''
}

/* Manual fallback */
const manualOpen = ref(false)
const manualName = ref('')
const manualUrl = ref('')
function addManual() {
  if (!manualName.value.trim()) return
  openAdd({ name: manualName.value.trim(), url: manualUrl.value.trim() || null, image: null, price: null, jacket: false })
  manualName.value = ''
  manualUrl.value = ''
  manualOpen.value = false
}

const estTotal = computed(() => cart.value.reduce((s, i) => s + (i.price ?? 0) * i.qty, 0))
const hasUnpriced = computed(() => cart.value.some((i) => i.price === null))

/** Estimated charge to the allowance (Justin, 2026-12-08): provided
 *  items are free, the first jacket is half company-paid while the
 *  benefit is unused, and unpriced items count as $0 — the real number
 *  lands when admin prices the order, so this is a preview. */
const estCharge = computed(() => {
  let benefit = uni.jacketBenefitAvailable.value
  let sum = 0
  for (const i of cart.value) {
    if (i.is_provided || i.price == null) continue
    let line = i.price * i.qty
    if (benefit && i.is_jacket) {
      line -= i.price / 2
      benefit = false
    }
    sum += line
  }
  return Math.round(sum * 100) / 100
})
const balanceAfter = computed(() => {
  if (!uni.account.value) return null
  return Math.round((Number(uni.account.value.current_balance) - estCharge.value) * 100) / 100
})

/* Laurel places the orders from these emails — a line without a size
   or quantity isn't actionable, so both are required on every item. */
const triedSubmit = ref(false)
const lineInvalid = (i: CartItem) => !i.size.trim() || !(Number(i.qty) >= 1)

/* ── Flow v2 (Justin, 2026-12-10) ─────────────────────────────────── */
/** How the employee wants the order to reach them. */
const pickupPreference = ref<'supervisor' | 'self'>('supervisor')
/** Over-allowance: the modal with explicit, self-describing buttons —
 *  never an OK/Cancel pair whose meanings have to be read first. */
const showOverModal = ref(false)
const overShort = computed(() => (balanceAfter.value !== null && balanceAfter.value < 0 ? Math.abs(balanceAfter.value) : 0))

/** Fulfillment lane from the approved list; anything else is Galls. */
function fulfillmentFor(i: CartItem): string {
  const hit = uni.approvedItems.value.find(
    (a) => a.name === i.item_name && (a.item_url ?? null) === (i.item_url ?? null),
  )
  return hit?.fulfillment ?? (i.is_provided ? 'office' : 'galls')
}

async function submit() {
  if (!cart.value.length || submitting.value) return
  if (cart.value.some(lineInvalid)) {
    triedSubmit.value = true
    submitError.value = 'Enter a size and quantity for every item before submitting.'
    return
  }
  /* The estimate says this will overdraw the allowance: stop and ask how
     to proceed with explicit choices (trim the cart / submit flagged). */
  if (overShort.value > 0) {
    showOverModal.value = true
    return
  }
  await doSubmit(false)
}

async function doSubmit(flagged: boolean) {
  showOverModal.value = false
  submitting.value = true
  submitError.value = ''
  const err = await uni.submitOrder(
    cart.value.map((i) => ({
      item_name: i.item_name, item_url: i.item_url, size: i.size.trim(), qty: i.qty,
      is_jacket: i.is_jacket, is_provided: i.is_provided, fulfillment: fulfillmentFor(i),
    })),
    notes.value,
    { overAllowance: flagged, overAmount: flagged ? overShort.value : 0, pickupPreference: pickupPreference.value },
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
          <span v-if="uni.jacketBenefitAvailable.value" class="ush__benefit">First jacket: company pays half</span>
        </div>
        <p v-if="approvedJackets.length === 0" class="ush__empty">No approved jackets are set up yet.</p>
        <div v-else class="ush__grid">
          <button v-for="j in approvedJackets" :key="j.id" type="button" class="ush__card" @click="addApproved(j)">
            <span v-if="inCartQty(j.name, j.item_url)" class="ush__card-badge">{{ inCartQty(j.name, j.item_url) }}</span>
            <img v-if="j.image_url" :src="j.image_url" alt="" class="ush__card-img" loading="lazy" />
            <span class="ush__card-tag">Approved</span>
            <span class="ush__card-name">{{ j.name }}</span>
            <span v-if="j.price != null" class="ush__card-price">${{ fmtMoney(j.price) }}</span>
            <span v-else-if="j.price_note" class="ush__card-price">{{ j.price_note }}</span>
            <span class="ush__card-foot">
              <span class="ush__card-add"><Plus :size="13" /> Add to request</span>
              <a v-if="j.item_url" :href="j.item_url" target="_blank" rel="noopener" class="ush__card-view" @click.stop>
                View on Galls <ExternalLink :size="11" />
              </a>
            </span>
          </button>
        </div>
      </section>

      <!-- WCEMS-provided stock: undershirts + uniform polos, no charge -->
      <section v-if="providedItems.length" class="ush__section">
        <div class="ush__section-hd">
          <h2 class="ush__section-title">Provided by WCEMS</h2>
          <span class="ush__benefit">No charge — doesn't touch your allowance</span>
        </div>
        <div class="ush__grid">
          <button v-for="p in providedItems" :key="p.id" type="button" class="ush__card" @click="addProvided(p)">
            <span v-if="inCartQty(p.name, p.item_url)" class="ush__card-badge">{{ inCartQty(p.name, p.item_url) }}</span>
            <img v-if="p.image_url" :src="p.image_url" alt="" class="ush__card-img" loading="lazy" />
            <span class="ush__card-tag ush__card-tag--provided">Provided</span>
            <span class="ush__card-name">{{ p.name }}</span>
            <span class="ush__card-price">No charge</span>
            <span class="ush__card-foot">
              <span class="ush__card-add"><Plus :size="13" /> Add to request</span>
            </span>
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
            <span v-if="inCartQty(c.name ?? c.item_url, c.item_url)" class="ush__card-badge">{{ inCartQty(c.name ?? c.item_url, c.item_url) }}</span>
            <img v-if="c.image_url" :src="c.image_url" alt="" class="ush__card-img" loading="lazy" />
            <span class="ush__card-name">{{ c.name ?? c.item_url }}</span>
            <span v-if="c.price != null" class="ush__card-price">${{ fmtMoney(c.price) }}</span>
            <span class="ush__card-foot">
              <span class="ush__card-add"><Plus :size="13" /> Add to request</span>
              <a :href="c.item_url" target="_blank" rel="noopener" class="ush__card-view" @click.stop>
                View on Galls <ExternalLink :size="11" />
              </a>
            </span>
          </button>
        </div>
      </section>

      <!-- Paste a link -->
      <section class="ush__section">
        <div class="ush__section-hd">
          <h2 class="ush__section-title">Something else from Galls?</h2>
          <a href="https://www.galls.com" target="_blank" rel="noopener" class="ush__shop-link">
            Shop on Galls <ExternalLink :size="12" />
          </a>
        </div>
        <p class="ush__hint">
          Browse Galls in a new tab, then paste the product link here — we'll pull the name, photo and price for you.
        </p>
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
          <div v-for="i in cart" :key="i.key" class="ush__cart-row">
            <img v-if="i.image" :src="i.image" alt="" class="ush__cart-img" />
            <div class="ush__cart-main">
              <span class="ush__cart-name">{{ i.item_name }}<span v-if="i.is_jacket" class="ush__cart-jacket">jacket</span><span v-if="i.is_provided" class="ush__cart-jacket ush__cart-provided">no charge</span></span>
              <a v-if="i.item_url" :href="i.item_url" target="_blank" rel="noopener" class="ush__cart-link">View on Galls</a>
            </div>
            <div class="ush__cart-fields">
              <input v-model="i.size" type="text" class="ush__input ush__input--size" :class="{ 'ush__input--invalid': triedSubmit && !i.size.trim() }" placeholder="Size *" />
              <input v-model.number="i.qty" type="number" min="1" max="99" class="ush__input ush__input--qty" :class="{ 'ush__input--invalid': triedSubmit && !(Number(i.qty) >= 1) }" aria-label="Quantity" />
            </div>
            <span v-if="i.price != null" class="ush__cart-price">${{ fmtMoney(i.price * i.qty) }}</span>
            <button type="button" class="ush__cart-remove" :aria-label="`Remove ${i.item_name}`" @click="removeItem(i.key)">
              <X :size="14" />
            </button>
          </div>
        </div>
        <template v-if="cart.length">
          <div v-if="uni.account.value" class="ush__cart-balance" :class="{ 'ush__cart-balance--neg': balanceAfter !== null && balanceAfter < 0 }">
            <span class="ush__cart-balance-row">
              <span>Allowance remaining</span>
              <b>${{ fmtMoney(uni.account.value.current_balance) }}</b>
            </span>
            <span v-if="estCharge > 0" class="ush__cart-balance-row">
              <span>Est. after this request{{ hasUnpriced ? ' (some items unpriced)' : '' }}</span>
              <b>${{ fmtMoney(balanceAfter!) }}</b>
            </span>
            <span v-if="balanceAfter !== null && balanceAfter < 0" class="ush__cart-balance-warn">
              This estimate is about ${{ fmtMoney(overShort) }} more than your remaining allowance.
              You can still submit — the order will be flagged, and admin decides whether to approve it over the allowance.
            </span>
          </div>
          <fieldset class="ush__pickup">
            <legend class="ush__pickup-legend">How should your items get to you once they're ready?</legend>
            <label class="ush__pickup-opt" :class="{ 'ush__pickup-opt--on': pickupPreference === 'supervisor' }">
              <input v-model="pickupPreference" type="radio" value="supervisor" />
              <span><b>Shift supervisor delivers</b> — your supervisor picks them up from admin and brings them on shift</span>
            </label>
            <label class="ush__pickup-opt" :class="{ 'ush__pickup-opt--on': pickupPreference === 'self' }">
              <input v-model="pickupPreference" type="radio" value="self" />
              <span><b>I'll pick them up at EMS Admin</b> — you'll be notified when they're ready</span>
            </label>
          </fieldset>
          <textarea v-model="notes" class="ush__textarea" rows="2" placeholder="Notes for admin — color preference, urgency… (optional)"></textarea>
          <p v-if="submitError" class="ush__error">{{ submitError }}</p>
          <button type="button" class="ush__btn ush__btn--primary ush__btn--full" :disabled="submitting" @click="submit">
            <Loader2 v-if="submitting" :size="14" class="ush__spin" />
            {{ submitting ? 'Submitting…' : 'Submit request' }}
          </button>
          <p class="ush__footnote">Your balance isn't touched until admin confirms pricing on each item.</p>
        </template>
      </section>

      <!-- Over-allowance choice: explicit buttons, each stating its action -->
      <div v-if="showOverModal" class="ush__modal-scrim" @click.self="showOverModal = false">
        <div class="ush__modal" role="dialog" aria-modal="true" aria-label="Order exceeds your allowance">
          <h3 class="ush__modal-title">This order is over your allowance</h3>
          <p class="ush__modal-body">
            The estimate is about <b>${{ fmtMoney(overShort) }} more</b> than your remaining allowance
            of <b>${{ fmtMoney(uni.account.value?.current_balance ?? 0) }}</b>. Balances can't go negative
            on their own — an over-allowance order only moves forward if admin specifically approves it,
            and you'd be notified exactly how the difference is handled.
          </p>
          <div class="ush__modal-actions">
            <button type="button" class="ush__btn ush__btn--full" @click="showOverModal = false">
              Go back and adjust my cart
            </button>
            <button type="button" class="ush__btn ush__btn--primary ush__btn--full" :disabled="submitting" @click="doSubmit(true)">
              Submit anyway — flag for admin review
            </button>
          </div>
        </div>
      </div>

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

    <!-- Size & quantity modal — asked up front, before the item lands in the request -->
    <div v-if="pendingAdd" class="ush__overlay" @click.self="closeAdd">
      <div class="ush__modal" role="dialog" aria-modal="true" aria-label="Add to request">
        <button type="button" class="ush__modal-close" aria-label="Close" @click="closeAdd"><X :size="16" /></button>
        <img v-if="pendingAdd.image" :src="pendingAdd.image" alt="" class="ush__modal-img" />
        <h3 class="ush__modal-name">{{ pendingAdd.name }}</h3>
        <p class="ush__modal-meta">
          <span v-if="pendingAdd.provided" class="ush__modal-price">No charge</span>
          <span v-else-if="pendingAdd.price != null" class="ush__modal-price">${{ fmtMoney(pendingAdd.price) }}</span>
          <a v-if="pendingAdd.url" :href="pendingAdd.url" target="_blank" rel="noopener" class="ush__modal-view">
            View details on Galls <ExternalLink :size="11" />
          </a>
        </p>
        <div class="ush__modal-fields">
          <label class="ush__modal-field">
            <span class="ush__modal-label">Size *</span>
            <input
              v-model="modalSize"
              type="text"
              class="ush__input"
              :class="{ 'ush__input--invalid': modalTried && !modalSize.trim() }"
              placeholder="e.g. M, XL, 34×32"
              @keydown.enter.prevent="confirmAdd"
            />
          </label>
          <div class="ush__modal-field">
            <span class="ush__modal-label">Quantity</span>
            <div class="ush__qty">
              <button type="button" class="ush__qty-btn" aria-label="Fewer" :disabled="modalQty <= 1" @click="modalQty = Math.max(1, modalQty - 1)"><Minus :size="13" /></button>
              <span class="ush__qty-n">{{ modalQty }}</span>
              <button type="button" class="ush__qty-btn" aria-label="More" :disabled="modalQty >= modalMaxQty" @click="modalQty = Math.min(modalMaxQty, modalQty + 1)"><Plus :size="13" /></button>
            </div>
          </div>
        </div>
        <p v-if="modalTried && !modalSize.trim()" class="ush__error">Enter a size so admin can place the order.</p>
        <button type="button" class="ush__btn ush__btn--primary ush__btn--full" @click="confirmAdd">
          <Plus :size="13" /> Add to request
        </button>
      </div>
    </div>

    <!-- Toast -->
    <Transition name="ush-toast">
      <div v-if="toast" class="ush__toast" role="status">
        <CheckCircle2 :size="15" class="ush__toast-icon" /> {{ toast }}
      </div>
    </Transition>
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
.ush__benefit { font-size: 12px; font-weight: 600; color: var(--color-muted); }
.ush__empty { font-size: 13px; color: var(--color-muted); padding: 8px 0; }
.ush__hint { font-size: 12.5px; color: var(--color-muted); margin: 0 0 10px; }

.ush__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px; }
.ush__card {
  position: relative;
  display: flex; flex-direction: column; align-items: flex-start; gap: 4px; text-align: left;
  font: inherit; padding: 12px 13px; border: 1px solid var(--color-line); background: var(--color-surface);
  cursor: pointer; transition: border-color 120ms;
}
.ush__card:hover { border-color: var(--color-ink); }
.ush__card-badge {
  position: absolute; top: 7px; right: 7px; z-index: 1;
  min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 11px; font-weight: 700; color: var(--color-surface); background: var(--color-ink);
}
.ush__card-img { width: 100%; height: 110px; object-fit: contain; background: #fff; margin-bottom: 2px; }
.ush__card-tag { font-size: 9.5px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: #8a6a1d; }
.ush__card-tag--provided { color: #1d6b3a; }
.ush__cart-provided { color: #1d6b3a; }
.ush__card-name { font-size: 13px; font-weight: 600; color: var(--color-ink); line-height: 1.3; }
.ush__card-price { font-size: 12px; color: var(--color-ink-soft); }
.ush__card-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; margin-top: auto; padding-top: 4px; }
.ush__card-add { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; font-weight: 700; color: var(--color-ink-soft); }
.ush__card:hover .ush__card-add { color: var(--color-ink); }
.ush__card-view {
  display: inline-flex; align-items: center; gap: 3px; font-size: 11px; color: var(--color-muted);
  text-decoration: none; white-space: nowrap;
}
.ush__card-view:hover { color: var(--color-ink); text-decoration: underline; }

.ush__shop-link {
  display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 700;
  color: var(--color-ink-soft); text-decoration: none; white-space: nowrap;
}
.ush__shop-link:hover { color: var(--color-ink); text-decoration: underline; }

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
.ush__cart-balance {
  display: flex; flex-direction: column; gap: 3px;
  margin: 10px 0 4px; padding: 9px 12px;
  border: 1px solid var(--color-line); border-radius: 9px;
  background: var(--color-surface-2, var(--color-surface));
  font-size: 12px; color: var(--color-ink-soft);
}
.ush__cart-balance-row { display: flex; justify-content: space-between; gap: 10px; }
.ush__cart-balance-row b { color: var(--color-ink); }
.ush__cart-balance--neg { border-color: #c48a8a; background: oklch(0.97 0.025 20); }
.ush__cart-balance--neg .ush__cart-balance-row b { color: #8a2b2b; }
.ush__cart-balance-warn { font-size: 11px; font-weight: 650; color: #8a2b2b; line-height: 1.4; }

.ush__pickup { border: 1px solid var(--color-line); border-radius: 8px; padding: 10px 12px 12px; margin: 10px 0 0; }
.ush__pickup-legend { font-size: 11px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: var(--color-muted); padding: 0 4px; }
.ush__pickup-opt {
  display: flex; align-items: flex-start; gap: 9px; padding: 8px 9px; border-radius: 7px;
  font-size: 12.5px; color: var(--color-ink-soft); line-height: 1.45; cursor: pointer;
}
.ush__pickup-opt input { margin-top: 2px; accent-color: #182644; }
.ush__pickup-opt--on { background: color-mix(in oklab, #182644 6%, var(--color-surface)); }
.ush__pickup-opt b { color: var(--color-ink); }

.ush__modal-scrim {
  position: fixed; inset: 0; z-index: 70; background: rgb(14 18 27 / 0.5);
  display: flex; align-items: center; justify-content: center; padding: 18px;
}
.ush__modal { background: var(--color-surface); border-radius: 12px; max-width: 440px; width: 100%; padding: 22px 22px 18px; box-shadow: var(--shadow-lg, 0 18px 50px rgb(0 0 0 / 0.3)); }
.ush__modal-title { margin: 0 0 10px; font-size: 16.5px; color: var(--color-ink); }
.ush__modal-body { margin: 0 0 16px; font-size: 13.5px; line-height: 1.55; color: var(--color-ink-soft); }
.ush__modal-actions { display: flex; flex-direction: column; gap: 8px; }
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

/* Add-to-request modal */
.ush__overlay {
  position: fixed; inset: 0; z-index: 60; background: rgba(14, 16, 20, 0.45);
  display: flex; align-items: center; justify-content: center; padding: 16px;
}
.ush__modal {
  position: relative; width: 100%; max-width: 380px; background: var(--color-surface);
  border: 1px solid var(--color-line); padding: 20px; box-shadow: 0 18px 50px rgba(0, 0, 0, 0.25);
}
.ush__modal-close { position: absolute; top: 10px; right: 10px; background: none; border: none; color: var(--color-muted); cursor: pointer; padding: 4px; }
.ush__modal-close:hover { color: var(--color-ink); }
.ush__modal-img { width: 100%; height: 150px; object-fit: contain; background: #fff; margin-bottom: 10px; }
.ush__modal-name { font-size: 15px; font-weight: 700; color: var(--color-ink); line-height: 1.3; margin: 0 18px 4px 0; }
.ush__modal-meta { display: flex; align-items: baseline; gap: 12px; margin: 0 0 14px; }
.ush__modal-price { font-size: 14px; font-weight: 700; color: var(--color-ink); }
.ush__modal-view { display: inline-flex; align-items: center; gap: 3px; font-size: 11.5px; color: var(--color-muted); text-decoration: none; }
.ush__modal-view:hover { color: var(--color-ink); text-decoration: underline; }
.ush__modal-fields { display: flex; gap: 14px; align-items: flex-end; }
.ush__modal-field { display: flex; flex-direction: column; gap: 4px; flex: 1; }
.ush__modal-label { font-size: 10.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--color-muted); }
.ush__modal-fields .ush__input { width: 100%; }
.ush__qty { display: inline-flex; align-items: center; border: 1px solid var(--color-line); border-radius: 2px; }
.ush__qty-btn {
  display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px;
  background: none; border: none; color: var(--color-ink-soft); cursor: pointer;
}
.ush__qty-btn:hover:not(:disabled) { color: var(--color-ink); }
.ush__qty-btn:disabled { opacity: 0.35; cursor: default; }
.ush__qty-n { min-width: 28px; text-align: center; font-size: 13.5px; font-weight: 700; color: var(--color-ink); }

/* Toast */
.ush__toast {
  position: fixed; left: 50%; bottom: 26px; transform: translateX(-50%); z-index: 70;
  display: inline-flex; align-items: center; gap: 8px; max-width: min(92vw, 480px);
  font-size: 13px; font-weight: 600; color: var(--color-surface); background: var(--color-ink);
  padding: 10px 16px; border-radius: 3px; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.3);
}
.ush__toast-icon { color: #7fc99a; flex-shrink: 0; }
.ush-toast-enter-active, .ush-toast-leave-active { transition: opacity 180ms, transform 180ms; }
.ush-toast-enter-from, .ush-toast-leave-to { opacity: 0; transform: translateX(-50%) translateY(8px); }
</style>

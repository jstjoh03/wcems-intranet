<script setup lang="ts">
import { ref, computed, reactive, onMounted } from 'vue'
import { RouterLink } from 'vue-router'
import { ChevronDown, ExternalLink, Plus, X } from 'lucide-vue-next'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'
import {
  useUniforms, fmtMoney, fmtOrderDate,
  type UniformOrder, type UniformOrderItem, type UniformAccount, type UniformApprovedItem,
} from '@/composables/useUniforms'

/**
 * Uniform admin panel (ported from the legacy PWA's AdminOrders /
 * AdminEmployees / AdminJackets, 2026-12-02). Four tabs: the orders
 * queue, employees & balances, the approved list, and add-an-item
 * requests. Every balance move goes through the
 * uniform_apply_transaction RPC so the ledger and the balance can
 * never drift apart (the legacy app wrote both from the client).
 */

const auth = useAuthStore()
const uni = useUniforms()

const denied = computed(() => uni.ready.value && !auth.isAdmin && !uni.account.value?.is_admin && !auth.usingDevStub)
const adminName = computed(() => auth.appUser?.fullName ?? '')

const tab = ref<'orders' | 'employees' | 'items' | 'requests'>('orders')
const loading = ref(true)

/* ── Admin data ───────────────────────────────────────────────────── */
interface AdminOrder extends UniformOrder {
  account: Pick<UniformAccount, 'id' | 'name' | 'email' | 'current_balance' | 'jacket_benefit_used_at'> | null
}
interface AdminRequest {
  id: string
  requested_by_name: string
  item_name: string
  item_url: string | null
  reason: string | null
  category: string
  status: string
  decided_by: string | null
  decided_at: string | null
  created_at: string
}
const orders = ref<AdminOrder[]>([])
const accounts = ref<UniformAccount[]>([])
const approvedAll = ref<UniformApprovedItem[]>([])
const requests = ref<AdminRequest[]>([])

const ORDER_SELECT = `
  id, account_id, type, status, receipt_path, notes, denial_reason, balance_deducted,
  reimbursement_issued_at, reimbursement_issued_by, reimbursement_method, created_at,
  status_changed_at, followed_up_at, follow_up_note, galls_order_no,
  over_allowance, over_amount, override_mode, pickup_preference,
  picked_up_by, picked_up_at, picked_up_supervisor_user_id,
  delivery_confirmed_at, delivery_confirmed_by,
  account:uniform_accounts (id, name, email, current_balance, jacket_benefit_used_at),
  uniform_order_items (
    id, order_id, item_name, item_url, size, qty, amount, final_price, tracking_number,
    status, denial_reason, is_jacket, is_provided, jacket_benefit, fulfillment,
    notified_at, notified_by, delivered_at, delivered_by, delivery_method
  )
`

/* ── Flow v2 roles (Justin, 2026-12-10): reimbursements are edited only
   by Accounting (uniform_accounting: Rhonda Becvar, Tori Bell); uniform
   admins keep read-only visibility on them. ─────────────────────────── */
const isAccounting = ref(false)
const supervisors = ref<Array<{ id: string; full_name: string }>>([])
async function loadFlowRoles() {
  if (auth.usingDevStub) { isAccounting.value = true; supervisors.value = [{ id: 'dev-sup', full_name: 'Dev Supervisor' }]; return }
  const uid = auth.appUser?.id
  const [{ data: acctRow }, { data: sups }] = await Promise.all([
    uid ? supabase.from('uniform_accounting').select('user_id').eq('user_id', uid).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from('app_users').select('id, full_name').eq('role', 'supervisor').eq('active', true).order('full_name'),
  ])
  isAccounting.value = !!acctRow
  supervisors.value = (sups ?? []) as Array<{ id: string; full_name: string }>
}

/* ── Explicit-choice modal (Justin, 2026-12-10): every destructive or
   two-way decision uses buttons that state exactly what they do —
   never an OK/Cancel pair whose meanings live in the message text. ── */
interface Choice {
  title: string
  body: string
  buttons: Array<{ label: string; kind?: 'primary' | 'danger' | 'plain'; run: () => void | Promise<void> }>
}
const choice = ref<Choice | null>(null)
function openChoice(c: Choice) { choice.value = c }
function closeChoice() { choice.value = null }
async function runChoice(b: Choice['buttons'][number]) {
  await b.run()
  closeChoice()
}

/** Reader-facing wording for the new flow statuses. */
const STATUS_LABEL: Record<string, string> = {
  received: 'at admin', embroidery: 'embroidery', ready: 'ready for pickup',
  out: 'out for delivery', notified: 'notified',
}
const statusLabel = (s: string) => STATUS_LABEL[s] ?? s

/* ── Per-item progress rail (Justin, 2026-12-10): the row reads like a
   tracker — dots for the lane's steps, one primary next-step button. ── */
const ITEM_RANK: Record<string, number> = {
  pending: 0, ordered: 1, received: 2, embroidery: 3, ready: 4, notified: 4, out: 5, delivered: 6,
}
interface RailStep { key: string; label: string; rank: number }
const RAIL_GALLS: RailStep[] = [
  { key: 'pending', label: 'Requested', rank: 0 }, { key: 'ordered', label: 'Ordered', rank: 1 },
  { key: 'received', label: 'At admin', rank: 2 }, { key: 'embroidery', label: 'Embroidery', rank: 3 },
  { key: 'ready', label: 'Ready', rank: 4 }, { key: 'out', label: 'Out', rank: 5 },
  { key: 'delivered', label: 'Delivered', rank: 6 },
]
const RAIL_EMB: RailStep[] = [
  { key: 'pending', label: 'Requested', rank: 0 }, { key: 'embroidery', label: 'Embroidery', rank: 3 },
  { key: 'ready', label: 'Ready', rank: 4 }, { key: 'out', label: 'Out', rank: 5 },
  { key: 'delivered', label: 'Delivered', rank: 6 },
]
const RAIL_OFFICE: RailStep[] = [
  { key: 'pending', label: 'Requested', rank: 0 }, { key: 'ready', label: 'Ready', rank: 4 },
  { key: 'out', label: 'Out', rank: 5 }, { key: 'delivered', label: 'Delivered', rank: 6 },
]
function itemSteps(i: UniformOrderItem): RailStep[] {
  const lane = laneOf(i)
  return lane === 'galls' ? RAIL_GALLS : lane === 'office_embroidery' ? RAIL_EMB : RAIL_OFFICE
}
const itemRank = (i: UniformOrderItem) => ITEM_RANK[i.status] ?? 0
const laneLabel = (i: UniformOrderItem) => {
  const lane = laneOf(i)
  return lane === 'galls' ? 'Galls order' : lane === 'office_embroidery' ? 'Office stock + embroidery' : 'Office stock'
}

async function loadAdmin() {
  if (auth.usingDevStub) {
    await uni.load()
    orders.value = uni.myOrders.value.map((o) => ({
      ...o,
      account: { id: 'dev-acct', name: 'Justin St. John', email: null, current_balance: 161.5, jacket_benefit_used_at: null },
    }))
    accounts.value = uni.account.value ? [uni.account.value] : []
    approvedAll.value = [...uni.approvedItems.value]
    requests.value = []
    loading.value = false
    return
  }
  const [{ data: o }, { data: a }, { data: ap }, { data: rq }] = await Promise.all([
    supabase.from('uniform_orders').select(ORDER_SELECT).order('created_at', { ascending: false }),
    supabase
      .from('uniform_accounts')
      .select('id, user_id, name, email, employee_type, annual_allowance, current_balance, is_admin, active, jacket_benefit_used_at')
      .order('name'),
    supabase
      .from('uniform_approved_items')
      .select('id, name, item_url, price_note, notes, category, sort, active')
      .order('sort')
      .order('name'),
    supabase
      .from('uniform_item_requests')
      .select('id, requested_by_name, item_name, item_url, reason, category, status, decided_by, decided_at, created_at')
      .order('created_at', { ascending: false }),
  ])
  orders.value = (o ?? []) as unknown as AdminOrder[]
  accounts.value = (a ?? []) as UniformAccount[]
  approvedAll.value = (ap ?? []) as UniformApprovedItem[]
  requests.value = (rq ?? []) as AdminRequest[]
  loading.value = false
}
onMounted(async () => {
  await uni.load()
  await Promise.all([loadAdmin(), loadFlowRoles()])
})

/* ── Orders tab: a work queue, not a pile ─────────────────────────────
   Three buckets (Justin, 2026-12-02): "Needs action" = the next move
   is the admin's; "Waiting on Galls" = placed, nothing to do until it
   arrives; "Archived" = delivered/paid/denied/cancelled, collapsed.
   An order sitting in one status past its limit surfaces a prompt so
   lost or backordered items can't vanish for months — an admin note
   (follow-up) snoozes it for two weeks. */
const typeFilter = ref<'all' | 'request' | 'reimbursement'>('all')
const currentYear = new Date().getFullYear()
const yearFilter = ref(currentYear)
const expandedId = ref<string | null>(null)
const savingItem = ref<string | null>(null)
const savingOrder = ref<string | null>(null)
const itemEdits = reactive<Record<string, { final_price: string; tracking_number: string; jacket_benefit: boolean }>>({})
const receiptUrls = reactive<Record<string, string | null>>({})

const orderYears = computed(() => {
  const ys = new Set(orders.value.map((x) => new Date(x.created_at).getFullYear()))
  ys.add(currentYear)
  return [...ys].sort((a, b) => b - a)
})

const FINAL = ['delivered', 'denied', 'cancelled']
function isFinal(i: UniformOrderItem) { return FINAL.includes(i.status) }

/** Days an order may sit in a status before the queue asks about it. */
const STALE_DAYS: Record<string, number> = {
  pending: 7, ordered: 21, received: 7, embroidery: 14, ready: 7, out: 7, notified: 14, approved: 14,
}
const FOLLOWUP_SNOOZE_DAYS = 14
function daysSince(iso: string | null | undefined): number {
  if (!iso) return 0
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)
}
function statusAnchor(o: AdminOrder): string {
  return o.status_changed_at ?? o.created_at
}
/** The admin's next move on this order — null means nothing to do. */
function nextStep(o: AdminOrder): string | null {
  if (o.type === 'reimbursement') {
    if (o.status === 'pending') return isAccounting.value ? 'Review the receipt' : 'Waiting on Accounting'
    if (o.status === 'approved') return isAccounting.value ? 'Issue the payment' : 'Waiting on Accounting'
    return null
  }
  const open = o.uniform_order_items.filter((i) => !isFinal(i))
  const lane = (i: UniformOrderItem) => i.fulfillment ?? (i.is_provided ? 'office' : 'galls')
  if (open.some((i) => i.status === 'pending' && lane(i) === 'galls')) {
    return o.over_allowance && !o.override_mode ? 'Over allowance — review & decide' : 'Price it & place the order'
  }
  if (open.some((i) => i.status === 'pending')) return 'Start the stock items'
  if (open.some((i) => i.status === 'received')) return 'Embroidery or ready?'
  if (open.some((i) => i.status === 'embroidery')) return 'Mark back from embroidery'
  if (open.some((i) => i.status === 'notified')) return 'Hand off & mark delivered'
  if (open.some((i) => i.status === 'ready')) return 'Hand off for delivery'
  if (o.picked_up_at && !o.delivery_confirmed_at) return null /* waiting on confirmation */
  return null
}
function bucketOf(o: AdminOrder): 'action' | 'waiting' | 'archived' {
  if (o.type === 'reimbursement') {
    return o.status === 'pending' || o.status === 'approved' ? 'action' : 'archived'
  }
  if (o.uniform_order_items.length && o.uniform_order_items.every((i) => isFinal(i))) return 'archived'
  return nextStep(o) ? 'action' : 'waiting'
}
/** Days in the current status once past the limit (null = not stale).
 *  A fresh follow-up note snoozes the prompt for two weeks. */
function staleAge(o: AdminOrder): number | null {
  const limit = STALE_DAYS[o.status]
  if (!limit || bucketOf(o) === 'archived') return null
  const age = daysSince(statusAnchor(o))
  if (age < limit) return null
  if (o.followed_up_at && daysSince(o.followed_up_at) < FOLLOWUP_SNOOZE_DAYS) return null
  return age
}
/* ── Order search (Justin, 2026-12-02): employee, item, Galls order
   number, tracking number, status, notes — plus a date range. An
   active search spans ALL years and opens the archived bucket, so an
   old order is findable without flipping filters. */
const orderSearch = ref('')
const dateFrom = ref('')
const dateTo = ref('')
const searching = computed(() => !!orderSearch.value.trim() || !!dateFrom.value || !!dateTo.value)
function matchesSearch(o: AdminOrder): boolean {
  const day = o.created_at.slice(0, 10)
  if (dateFrom.value && day < dateFrom.value) return false
  if (dateTo.value && day > dateTo.value) return false
  const q = orderSearch.value.trim().toLowerCase()
  if (!q) return true
  const hay = [
    o.account?.name, o.account?.email, o.galls_order_no, o.notes, o.follow_up_note,
    o.status, o.type === 'request' ? 'galls' : 'reimbursement',
    ...o.uniform_order_items.flatMap((i) => [i.item_name, i.tracking_number, i.size, i.status]),
  ].filter(Boolean).join(' ').toLowerCase()
  return q.split(/\s+/).every((w) => hay.includes(w))
}

/* Sort applies to every bucket; oldest-in-status first is the
   work-queue default. */
type SortMode = 'oldest' | 'newest' | 'status' | 'employee'
const sortMode = ref<SortMode>('oldest')
const STATUS_RANK: Record<string, number> = {
  pending: 0, approved: 1, received: 2, embroidery: 3, ready: 3, notified: 3, out: 4, ordered: 4,
  delivered: 5, issued: 6, denied: 7, cancelled: 8,
}
const COMPARATORS: Record<SortMode, (a: AdminOrder, b: AdminOrder) => number> = {
  oldest: (a, b) => statusAnchor(a).localeCompare(statusAnchor(b)),
  newest: (a, b) => statusAnchor(b).localeCompare(statusAnchor(a)),
  status: (a, b) =>
    (STATUS_RANK[a.status] ?? 99) - (STATUS_RANK[b.status] ?? 99) ||
    statusAnchor(a).localeCompare(statusAnchor(b)),
  employee: (a, b) =>
    (a.account?.name ?? '').localeCompare(b.account?.name ?? '') ||
    statusAnchor(a).localeCompare(statusAnchor(b)),
}

const queue = computed(() => {
  const base = orders.value
    .filter((x) => searching.value || new Date(x.created_at).getFullYear() === yearFilter.value)
    .filter((x) => typeFilter.value === 'all' || x.type === typeFilter.value)
    .filter(matchesSearch)
  const cmp = COMPARATORS[sortMode.value]
  return {
    action: base.filter((o) => bucketOf(o) === 'action').sort(cmp),
    waiting: base.filter((o) => bucketOf(o) === 'waiting').sort(cmp),
    archived: base.filter((o) => bucketOf(o) === 'archived').sort(cmp),
  }
})
const actionCount = computed(() => orders.value.filter((o) => bucketOf(o) === 'action').length)
const showArchived = ref(false)
interface QueueSection {
  key: 'action' | 'waiting' | 'archived'
  label: string
  sub: string
  orders: AdminOrder[]
  empty: string
}
const sections = computed<QueueSection[]>(() => [
  { key: 'action', label: 'Needs action', sub: 'The next move is yours.', orders: queue.value.action, empty: 'Queue’s clear — nothing waiting on you.' },
  { key: 'waiting', label: 'Waiting on Galls', sub: 'Placed and on the way. Anything that sits too long gets flagged below.', orders: queue.value.waiting, empty: 'No open Galls orders.' },
  { key: 'archived', label: 'Archived', sub: 'Delivered, paid out, denied or cancelled.', orders: queue.value.archived, empty: 'Nothing archived this year.' },
])

async function addFollowUp(o: AdminOrder) {
  const note = window.prompt(
    `${o.account?.name ?? 'This order'} — ${daysSince(statusAnchor(o))} days in “${o.status}”.\nWhat’s the latest? (e.g. backordered until January; lost — reordered; waiting on Galls)`,
    o.follow_up_note ?? '',
  )
  if (note === null) return
  const now = new Date().toISOString()
  if (!auth.usingDevStub)
    await supabase.from('uniform_orders').update({ follow_up_note: note.trim() || null, followed_up_at: now }).eq('id', o.id)
  o.follow_up_note = note.trim() || null
  o.followed_up_at = now
}
function confirmedTotal(o: AdminOrder) { return o.uniform_order_items.reduce((s, i) => s + Number(i.final_price ?? 0), 0) }
function reimbTotal(o: AdminOrder) { return o.uniform_order_items.reduce((s, i) => s + Number(i.amount ?? 0), 0) }
function canCancel(o: AdminOrder) { return o.uniform_order_items.every((i) => i.status === 'pending') }

async function toggleOrder(o: AdminOrder) {
  if (expandedId.value === o.id) { expandedId.value = null; return }
  expandedId.value = o.id
  for (const i of o.uniform_order_items) {
    if (!itemEdits[i.id]) {
      itemEdits[i.id] = {
        final_price: i.final_price != null ? String(i.final_price) : '',
        tracking_number: i.tracking_number ?? '',
        jacket_benefit: !!(i.is_jacket && !o.account?.jacket_benefit_used_at),
      }
    }
  }
  if (orderNoEdits[o.id] === undefined) orderNoEdits[o.id] = o.galls_order_no ?? ''
  /* Reimbursements carry the employee's receipt; Galls requests can
     carry the admin-uploaded order confirmation — sign either. */
  if (o.receipt_path && receiptUrls[o.id] === undefined && !auth.usingDevStub) {
    receiptUrls[o.id] = null
    const { data } = await supabase.storage.from('uniform-receipts').createSignedUrl(o.receipt_path, 3600)
    receiptUrls[o.id] = data?.signedUrl ?? null
  }
}

/* ── Galls order number + order receipt (Justin, 2026-12-02) ──────── */
const orderNoEdits = reactive<Record<string, string>>({})
async function saveOrderNo(o: AdminOrder) {
  const v = (orderNoEdits[o.id] ?? '').trim()
  if (v === (o.galls_order_no ?? '')) return
  if (!auth.usingDevStub) {
    const { error } = await supabase.from('uniform_orders').update({ galls_order_no: v || null }).eq('id', o.id)
    if (error) { window.alert('Couldn’t save the order number — try again.'); return }
  }
  o.galls_order_no = v || null
}
const uploadingReceipt = ref<string | null>(null)
async function uploadOrderReceipt(o: AdminOrder, e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  if (auth.usingDevStub) { window.alert('Dev preview — uploads need the live portal.'); input.value = ''; return }
  uploadingReceipt.value = o.id
  try {
    const ext = (file.name.split('.').pop() || 'pdf').toLowerCase()
    /* ADMIN-ONLY prefix (Justin, 2026-12-02): bulk Galls orders can
       cover several employees, so the confirmation never goes under
       an account folder — the own-read storage policy only matches
       account-id prefixes, so this stays admin-readable only. */
    const path = `admin-galls/${o.id}-${Date.now()}.${ext}`
    const { error } = await supabase.storage.from('uniform-receipts').upload(path, file, { upsert: true })
    if (error) throw error
    const { error: e2 } = await supabase.from('uniform_orders').update({ receipt_path: path }).eq('id', o.id)
    if (e2) throw e2
    o.receipt_path = path
    const { data } = await supabase.storage.from('uniform-receipts').createSignedUrl(path, 3600)
    receiptUrls[o.id] = data?.signedUrl ?? null
  } catch {
    window.alert('Upload failed — nothing was saved; try again.')
  } finally {
    uploadingReceipt.value = null
    input.value = ''
  }
}

/* Order status derived from its items — slowest open lane wins. */
async function syncOrderStatus(o: AdminOrder) {
  const items = o.uniform_order_items
  let s = o.status
  const all = (st: string[]) => items.every((i) => st.includes(i.status))
  const FINALS = ['delivered', 'denied', 'cancelled']
  if (items.every((i) => i.status === 'delivered')) s = 'delivered'
  else if (all(FINALS)) s = 'delivered'
  else if (all(['out', ...FINALS])) s = 'out'
  else if (all(['ready', 'out', 'notified', ...FINALS])) s = 'ready'
  else if (all(['embroidery', 'ready', 'out', 'notified', ...FINALS])) s = 'embroidery'
  else if (all(['received', 'embroidery', 'ready', 'out', 'notified', ...FINALS])) s = 'received'
  else if (items.some((i) => ['ordered', 'received', 'embroidery', 'ready', 'out', 'notified', 'delivered'].includes(i.status))) s = 'ordered'
  else if (all(['denied', 'cancelled'])) s = 'denied'
  if (s !== o.status) {
    o.status = s
    /* Mirror the DB trigger: a real status move restarts the stale
       clock and clears the follow-up note. */
    o.status_changed_at = new Date().toISOString()
    o.followed_up_at = null
    o.follow_up_note = null
    if (!auth.usingDevStub) await supabase.from('uniform_orders').update({ status: s }).eq('id', o.id)
  }
}

async function applyTx(accountId: string, amount: number, type: 'debit' | 'credit', note: string, orderId?: string, lineItemId?: string) {
  if (auth.usingDevStub) return true
  const { error } = await supabase.rpc('uniform_apply_transaction', {
    p_account_id: accountId, p_amount: amount, p_type: type, p_note: note,
    p_order_id: orderId ?? null, p_line_item_id: lineItemId ?? null,
  })
  return !error
}

/** What this item would deduct at the typed price (half with the jacket
 *  benefit), or null while the price box is empty/invalid. Drives the
 *  before→after balance preview and the negative-balance stop. */
function orderDeduct(o: AdminOrder, i: UniformOrderItem): number | null {
  const edit = itemEdits[i.id]
  if (!edit) return null
  const price = parseFloat(edit.final_price)
  if (!Number.isFinite(price) || price <= 0) return null
  const useBenefit = !!(edit.jacket_benefit && i.is_jacket && !o.account?.jacket_benefit_used_at)
  return useBenefit ? Math.round((price / 2) * 100) / 100 : price
}

/** The item's fulfillment lane (legacy rows fall back on is_provided). */
function laneOf(i: UniformOrderItem): string {
  return i.fulfillment ?? (i.is_provided ? 'office' : 'galls')
}

async function markOrdered(o: AdminOrder, i: UniformOrderItem) {
  const edit = itemEdits[i.id]
  const price = parseFloat(edit.final_price)
  if (!edit.final_price || !Number.isFinite(price) || price <= 0) {
    window.alert('Enter the final price before marking as ordered.')
    return
  }
  const useBenefit = !!(edit.jacket_benefit && i.is_jacket && !o.account?.jacket_benefit_used_at)
  const deduct = useBenefit ? Math.round((price / 2) * 100) / 100 : price
  const before = Number(o.account?.current_balance ?? 0)
  /* Over allowance: admin decides explicitly how the overage is handled.
     Two self-describing buttons — the ledger and the employee notice
     both follow exactly the one chosen (Justin, 2026-12-10). */
  if (o.account && before - deduct < 0) {
    const short = Math.round((deduct - before) * 100) / 100
    openChoice({
      title: `Over allowance — ${o.account.name}`,
      body:
        `This deduction is $${fmtMoney(deduct)}, but ${o.account.name} has $${fmtMoney(before)} left. ` +
        `Ordering it needs an explicit decision on the extra $${fmtMoney(short)}. ` +
        `The employee is emailed exactly what you choose.`,
      buttons: [
        {
          label: `Order it — carry -$${fmtMoney(short)} into next year's allowance`,
          kind: 'primary',
          run: () => orderItem(o, i, price, useBenefit, deduct, { mode: 'carry_negative', short }),
        },
        {
          label: `Order it — deduct to $0 and record $${fmtMoney(short)} owed outside the allowance`,
          kind: 'primary',
          run: () => orderItem(o, i, price, useBenefit, Math.min(deduct, before), { mode: 'zero_out', short }),
        },
        { label: 'Go back — don’t order yet', kind: 'plain', run: () => {} },
      ],
    })
    return
  }
  await orderItem(o, i, price, useBenefit, deduct, null)
}

async function orderItem(
  o: AdminOrder, i: UniformOrderItem, price: number, useBenefit: boolean, deduct: number,
  override: { mode: 'carry_negative' | 'zero_out'; short: number } | null,
) {
  closeChoice()
  const edit = itemEdits[i.id]
  savingItem.value = i.id
  try {
    if (!auth.usingDevStub) {
      const { error } = await supabase
        .from('uniform_order_items')
        .update({ status: 'ordered', final_price: price, tracking_number: edit.tracking_number || null, jacket_benefit: useBenefit })
        .eq('id', i.id)
      if (error) throw error
      const note = override
        ? `Galls order — ${i.item_name} (admin override: ${override.mode === 'carry_negative' ? `balance carried -$${override.short.toFixed(2)}` : `deducted to $0; $${override.short.toFixed(2)} owed outside allowance`} by ${adminName.value || 'admin'})`
        : useBenefit
          ? `Galls order — ${i.item_name} (first jacket: company covered $${(price - deduct).toFixed(2)} of $${price.toFixed(2)})`
          : `Galls order — ${i.item_name}`
      if (deduct > 0) {
        const { error: txErr } = await supabase.rpc('uniform_apply_transaction', {
          p_account_id: o.account_id, p_amount: deduct, p_type: 'debit', p_note: note,
          p_order_id: o.id, p_line_item_id: i.id,
          p_allow_negative: override?.mode === 'carry_negative',
        })
        if (txErr) throw txErr
      }
      if (override) {
        await supabase.from('uniform_orders').update({
          override_mode: override.mode, over_amount: override.short,
          override_by: adminName.value || 'Admin', override_at: new Date().toISOString(),
        }).eq('id', o.id)
        Object.assign(o, { override_mode: override.mode, over_amount: override.short })
      }
      if (useBenefit) {
        const usedAt = new Date().toISOString()
        await supabase.from('uniform_accounts').update({ jacket_benefit_used_at: usedAt }).eq('id', o.account_id)
        if (o.account) o.account.jacket_benefit_used_at = usedAt
      }
    }
    Object.assign(i, { status: 'ordered', final_price: price, tracking_number: edit.tracking_number || null, jacket_benefit: useBenefit })
    if (o.account) o.account.current_balance = Number(o.account.current_balance) - deduct
    await syncOrderStatus(o)
  } catch {
    window.alert('Failed to save — nothing was deducted twice; reload and check the ledger.')
  } finally {
    savingItem.value = null
  }
}

/** One item moves to the given status (lane steps are plain updates). */
async function moveItem(o: AdminOrder, i: UniformOrderItem, status: string, extra: Record<string, unknown> = {}) {
  savingItem.value = i.id
  try {
    const patch = { status, ...extra }
    if (!auth.usingDevStub) {
      const { error } = await supabase.from('uniform_order_items').update(patch).eq('id', i.id)
      if (error) throw error
    }
    Object.assign(i, patch)
    await syncOrderStatus(o)
  } catch {
    window.alert('Failed to save — reload and retry.')
  } finally {
    savingItem.value = null
  }
}

/* Laurel can correct a wrongly-finalized item (e.g. marked delivered
   but it is actually going out for embroidery) on her own — explicit
   buttons, clears the delivery stamps, pulls the order back out of
   the archive (Justin, 2026-12-11). */
function fixItemStatus(o: AdminOrder, i: UniformOrderItem) {
  const move = (status: string) => async () => {
    closeChoice()
    await moveItem(o, i, status, {
      delivered_at: null, delivered_by: null, delivery_method: null, denial_reason: null,
    })
  }
  const lane = laneOf(i)
  const buttons: Choice['buttons'] = []
  if (lane === 'galls') buttons.push({ label: 'It is at admin — received from Galls', kind: 'primary', run: move('received') })
  buttons.push({ label: 'It is out for embroidery', kind: 'primary', run: move('embroidery') })
  buttons.push({ label: 'It is ready for pickup', kind: 'primary', run: move('ready') })
  buttons.push({ label: 'Reopen as requested — start its flow over', kind: 'primary', run: move('pending') })
  buttons.push({ label: 'Go back — leave it as is', kind: 'plain', run: () => {} })
  openChoice({
    title: `Fix “${i.item_name}”`,
    body: `It is marked “${statusLabel(i.status)}”. Pick where the item actually is: the delivery record is cleared and the order moves back into the working queue.`,
    buttons,
  })
}

async function markReceived(o: AdminOrder, i: UniformOrderItem) {
  const edit = itemEdits[i.id]
  await moveItem(o, i, 'received', edit?.tracking_number ? { tracking_number: edit.tracking_number } : {})
}
/* Office-stock lanes: polos go out for embroidery, undershirts are
   pulled straight to ready. Both at $0 — no ledger transaction. */
const sendToEmbroidery = (o: AdminOrder, i: UniformOrderItem) =>
  moveItem(o, i, 'embroidery', i.final_price == null ? { final_price: 0 } : {})
const backFromEmbroidery = (o: AdminOrder, i: UniformOrderItem) => moveItem(o, i, 'ready')
const markReadyDirect = (o: AdminOrder, i: UniformOrderItem) =>
  moveItem(o, i, 'ready', i.final_price == null && laneOf(i) !== 'galls' ? { final_price: 0 } : {})

/* ── Hand-off (Justin, 2026-12-10): who physically took the items.
   Named supervisor → items go 'out', both parties are emailed and can
   confirm; employee walk-in → delivered + archived on the spot. ──── */
const pickupOrder = ref<AdminOrder | null>(null)
const pickupSupervisorId = ref('')
function openPickup(o: AdminOrder) {
  pickupOrder.value = o
  pickupSupervisorId.value = ''
}
function readyItems(o: AdminOrder) {
  return o.uniform_order_items.filter((i) => i.status === 'ready' || i.status === 'notified')
}
async function recordSupervisorPickup() {
  const o = pickupOrder.value
  const sup = supervisors.value.find((s) => s.id === pickupSupervisorId.value)
  if (!o || !sup) return
  savingOrder.value = o.id
  try {
    const now = new Date().toISOString()
    if (!auth.usingDevStub) {
      const ids = readyItems(o).map((i) => i.id)
      const { error } = await supabase.from('uniform_order_items').update({ status: 'out' }).in('id', ids)
      if (error) throw error
      const { error: e2 } = await supabase.from('uniform_orders').update({
        picked_up_by: sup.full_name, picked_up_supervisor_user_id: sup.id,
        picked_up_at: now, picked_up_recorded_by: adminName.value || 'Admin', status: 'out',
      }).eq('id', o.id)
      if (e2) throw e2
    }
    for (const i of readyItems(o)) i.status = 'out'
    Object.assign(o, { picked_up_by: sup.full_name, picked_up_supervisor_user_id: sup.id, picked_up_at: now, status: 'out' })
    pickupOrder.value = null
  } catch {
    window.alert('Failed to record the pickup — reload and retry.')
  } finally {
    savingOrder.value = null
  }
}
async function recordEmployeeWalkIn() {
  const o = pickupOrder.value
  if (!o) return
  savingOrder.value = o.id
  try {
    const now = new Date().toISOString()
    if (!auth.usingDevStub) {
      const ids = readyItems(o).map((i) => i.id)
      const { error } = await supabase.from('uniform_order_items').update({
        status: 'delivered', delivered_at: now, delivered_by: adminName.value || 'Admin', delivery_method: 'picked_up_by_employee',
      }).in('id', ids)
      if (error) throw error
      const { error: e2 } = await supabase.from('uniform_orders').update({
        picked_up_by: o.account?.name ?? 'Employee', picked_up_at: now,
        picked_up_recorded_by: adminName.value || 'Admin',
        delivery_confirmed_at: now, delivery_confirmed_by: `admin — ${adminName.value || 'Admin'} (employee walk-in)`,
      }).eq('id', o.id)
      if (e2) throw e2
    }
    for (const i of readyItems(o)) Object.assign(i, { status: 'delivered', delivered_at: now, delivered_by: adminName.value || 'Admin', delivery_method: 'picked_up_by_employee' })
    Object.assign(o, { picked_up_at: now, delivery_confirmed_at: now })
    await syncOrderStatus(o)
    pickupOrder.value = null
  } catch {
    window.alert('Failed to save — reload and retry.')
  } finally {
    savingOrder.value = null
  }
}
/** Laurel closes out an unconfirmed hand-off herself (7-day follow-up). */
async function adminConfirmDelivery(o: AdminOrder) {
  savingOrder.value = o.id
  try {
    if (!auth.usingDevStub) {
      const { error } = await supabase.rpc('uniform_confirm_delivery', { p_order_id: o.id })
      if (error) throw error
    }
    const now = new Date().toISOString()
    for (const i of o.uniform_order_items) if (i.status === 'out') Object.assign(i, { status: 'delivered', delivered_at: now })
    Object.assign(o, { delivery_confirmed_at: now, status: 'delivered' })
  } catch {
    window.alert('Failed to confirm — reload and retry.')
  } finally {
    savingOrder.value = null
  }
}

/* Prompt-based steps (delivered / issued / deny) keep the legacy
   record fields but use window.prompt — lighter than modals. */
function markDelivered(o: AdminOrder, i: UniformOrderItem) {
  const finish = async (method: string) => {
    closeChoice()
    const now = new Date().toISOString()
    if (!auth.usingDevStub)
      await supabase.from('uniform_order_items')
        .update({ status: 'delivered', delivered_at: now, delivered_by: adminName.value || 'Admin', delivery_method: method })
        .eq('id', i.id)
    Object.assign(i, { status: 'delivered', delivered_at: now, delivered_by: adminName.value || 'Admin', delivery_method: method })
    await syncOrderStatus(o)
  }
  openChoice({
    title: `Mark “${i.item_name}” delivered`,
    body: 'Record how this item reached the employee.',
    buttons: [
      { label: 'The employee picked it up at admin', kind: 'primary', run: () => finish('picked_up') },
      { label: 'It was delivered to the employee', kind: 'primary', run: () => finish('delivered_to_employee') },
      { label: 'Go back', kind: 'plain', run: () => {} },
    ],
  })
}
async function denyItem(o: AdminOrder, i: UniformOrderItem) {
  const reason = window.prompt(`Deny "${i.item_name}" — reason (optional):`, '')
  if (reason === null) return
  if (!auth.usingDevStub)
    await supabase.from('uniform_order_items').update({ status: 'denied', denial_reason: reason || null }).eq('id', i.id)
  Object.assign(i, { status: 'denied', denial_reason: reason || null })
  await syncOrderStatus(o)
}
async function approveReimb(o: AdminOrder) {
  savingOrder.value = o.id
  try {
    const total = reimbTotal(o)
    const before = Number(o.account?.current_balance ?? 0)
    if (o.account && before - total < 0) {
      window.alert(
        `Not enough allowance — ${o.account.name} has $${fmtMoney(before)} and this reimbursement is ` +
          `$${fmtMoney(total)} (balance would land at -$${fmtMoney(total - before)}). ` +
          `Balances can't go negative: deny it, or adjust the balance first on the Employees tab.`,
      )
      savingOrder.value = null
      return
    }
    if (!auth.usingDevStub) {
      const { error } = await supabase.from('uniform_orders').update({ status: 'approved', balance_deducted: true }).eq('id', o.id)
      if (error) throw error
      await supabase.from('uniform_order_items').update({ status: 'approved' }).eq('order_id', o.id)
      if (!(await applyTx(o.account_id, total, 'debit', 'Reimbursement approved', o.id))) throw new Error('tx failed')
    }
    o.status = 'approved'
    o.balance_deducted = true
    for (const i of o.uniform_order_items) i.status = 'approved'
    if (o.account) o.account.current_balance = Number(o.account.current_balance) - total
  } catch {
    window.alert('Failed to approve — reload and check the ledger before retrying.')
  } finally {
    savingOrder.value = null
  }
}
async function denyReimb(o: AdminOrder) {
  const reason = window.prompt('Deny this reimbursement — reason (optional):', '')
  if (reason === null) return
  if (!auth.usingDevStub) {
    await supabase.from('uniform_orders').update({ status: 'denied', denial_reason: reason || null }).eq('id', o.id)
    await supabase.from('uniform_order_items').update({ status: 'denied' }).eq('order_id', o.id)
  }
  o.status = 'denied'
  o.denial_reason = reason || null
  for (const i of o.uniform_order_items) i.status = 'denied'
}
async function markIssued(o: AdminOrder) {
  const method = window.prompt('Payment method — check / direct_deposit / cash:', 'check')
  if (!method?.trim()) return
  const now = new Date().toISOString()
  const patch = {
    status: 'issued', reimbursement_issued_at: now,
    reimbursement_issued_by: adminName.value || 'Admin', reimbursement_method: method.trim(),
  }
  if (!auth.usingDevStub) await supabase.from('uniform_orders').update(patch).eq('id', o.id)
  Object.assign(o, patch)
}
function cancelOrder(o: AdminOrder) {
  openChoice({
    title: `Cancel ${o.account?.name ?? 'this'} order?`,
    body: 'Every item on it is marked cancelled. Nothing has been deducted, so no refund is needed.',
    buttons: [
      {
        label: 'Cancel the entire order', kind: 'danger',
        run: async () => {
          closeChoice()
          if (!auth.usingDevStub) {
            await supabase.from('uniform_orders').update({ status: 'cancelled' }).eq('id', o.id)
            await supabase.from('uniform_order_items').update({ status: 'cancelled' }).eq('order_id', o.id)
          }
          o.status = 'cancelled'
          for (const i of o.uniform_order_items) i.status = 'cancelled'
        },
      },
      { label: 'Keep the order', kind: 'plain', run: () => {} },
    ],
  })
}
function deleteOrder(o: AdminOrder) {
  if (new Date(o.created_at).getFullYear() < currentYear) {
    window.alert('This order belongs to a prior allowance year — archived records are view-only.')
    return
  }
  openChoice({
    title: `Delete this ${o.type === 'request' ? 'Galls request' : 'reimbursement'}?`,
    body: `${o.account?.name ?? 'This employee'}'s record is permanently removed and any ledger deduction is refunded first. This cannot be undone.`,
    buttons: [
      { label: 'Delete permanently — refund the ledger', kind: 'danger', run: () => { closeChoice(); void doDeleteOrder(o) } },
      { label: 'Keep the record', kind: 'plain', run: () => {} },
    ],
  })
}
async function doDeleteOrder(o: AdminOrder) {
  try {
    if (!auth.usingDevStub) {
      // Refund exactly what the ledger debited for this order.
      const { data: txs } = await supabase
        .from('uniform_allowance_transactions')
        .select('amount, type')
        .eq('order_id', o.id)
      const refund = Math.round(((txs ?? []).reduce((s, t) => s + (t.type === 'debit' ? Number(t.amount) : -Number(t.amount)), 0)) * 100) / 100
      if (refund > 0 && !(await applyTx(o.account_id, refund, 'credit', 'Order deleted — balance reversed', o.id))) {
        throw new Error('refund failed')
      }
      if (o.uniform_order_items.some((i) => i.jacket_benefit)) {
        await supabase.from('uniform_accounts').update({ jacket_benefit_used_at: null }).eq('id', o.account_id)
      }
      await supabase.from('uniform_order_items').delete().eq('order_id', o.id)
      await supabase.from('uniform_orders').delete().eq('id', o.id)
    }
    orders.value = orders.value.filter((x) => x.id !== o.id)
    expandedId.value = null
  } catch {
    window.alert('Delete failed — reload and check the ledger before retrying.')
  }
}

/* ── Employees tab ────────────────────────────────────────────────── */
const empSearch = ref('')
const empStatus = ref<'active' | 'inactive' | 'all'>('active')
const filteredAccounts = computed(() =>
  accounts.value
    .filter((a) => (empStatus.value === 'all' ? true : empStatus.value === 'active' ? a.active : !a.active))
    .filter((a) => {
      const q = empSearch.value.trim().toLowerCase()
      if (!q) return true
      return a.name.toLowerCase().includes(q) || (a.email ?? '').toLowerCase().includes(q)
    }),
)
async function editAccount(a: UniformAccount) {
  const balanceStr = window.prompt(
    `${a.name} — set current balance (was $${fmtMoney(a.current_balance)}).\nA ledger adjustment is recorded for the difference.`,
    String(a.current_balance),
  )
  if (balanceStr === null) return
  const target = parseFloat(balanceStr)
  if (!Number.isFinite(target) || target < 0) { window.alert('Enter a valid amount.'); return }
  const diff = Math.round((target - Number(a.current_balance)) * 100) / 100
  if (diff === 0) return
  const ok = await applyTx(a.id, Math.abs(diff), diff > 0 ? 'credit' : 'debit', `Manual balance adjustment by ${adminName.value || 'admin'}`)
  if (!ok) { window.alert('Adjustment failed.'); return }
  a.current_balance = target
}
function toggleAccountActive(a: UniformAccount) {
  openChoice({
    title: `${a.active ? 'Deactivate' : 'Activate'} ${a.name}?`,
    body: a.active
      ? 'A deactivated account can no longer shop or submit requests; history stays intact.'
      : 'The account becomes active again and can shop and submit requests.',
    buttons: [
      {
        label: a.active ? `Deactivate ${a.name}` : `Activate ${a.name}`, kind: a.active ? 'danger' : 'primary',
        run: async () => {
          closeChoice()
          if (!auth.usingDevStub) await supabase.from('uniform_accounts').update({ active: !a.active }).eq('id', a.id)
          a.active = !a.active
        },
      },
      { label: 'Go back', kind: 'plain', run: () => {} },
    ],
  })
}

/* ── Per-employee history (Justin, 2026-12-08): every order and
   reimbursement for one account, any year, plus the ledger. ─────── */
interface LedgerRow { id: string; created_at: string; amount: number; type: string; note: string | null }
const historyAccount = ref<UniformAccount | null>(null)
const historyLedger = ref<LedgerRow[]>([])
const historyLedgerLoading = ref(false)
const historyOrders = computed(() =>
  historyAccount.value
    ? orders.value
        .filter((o) => o.account_id === historyAccount.value!.id)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
    : [],
)
async function openHistory(a: UniformAccount) {
  historyAccount.value = a
  historyLedger.value = []
  if (auth.usingDevStub) return
  historyLedgerLoading.value = true
  const { data } = await supabase
    .from('uniform_allowance_transactions')
    .select('id, created_at, amount, type, note')
    .eq('account_id', a.id)
    .order('created_at', { ascending: false })
    .limit(200)
  historyLedger.value = (data ?? []) as LedgerRow[]
  historyLedgerLoading.value = false
}
function orderTotal(o: AdminOrder): number {
  return o.type === 'reimbursement' ? reimbTotal(o) : confirmedTotal(o)
}

/* ── Reopen a reimbursement closed incorrectly (Justin, 2026-12-08):
   issued → approved (payment un-recorded, deduction stays);
   approved → pending (deduction reversed on the ledger);
   denied → pending. Prior allowance years stay closed. ──────────── */
function reopenReimb(o: AdminOrder) {
  if (o.type !== 'reimbursement' || !isAccounting.value) return
  if (new Date(o.created_at).getFullYear() < currentYear) {
    window.alert('This reimbursement belongs to a prior allowance year — archived records stay closed.')
    return
  }
  if (o.status === 'issued') {
    openChoice({
      title: 'Reopen this payment?',
      body: 'It goes back to “approved” — the balance deduction stays, and you can mark it paid again (or reopen once more to reverse the deduction).',
      buttons: [
        {
          label: 'Reopen — back to approved', kind: 'primary',
          run: async () => {
            closeChoice()
            const patch = { status: 'approved', reimbursement_issued_at: null, reimbursement_issued_by: null, reimbursement_method: null }
            if (!auth.usingDevStub) {
              const { error } = await supabase.from('uniform_orders').update(patch).eq('id', o.id)
              if (error) { window.alert('Reopen failed — reload and retry.'); return }
            }
            Object.assign(o, patch)
          },
        },
        { label: 'Leave it paid', kind: 'plain', run: () => {} },
      ],
    })
    return
  }
  if (o.status === 'approved') {
    const total = reimbTotal(o)
    openChoice({
      title: 'Reopen to pending?',
      body: `The $${fmtMoney(total)} deduction is reversed on the ledger and the request goes back for review.`,
      buttons: [
        { label: `Reopen — reverse the $${fmtMoney(total)} deduction`, kind: 'primary', run: () => { closeChoice(); void reopenApprovedReimb(o, total) } },
        { label: 'Leave it approved', kind: 'plain', run: () => {} },
      ],
    })
    return
  }
  if (o.status === 'denied') {
    openChoice({
      title: 'Reopen this denied reimbursement?',
      body: 'It goes back to “pending” for a fresh review.',
      buttons: [
        {
          label: 'Reopen — back to pending', kind: 'primary',
          run: async () => {
            closeChoice()
            if (!auth.usingDevStub) {
              const { error } = await supabase.from('uniform_orders').update({ status: 'pending', denial_reason: null }).eq('id', o.id)
              if (error) { window.alert('Reopen failed — reload and retry.'); return }
              await supabase.from('uniform_order_items').update({ status: 'pending' }).eq('order_id', o.id)
            }
            o.status = 'pending'
            o.denial_reason = null
            for (const i of o.uniform_order_items) i.status = 'pending'
          },
        },
        { label: 'Leave it denied', kind: 'plain', run: () => {} },
      ],
    })
  }
}
async function reopenApprovedReimb(o: AdminOrder, total: number) {
  {
    try {
      if (!auth.usingDevStub) {
        if (!(await applyTx(o.account_id, total, 'credit', 'Reimbursement reopened — deduction reversed', o.id))) throw new Error('tx failed')
        const { error } = await supabase.from('uniform_orders').update({ status: 'pending', balance_deducted: false }).eq('id', o.id)
        if (error) throw error
        await supabase.from('uniform_order_items').update({ status: 'pending' }).eq('order_id', o.id)
      }
      o.status = 'pending'
      o.balance_deducted = false
      for (const i of o.uniform_order_items) i.status = 'pending'
      if (o.account) o.account.current_balance = Number(o.account.current_balance) + total
      const acct = accounts.value.find((a) => a.id === o.account_id)
      if (acct) acct.current_balance = Number(acct.current_balance) + total
    } catch {
      window.alert('Reopen failed — reload and check the ledger before retrying.')
    }
  }
}

/* ── Approved items tab ───────────────────────────────────────────── */
async function addApprovedItem() {
  const name = window.prompt('Item name:', '')
  if (!name?.trim()) return
  const url = window.prompt('Galls link (optional):', '') ?? ''
  const row = { name: name.trim(), item_url: url.trim() || null, price_note: null, notes: null, category: 'jacket', sort: 100, active: true, provided: false, max_per_order: null }
  if (auth.usingDevStub) {
    approvedAll.value = [...approvedAll.value, { id: `dev-${Date.now()}`, ...row }]
    return
  }
  const { data } = await supabase.from('uniform_approved_items').insert(row).select('id').single()
  if (data) approvedAll.value = [...approvedAll.value, { id: data.id, ...row }]
}
async function toggleItemActive(it: UniformApprovedItem) {
  if (!auth.usingDevStub) await supabase.from('uniform_approved_items').update({ active: !it.active }).eq('id', it.id)
  it.active = !it.active
}
function deleteApprovedItem(it: UniformApprovedItem) {
  openChoice({
    title: `Remove “${it.name}”?`,
    body: 'It comes off the approved list and out of the shop immediately. Past orders are unaffected.',
    buttons: [
      {
        label: 'Remove it from the list', kind: 'danger',
        run: async () => {
          closeChoice()
          if (!auth.usingDevStub) await supabase.from('uniform_approved_items').delete().eq('id', it.id)
          approvedAll.value = approvedAll.value.filter((x) => x.id !== it.id)
        },
      },
      { label: 'Keep it', kind: 'plain', run: () => {} },
    ],
  })
}

/* ── Requests tab ─────────────────────────────────────────────────── */
function decideRequest(r: AdminRequest, approve: boolean) {
  openChoice({
    title: approve ? `Approve “${r.item_name}”?` : `Deny “${r.item_name}”?`,
    body: approve
      ? 'It is added to the approved list and shows in the shop immediately. The requester is notified.'
      : 'The requester is notified that it was not approved.',
    buttons: [
      {
        label: approve ? 'Approve — add to the shop' : 'Deny the request',
        kind: approve ? 'primary' : 'danger',
        run: async () => { closeChoice(); await doDecideRequest(r, approve) },
      },
      { label: 'Go back', kind: 'plain', run: () => {} },
    ],
  })
}

async function doDecideRequest(r: AdminRequest, approve: boolean) {
  const now = new Date().toISOString()
  if (!auth.usingDevStub) {
    const { data: claimed } = await supabase
      .from('uniform_item_requests')
      .update({ status: approve ? 'approved' : 'denied', decided_by: adminName.value || 'Admin', decided_at: now })
      .eq('id', r.id)
      .eq('status', 'pending')
      .select('id')
    if (!claimed?.length) { window.alert('Already decided elsewhere — reload.'); return }
    if (approve) {
      await supabase.from('uniform_approved_items').insert({
        name: r.item_name, item_url: r.item_url, category: r.category || 'jacket',
        notes: `Requested by ${r.requested_by_name}; approved by ${adminName.value || 'Admin'}`,
      })
    }
  }
  r.status = approve ? 'approved' : 'denied'
  r.decided_by = adminName.value || 'Admin'
  r.decided_at = now
  if (approve) await loadAdmin()
}
</script>

<template>
  <div class="uad">
    <nav class="uad__crumbs">
      <RouterLink to="/uniforms" class="uad__crumb">Uniforms</RouterLink>
      <span class="uad__crumb-sep">/</span>
      <span class="uad__crumb uad__crumb--here">Admin</span>
    </nav>

    <p v-if="denied" class="uad__denied">The uniform admin panel is for uniform program admins.</p>

    <template v-else>
      <header class="uad__head">
        <h1 class="uad__title display">Uniform Admin</h1>
        <span v-if="actionCount" class="uad__pending">{{ actionCount }} need{{ actionCount === 1 ? 's' : '' }} action</span>
      </header>

      <div class="uad__tabs">
        <button type="button" class="uad__tab" :class="{ 'uad__tab--on': tab === 'orders' }" @click="tab = 'orders'">Orders</button>
        <button type="button" class="uad__tab" :class="{ 'uad__tab--on': tab === 'employees' }" @click="tab = 'employees'">Employees</button>
        <button type="button" class="uad__tab" :class="{ 'uad__tab--on': tab === 'items' }" @click="tab = 'items'">Approved items</button>
        <button type="button" class="uad__tab" :class="{ 'uad__tab--on': tab === 'requests' }" @click="tab = 'requests'">
          Requests
          <span v-if="requests.filter((r) => r.status === 'pending').length" class="uad__tab-badge">{{ requests.filter((r) => r.status === 'pending').length }}</span>
        </button>
      </div>

      <div v-if="loading" class="uad__empty">Loading…</div>

      <!-- ── ORDERS ─────────────────────────────────────────────────── -->
      <template v-else-if="tab === 'orders'">
        <div class="uad__filters">
          <div class="uad__fgroup">
            <button v-for="t in (['all', 'request', 'reimbursement'] as const)" :key="t" type="button"
              class="uad__fbtn" :class="{ 'uad__fbtn--on': typeFilter === t }" @click="typeFilter = t">
              {{ t === 'all' ? 'All types' : t === 'request' ? 'Galls' : 'Reimbursements' }}
            </button>
          </div>
          <div class="uad__fgroup">
            <select v-model.number="yearFilter" class="uad__select" aria-label="Year filter" :disabled="searching" :title="searching ? 'A search spans every year' : ''">
              <option v-for="y in orderYears" :key="y" :value="y">{{ y }}{{ y < currentYear ? ' (archived)' : '' }}</option>
            </select>
            <select v-model="sortMode" class="uad__select" aria-label="Sort orders">
              <option value="oldest">Oldest first</option>
              <option value="newest">Newest first</option>
              <option value="status">By status</option>
              <option value="employee">By employee</option>
            </select>
          </div>
          <input
            v-model="orderSearch"
            type="search"
            class="uad__input uad__input--search"
            placeholder="Search employee, item, Galls #, tracking…"
            aria-label="Search orders"
          />
          <div class="uad__fgroup uad__dates">
            <input v-model="dateFrom" type="date" class="uad__input uad__input--date" aria-label="From date" />
            <span class="uad__dates-sep">–</span>
            <input v-model="dateTo" type="date" class="uad__input uad__input--date" aria-label="To date" />
          </div>
          <span v-if="searching" class="uad__count">
            {{ queue.action.length + queue.waiting.length + queue.archived.length }} match{{ queue.action.length + queue.waiting.length + queue.archived.length === 1 ? '' : 'es' }} · all years
            <button type="button" class="uad__lnkbtn" @click="orderSearch = ''; dateFrom = ''; dateTo = ''">clear</button>
          </span>
        </div>

        <section v-for="sec in sections" :key="sec.key" class="uad__qsec">
          <button
            v-if="sec.key === 'archived'"
            type="button"
            class="uad__qhead uad__qhead--btn"
            @click="showArchived = !showArchived"
          >
            {{ sec.label }} <span class="uad__qnum">{{ sec.orders.length }}</span>
            <ChevronDown :size="14" class="uad__chev" :class="{ 'uad__chev--open': showArchived }" />
          </button>
          <h2 v-else class="uad__qhead">
            {{ sec.label }} <span class="uad__qnum" :class="{ 'uad__qnum--hot': sec.key === 'action' && sec.orders.length }">{{ sec.orders.length }}</span>
          </h2>
          <template v-if="sec.key !== 'archived' || showArchived || searching">
            <p class="uad__qsub">{{ sec.sub }}</p>
            <p v-if="sec.orders.length === 0" class="uad__qempty">{{ sec.empty }}</p>
            <div v-else class="uad__orders">
          <div v-for="o in sec.orders" :key="o.id" class="uad__order" :class="{ 'uad__order--stale': staleAge(o) }">
            <button type="button" class="uad__order-hd" @click="toggleOrder(o)">
              <span class="uad__type" :class="`uad__type--${o.type}`">{{ o.type === 'request' ? 'Galls' : 'Reimburse' }}</span>
              <div class="uad__order-emp">
                <span class="uad__order-name">{{ o.account?.name ?? '—' }}</span>
                <span class="uad__order-date">{{ fmtOrderDate(o.created_at) }} · {{ o.uniform_order_items.length }} item{{ o.uniform_order_items.length === 1 ? '' : 's' }}<template v-if="o.galls_order_no"> · Galls #{{ o.galls_order_no }}</template></span>
                <span v-if="sec.key === 'action' && nextStep(o)" class="uad__next">→ {{ nextStep(o) }}</span>
                <span v-if="o.type === 'request' && o.over_allowance && !o.override_mode && o.status === 'pending'" class="uad__flag uad__flag--over">Over allowance — needs a decision</span>
                <span v-else-if="o.override_mode" class="uad__flag">{{ o.override_mode === 'carry_negative' ? `Overage -$${fmtMoney(o.over_amount ?? 0)} carried into next year` : `Overage $${fmtMoney(o.over_amount ?? 0)} zeroed out — owed outside allowance` }}</span>
                <span v-if="o.pickup_preference === 'self' && sec.key !== 'archived'" class="uad__flag uad__flag--self">Employee picks up at EMS Admin</span>
                <span v-if="o.picked_up_at && !o.delivery_confirmed_at" class="uad__fnote">With {{ o.picked_up_by }} since {{ fmtOrderDate(o.picked_up_at) }} — awaiting delivery confirmation</span>
                <span v-if="staleAge(o)" class="uad__stale-chip">{{ staleAge(o) }} days in “{{ statusLabel(o.status) }}” — needs an update</span>
                <span v-else-if="o.follow_up_note && sec.key !== 'archived'" class="uad__fnote">“{{ o.follow_up_note }}” · {{ fmtOrderDate(o.followed_up_at!) }}</span>
              </div>
              <span class="uad__status" :class="`uad__status--${o.status}`">{{ statusLabel(o.status) }}</span>
              <ChevronDown :size="15" class="uad__chev" :class="{ 'uad__chev--open': expandedId === o.id }" />
            </button>

            <div v-if="expandedId === o.id" class="uad__panel">
              <div v-if="staleAge(o)" class="uad__stalebar">
                <span>
                  No movement for {{ staleAge(o) }} days — lost? backordered?
                  <template v-if="o.follow_up_note"> Last note: “{{ o.follow_up_note }}”.</template>
                </span>
                <button type="button" class="uad__act" @click="addFollowUp(o)">{{ o.follow_up_note ? 'Update the note' : 'Add an update' }}</button>
              </div>
              <p v-if="o.notes" class="uad__notes">“{{ o.notes }}”</p>

              <!-- Galls items -->
              <template v-if="o.type === 'request'">
                <div class="uad__gorder">
                  <label class="uad__gorder-field">
                    Galls order #
                    <input
                      v-model="orderNoEdits[o.id]"
                      type="text"
                      class="uad__input uad__input--track"
                      placeholder="from the confirmation"
                      @blur="saveOrderNo(o)"
                      @keydown.enter="($event.target as HTMLInputElement).blur()"
                    />
                  </label>
                  <label class="uad__act uad__upload" :class="{ 'uad__upload--busy': uploadingReceipt === o.id }">
                    <input type="file" accept="image/*,.pdf" class="uad__file" :disabled="uploadingReceipt === o.id" @change="uploadOrderReceipt(o, $event)" />
                    {{ uploadingReceipt === o.id ? 'Uploading…' : o.receipt_path ? 'Replace the receipt' : 'Upload the order receipt' }}
                  </label>
                  <a v-if="receiptUrls[o.id]" :href="receiptUrls[o.id]!" target="_blank" rel="noopener" class="uad__link">View the receipt <ExternalLink :size="10" /></a>
                </div>
                <div v-for="i in o.uniform_order_items" :key="i.id" class="uad__item" :class="{ 'uad__item--final': isFinal(i) }">
                  <div class="uad__item-info">
                    <span class="uad__item-name">{{ i.item_name }}<span v-if="i.is_jacket" class="uad__jchip">jacket</span><span v-if="i.is_provided" class="uad__jchip uad__jchip--provided">provided · no charge</span><span v-if="i.jacket_benefit" class="uad__jchip uad__jchip--on">½ company-paid</span></span>
                    <span class="uad__item-sub">
                      Size {{ i.size || '—' }} · Qty {{ i.qty }} · {{ laneLabel(i) }}<template v-if="i.final_price != null && Number(i.final_price) > 0"> · <b>${{ fmtMoney(i.final_price) }}</b></template>
                      <a v-if="i.item_url" :href="i.item_url" target="_blank" rel="noopener" class="uad__link">Galls <ExternalLink :size="10" /></a>
                    </span>
                    <!-- Progress rail: the tracker. Dots fill as the item moves. -->
                    <div v-if="!['denied', 'cancelled'].includes(i.status)" class="uad__rail">
                      <div
                        v-for="s in itemSteps(i)" :key="s.key"
                        class="uad__rail-step"
                        :class="{ 'uad__rail-step--done': s.rank < itemRank(i) || i.status === 'delivered', 'uad__rail-step--current': s.rank === itemRank(i) && i.status !== 'delivered' }"
                      >
                        <span class="uad__rail-dot"></span>
                        <span class="uad__rail-lbl">{{ s.label }}</span>
                      </div>
                    </div>
                    <span v-else class="uad__status uad__status--sm" :class="`uad__status--${i.status}`">{{ i.status }}</span>
                    <span v-if="i.notified_at" class="uad__stamp">Notified {{ i.notified_by }} · {{ fmtOrderDate(i.notified_at) }}</span>
                    <span v-if="i.delivered_at" class="uad__stamp">Delivered by {{ i.delivered_by }} · {{ fmtOrderDate(i.delivered_at) }}{{ i.delivery_method === 'picked_up' ? ' (picked up)' : '' }}</span>
                    <span v-if="i.denial_reason" class="uad__stamp uad__stamp--deny">{{ i.denial_reason }}</span>
                  </div>
                  <!-- One column, one primary next step. Inputs only when they matter. -->
                  <div v-if="!isFinal(i)" class="uad__item-side">
                    <template v-if="laneOf(i) === 'galls' && itemEdits[i.id] && (i.status === 'pending' || i.status === 'ordered')">
                      <div v-if="i.status === 'pending'" class="uad__price-wrap">
                        <span class="uad__price-prefix">$</span>
                        <input v-model="itemEdits[i.id].final_price" type="number" min="0" step="0.01" class="uad__input uad__input--price" placeholder="final price" />
                      </div>
                      <input v-model="itemEdits[i.id].tracking_number" type="text" class="uad__input uad__input--track" placeholder="Tracking # (optional)" />
                      <label v-if="i.is_jacket && !o.account?.jacket_benefit_used_at && i.status === 'pending'" class="uad__benefit">
                        <input v-model="itemEdits[i.id].jacket_benefit" type="checkbox" /> first jacket — half company-paid
                      </label>
                      <span
                        v-if="i.status === 'pending' && o.account && orderDeduct(o, i) != null"
                        class="uad__after"
                        :class="{ 'uad__after--neg': Number(o.account.current_balance) - orderDeduct(o, i)! < 0 }"
                      >
                        Balance ${{ fmtMoney(o.account.current_balance) }} → ${{ fmtMoney(Number(o.account.current_balance) - orderDeduct(o, i)!) }}{{ Number(o.account.current_balance) - orderDeduct(o, i)! < 0 ? ' — would go negative' : '' }}
                      </span>
                    </template>

                    <!-- THE next step for this item -->
                    <button v-if="laneOf(i) === 'galls' && i.status === 'pending'" type="button" class="uad__sidebtn" :disabled="savingItem === i.id" @click="markOrdered(o, i)">Place the order — deducts the balance</button>
                    <button v-else-if="laneOf(i) === 'galls' && i.status === 'ordered'" type="button" class="uad__sidebtn" :disabled="savingItem === i.id" @click="markReceived(o, i)">Received from Galls</button>
                    <button v-else-if="i.status === 'received' || (laneOf(i) === 'office_embroidery' && i.status === 'pending')" type="button" class="uad__sidebtn" :disabled="savingItem === i.id" @click="sendToEmbroidery(o, i)">Send for embroidery</button>
                    <button v-else-if="i.status === 'embroidery'" type="button" class="uad__sidebtn" :disabled="savingItem === i.id" @click="backFromEmbroidery(o, i)">Back from embroidery — ready</button>
                    <button v-else-if="laneOf(i) === 'office' && i.status === 'pending'" type="button" class="uad__sidebtn" :disabled="savingItem === i.id" @click="markReadyDirect(o, i)">Pulled from stock — ready</button>
                    <button v-else-if="i.status === 'notified'" type="button" class="uad__sidebtn" @click="markDelivered(o, i)">Mark delivered</button>
                    <span v-else-if="i.status === 'ready'" class="uad__side-note">Ready — use <b>Hand off for delivery</b> below</span>
                    <span v-else-if="i.status === 'out'" class="uad__side-note">{{ o.picked_up_by ? `With ${o.picked_up_by}` : 'Out for delivery' }}</span>

                    <!-- Secondary paths, demoted to links -->
                    <button v-if="i.status === 'received'" type="button" class="uad__side-link" :disabled="savingItem === i.id" @click="markReadyDirect(o, i)">No embroidery — mark ready</button>
                    <button v-if="i.status !== 'out'" type="button" class="uad__side-link uad__side-link--deny" @click="denyItem(o, i)">Deny this item</button>
                  </div>
                  <!-- Finalized items: the status can still be corrected -->
                  <div v-else class="uad__item-side">
                    <button type="button" class="uad__side-link" :disabled="savingItem === i.id" @click="fixItemStatus(o, i)">Wrong status? Fix it…</button>
                  </div>
                </div>
                <div v-if="o.picked_up_at" class="uad__pickupbar">
                  <template v-if="o.delivery_confirmed_at">
                    Picked up by <b>{{ o.picked_up_by }}</b> {{ fmtOrderDate(o.picked_up_at) }} · delivery confirmed {{ fmtOrderDate(o.delivery_confirmed_at) }}<template v-if="o.delivery_confirmed_by"> by {{ o.delivery_confirmed_by }}</template>
                  </template>
                  <template v-else>
                    Picked up by <b>{{ o.picked_up_by }}</b> {{ fmtOrderDate(o.picked_up_at) }} — both were emailed; waiting on either to confirm delivery.
                  </template>
                </div>
                <div class="uad__panel-foot">
                  <div class="uad__panel-foot-l">
                    <button v-if="readyItems(o).length" type="button" class="uad__act uad__act--primary uad__act--go" @click="openPickup(o)">Hand off for delivery…</button>
                    <button v-if="o.status === 'out' && !o.delivery_confirmed_at" type="button" class="uad__act" :disabled="savingOrder === o.id" @click="adminConfirmDelivery(o)">I verified it was delivered — close out</button>
                    <button v-if="canCancel(o)" type="button" class="uad__act" @click="cancelOrder(o)">Cancel order</button>
                    <button type="button" class="uad__act uad__act--deny" @click="deleteOrder(o)">Delete</button>
                  </div>
                  <span class="uad__total">Confirmed total <b>${{ fmtMoney(confirmedTotal(o)) }}</b></span>
                </div>
              </template>

              <!-- Reimbursement -->
              <template v-else>
                <div class="uad__reimb">
                  <div class="uad__reimb-items">
                    <div v-for="i in o.uniform_order_items" :key="i.id" class="uad__reimb-row">
                      <span>{{ i.item_name }}</span>
                      <b>${{ fmtMoney(i.amount) }}</b>
                    </div>
                    <div class="uad__reimb-row uad__reimb-row--total">
                      <span>Total</span><b>${{ fmtMoney(reimbTotal(o)) }}</b>
                    </div>
                    <div v-if="o.status === 'pending' && o.account" class="uad__reimb-row">
                      <span
                        class="uad__after"
                        :class="{ 'uad__after--neg': Number(o.account.current_balance) - reimbTotal(o) < 0 }"
                      >
                        Balance ${{ fmtMoney(o.account.current_balance) }} → ${{ fmtMoney(Number(o.account.current_balance) - reimbTotal(o)) }}{{ Number(o.account.current_balance) - reimbTotal(o) < 0 ? ' — would go negative' : '' }}
                      </span>
                    </div>
                    <p v-if="o.denial_reason" class="uad__stamp uad__stamp--deny">{{ o.denial_reason }}</p>
                    <p v-if="o.status === 'issued'" class="uad__stamp">
                      Paid {{ o.reimbursement_issued_at ? fmtOrderDate(o.reimbursement_issued_at) : '' }}
                      · {{ o.reimbursement_issued_by }} · {{ o.reimbursement_method }}
                    </p>
                    <div class="uad__reimb-actions">
                      <template v-if="isAccounting">
                        <template v-if="o.status === 'pending'">
                          <button type="button" class="uad__act uad__act--primary uad__act--go" :disabled="savingOrder === o.id" @click="approveReimb(o)">
                            {{ savingOrder === o.id ? 'Processing…' : 'Approve & deduct balance' }}
                          </button>
                          <button type="button" class="uad__act uad__act--deny" @click="denyReimb(o)">Deny</button>
                        </template>
                        <button v-if="o.status === 'approved'" type="button" class="uad__act uad__act--primary uad__act--go" @click="markIssued(o)">Mark payment issued</button>
                        <button v-if="['approved', 'issued', 'denied'].includes(o.status)" type="button" class="uad__act" @click="reopenReimb(o)">Reopen</button>
                        <button type="button" class="uad__act uad__act--deny" @click="deleteOrder(o)">Delete</button>
                      </template>
                      <p v-else class="uad__acct-note">Reimbursements are handled by Accounting (Rhonda Becvar, Tori Bell) — view only here.</p>
                    </div>
                  </div>
                  <div class="uad__receipt">
                    <span class="uad__receipt-label">Receipt</span>
                    <a v-if="receiptUrls[o.id]" :href="receiptUrls[o.id]!" target="_blank" rel="noopener">
                      <img :src="receiptUrls[o.id]!" class="uad__receipt-img" alt="Receipt" />
                    </a>
                    <span v-else class="uad__receipt-none">{{ o.receipt_path ? 'Loading…' : 'No receipt on file' }}</span>
                  </div>
                </div>
              </template>
            </div>
          </div>
            </div>
          </template>
        </section>
      </template>

      <!-- ── EMPLOYEES ──────────────────────────────────────────────── -->
      <template v-else-if="tab === 'employees'">
        <div class="uad__filters">
          <div class="uad__fgroup">
            <button v-for="s in (['active', 'inactive', 'all'] as const)" :key="s" type="button"
              class="uad__fbtn" :class="{ 'uad__fbtn--on': empStatus === s }" @click="empStatus = s">{{ s }}</button>
          </div>
          <input v-model="empSearch" type="search" class="uad__input uad__input--search" placeholder="Search name or email…" />
          <span class="uad__count">{{ filteredAccounts.length }} employees</span>
        </div>
        <div class="uad__table">
          <div v-for="a in filteredAccounts" :key="a.id" class="uad__emp" :class="{ 'uad__emp--off': !a.active }">
            <div class="uad__emp-main">
              <span class="uad__emp-name">{{ a.name }}
                <span v-if="a.is_admin" class="uad__jchip">admin</span>
                <span v-if="!a.user_id" class="uad__jchip uad__jchip--warn">not linked</span>
              </span>
              <span class="uad__emp-email">{{ a.email ?? '—' }} · {{ a.employee_type === 'full_time' ? 'Full-time' : 'Part-time' }}</span>
            </div>
            <div class="uad__emp-money">
              <span class="uad__emp-balance" :class="{ 'uad__emp-balance--low': a.current_balance < 50 }">${{ fmtMoney(a.current_balance) }}</span>
              <span class="uad__emp-allow">of ${{ fmtMoney(a.annual_allowance) }}</span>
            </div>
            <div class="uad__emp-actions">
              <button type="button" class="uad__act" @click="openHistory(a)">History</button>
              <button type="button" class="uad__act" @click="editAccount(a)">Adjust balance</button>
              <button type="button" class="uad__act" @click="toggleAccountActive(a)">{{ a.active ? 'Deactivate' : 'Activate' }}</button>
            </div>
          </div>
        </div>
        <p class="uad__hint">Annual allowance: full-time $250 / part-time $150. Balance adjustments are recorded in the ledger.</p>
      </template>

      <!-- ── APPROVED ITEMS ─────────────────────────────────────────── -->
      <template v-else-if="tab === 'items'">
        <div class="uad__filters">
          <button type="button" class="uad__act" @click="addApprovedItem"><Plus :size="13" /> Add item</button>
          <span class="uad__count">{{ approvedAll.length }} on the list</span>
        </div>
        <p v-if="approvedAll.length === 0" class="uad__empty">Nothing on the approved list yet.</p>
        <div v-else class="uad__table">
          <div v-for="it in approvedAll" :key="it.id" class="uad__emp" :class="{ 'uad__emp--off': !it.active }">
            <div class="uad__emp-main">
              <span class="uad__emp-name">{{ it.name }}<span v-if="!it.active" class="uad__jchip uad__jchip--warn">hidden</span></span>
              <span class="uad__emp-email">
                {{ [it.price_note, it.notes].filter(Boolean).join(' · ') || '—' }}
                <a v-if="it.item_url" :href="it.item_url" target="_blank" rel="noopener" class="uad__link">Galls <ExternalLink :size="10" /></a>
              </span>
            </div>
            <div class="uad__emp-actions">
              <button type="button" class="uad__act" @click="toggleItemActive(it)">{{ it.active ? 'Hide' : 'Show' }}</button>
              <button type="button" class="uad__act uad__act--deny" @click="deleteApprovedItem(it)">Delete</button>
            </div>
          </div>
        </div>
        <p class="uad__hint">Employees can only order jackets from this list; it shows on their uniforms page.</p>
      </template>

      <!-- ── REQUESTS ───────────────────────────────────────────────── -->
      <template v-else>
        <p v-if="requests.length === 0" class="uad__empty">No add-an-item requests yet.</p>
        <div v-else class="uad__table">
          <div v-for="r in requests" :key="r.id" class="uad__emp">
            <div class="uad__emp-main">
              <span class="uad__emp-name">{{ r.item_name }}</span>
              <span class="uad__emp-email">
                {{ r.requested_by_name }} · {{ fmtOrderDate(r.created_at) }}
                <a v-if="r.item_url" :href="r.item_url" target="_blank" rel="noopener" class="uad__link">Galls <ExternalLink :size="10" /></a>
              </span>
              <span v-if="r.reason" class="uad__emp-email">“{{ r.reason }}”</span>
              <span v-if="r.status !== 'pending'" class="uad__emp-email">{{ r.status }} by {{ r.decided_by }}{{ r.decided_at ? ` · ${fmtOrderDate(r.decided_at)}` : '' }}</span>
            </div>
            <div class="uad__emp-actions">
              <template v-if="r.status === 'pending'">
                <button type="button" class="uad__act uad__act--approve" @click="decideRequest(r, true)">Approve</button>
                <button type="button" class="uad__act uad__act--deny" @click="decideRequest(r, false)">Deny</button>
              </template>
              <span v-else class="uad__status" :class="`uad__status--${r.status}`">{{ r.status }}</span>
            </div>
          </div>
        </div>
      </template>
    </template>

    <!-- ── Per-employee history ──────────────────────────────────────── -->
    <div v-if="historyAccount" class="uadh__scrim" @click.self="historyAccount = null">
      <section class="uadh">
        <header class="uadh__hd">
          <div>
            <div class="uadh__t">{{ historyAccount.name }}</div>
            <div class="uadh__s">
              ${{ fmtMoney(historyAccount.current_balance) }} of ${{ fmtMoney(historyAccount.annual_allowance) }} remaining
            </div>
          </div>
          <button type="button" class="uadh__x" aria-label="Close" @click="historyAccount = null"><X :size="17" /></button>
        </header>
        <div class="uadh__bd">
          <h3 class="uadh__sec">Orders &amp; reimbursements <span class="uadh__count">{{ historyOrders.length }}</span></h3>
          <p v-if="historyOrders.length === 0" class="uad__empty">No orders on file.</p>
          <div v-for="o in historyOrders" :key="o.id" class="uadh__row">
            <span class="uad__type" :class="`uad__type--${o.type}`">{{ o.type === 'request' ? 'Galls' : 'Reimburse' }}</span>
            <div class="uadh__row-info">
              <span class="uadh__row-items">{{ o.uniform_order_items.map((i) => i.item_name).join(', ') || '—' }}</span>
              <span class="uadh__row-date">
                {{ fmtOrderDate(o.created_at) }}<template v-if="o.galls_order_no"> · Galls #{{ o.galls_order_no }}</template><template v-if="o.denial_reason"> · {{ o.denial_reason }}</template><template v-if="o.status === 'issued' && o.reimbursement_method"> · paid by {{ o.reimbursement_method }}</template>
              </span>
            </div>
            <span class="uadh__row-amt">${{ fmtMoney(orderTotal(o)) }}</span>
            <span class="uad__status uad__status--sm" :class="`uad__status--${o.status}`">{{ o.status }}</span>
            <button
              v-if="isAccounting && o.type === 'reimbursement' && ['approved', 'issued', 'denied'].includes(o.status)"
              type="button"
              class="uad__act"
              @click="reopenReimb(o)"
            >
              Reopen
            </button>
          </div>
          <h3 class="uadh__sec">Ledger</h3>
          <p v-if="historyLedgerLoading" class="uad__empty">Loading…</p>
          <p v-else-if="historyLedger.length === 0" class="uad__empty">No transactions recorded.</p>
          <div v-for="t in historyLedger" :key="t.id" class="uadh__tx">
            <span class="uadh__tx-note">{{ t.note || (t.type === 'credit' ? 'Credit' : 'Debit') }}</span>
            <span class="uadh__tx-date">{{ fmtOrderDate(t.created_at) }}</span>
            <span class="uadh__tx-amt" :class="{ 'uadh__tx-amt--credit': t.type === 'credit' }">
              {{ t.type === 'credit' ? '+' : '−' }}${{ fmtMoney(t.amount) }}
            </span>
          </div>
        </div>
      </section>
    </div>

    <!-- ── Explicit-choice dialog: every button states exactly what it does ── -->
    <div v-if="choice" class="uadc__scrim" @click.self="closeChoice()">
      <section class="uadc" role="alertdialog" :aria-label="choice.title">
        <h3 class="uadc__t">{{ choice.title }}</h3>
        <p class="uadc__b">{{ choice.body }}</p>
        <div class="uadc__btns">
          <button
            v-for="(b, idx) in choice.buttons" :key="idx" type="button"
            class="uadc__btn" :class="`uadc__btn--${b.kind ?? 'plain'}`"
            @click="runChoice(b)"
          >{{ b.label }}</button>
        </div>
      </section>
    </div>

    <!-- ── Hand-off dialog: who physically took the items ── -->
    <div v-if="pickupOrder" class="uadc__scrim" @click.self="pickupOrder = null">
      <section class="uadc" role="dialog" aria-label="Hand off for delivery">
        <h3 class="uadc__t">Hand off — {{ pickupOrder.account?.name ?? 'employee' }}</h3>
        <p class="uadc__b">
          {{ readyItems(pickupOrder).map((i) => i.item_name).join(', ') }}
        </p>
        <p v-if="pickupOrder.pickup_preference === 'self'" class="uadc__b uadc__b--note">
          This employee asked to pick their items up at EMS Admin themselves.
        </p>
        <label class="uadc__field">
          Which supervisor is taking the items?
          <select v-model="pickupSupervisorId" class="uad__select">
            <option value="">— choose a supervisor —</option>
            <option v-for="s in supervisors" :key="s.id" :value="s.id">{{ s.full_name }}</option>
          </select>
        </label>
        <div class="uadc__btns">
          <button
            type="button" class="uadc__btn uadc__btn--primary"
            :disabled="!pickupSupervisorId || savingOrder === pickupOrder.id"
            @click="recordSupervisorPickup()"
          >
            {{ pickupSupervisorId
              ? `Hand to ${supervisors.find((s) => s.id === pickupSupervisorId)?.full_name} — both are emailed to confirm delivery`
              : 'Pick a supervisor to hand off for delivery' }}
          </button>
          <button
            type="button" class="uadc__btn uadc__btn--primary"
            :disabled="savingOrder === pickupOrder.id"
            @click="recordEmployeeWalkIn()"
          >The employee picked it up here — delivered &amp; archived</button>
          <button type="button" class="uadc__btn uadc__btn--plain" @click="pickupOrder = null">Go back</button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.uad { max-width: 1080px; margin: 0 auto; padding: 24px 16px 80px; }
@media (min-width: 768px) { .uad { padding: 24px 32px 80px; } }
.uad__denied { color: var(--color-muted); padding: 40px 0; text-align: center; }

.uad__crumbs { display: flex; gap: 7px; font-size: 12px; margin-bottom: 10px; }
.uad__crumb { color: var(--color-muted); text-decoration: none; }
.uad__crumb--here { color: var(--color-ink); font-weight: 600; }
.uad__crumb-sep { color: var(--color-line); }

.uad__head { display: flex; align-items: baseline; gap: 14px; margin-bottom: 12px; }
.uad__title { font-size: 30px; line-height: 1.1; color: var(--color-ink); }
.uad__pending { font-size: 12px; font-weight: 700; color: #8a6a1d; }

.uad__tabs { display: flex; gap: 2px; border-bottom: 2px solid var(--color-ink); margin-bottom: 14px; flex-wrap: wrap; }
.uad__tab {
  font: inherit; font-size: 12.5px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase;
  color: var(--color-ink-soft); background: none; border: none; padding: 9px 14px; cursor: pointer;
  display: inline-flex; align-items: center; gap: 6px;
}
.uad__tab--on { color: var(--color-surface); background: var(--color-ink); }
.uad__tab-badge { font-size: 10px; background: #8a2b2b; color: #fff; border-radius: 20px; padding: 1px 6px; }

.uad__filters { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 8px 0 12px; }
.uad__fgroup { display: flex; gap: 4px; }
.uad__fbtn {
  font: inherit; font-size: 12px; font-weight: 600; color: var(--color-ink-soft); background: var(--color-surface);
  border: 1px solid var(--color-line); border-radius: 2px; padding: 5px 11px; cursor: pointer; text-transform: capitalize;
}
.uad__fbtn--on { background: var(--color-ink); border-color: var(--color-ink); color: var(--color-surface); }
.uad__select {
  font: inherit; font-size: 12.5px; color: var(--color-ink); background: var(--color-surface);
  border: 1px solid var(--color-line); border-radius: 2px; padding: 5px 8px;
}
.uad__count { margin-left: auto; font-size: 12px; color: var(--color-muted); }
.uad__empty { padding: 30px 0; font-size: 13px; color: var(--color-muted); text-align: center; }
.uad__hint { margin-top: 12px; font-size: 12px; color: var(--color-muted); }

/* Work-queue sections */
.uad__qsec { margin-bottom: 22px; }
.uad__qhead {
  display: flex; align-items: center; gap: 8px; margin: 0 0 2px;
  font-size: 12px; font-weight: 800; letter-spacing: 0.09em; text-transform: uppercase;
  color: var(--color-ink); border-bottom: 2px solid var(--color-ink); padding-bottom: 5px;
}
.uad__qhead--btn { width: 100%; font: inherit; font-size: 12px; font-weight: 800; letter-spacing: 0.09em; text-transform: uppercase; background: none; border: none; border-bottom: 2px solid var(--color-line); color: var(--color-muted); padding: 0 0 5px; cursor: pointer; text-align: left; }
.uad__qhead--btn:hover { color: var(--color-ink); }
.uad__qnum { font-size: 11px; font-weight: 700; color: var(--color-muted); border: 1px solid var(--color-line); border-radius: 20px; padding: 1px 8px; }
.uad__qnum--hot { color: #fff; background: #182644; border-color: #182644; }
.uad__qsub { font-size: 11.5px; color: var(--color-muted); margin: 5px 0 10px; }
.uad__qempty { font-size: 12.5px; color: var(--color-muted); padding: 4px 0 8px; }
.uad__next { font-size: 11px; font-weight: 700; color: #8a6a1d; }
.uad__stale-chip { font-size: 11px; font-weight: 700; color: #8a2b2b; }
.uad__fnote { font-size: 11px; color: var(--color-muted); font-style: italic; }
.uad__order--stale { border-color: color-mix(in oklab, #8a2b2b 45%, var(--color-surface)); }
.uad__stalebar {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  font-size: 12px; color: #8a2b2b; background: color-mix(in oklab, #8a2b2b 7%, var(--color-surface));
  border: 1px solid color-mix(in oklab, #8a2b2b 30%, var(--color-surface));
  padding: 8px 10px; margin: 4px 0 10px;
}

.uad__gorder {
  display: flex; align-items: center; gap: 14px; flex-wrap: wrap;
  padding: 8px 10px; margin: 2px 0 10px;
  background: var(--color-surface-soft); border: 1px solid var(--color-line-soft);
}
.uad__gorder-field { display: inline-flex; align-items: center; gap: 8px; font-size: 11.5px; font-weight: 700; color: var(--color-ink-soft); }
.uad__upload { cursor: pointer; }
.uad__upload--busy { opacity: 0.55; cursor: default; }
.uad__file { display: none; }

.uad__orders { display: flex; flex-direction: column; gap: 8px; }
.uad__order { border: 1px solid var(--color-line); background: var(--color-surface); }
.uad__order-hd { width: 100%; display: flex; align-items: center; gap: 12px; font: inherit; text-align: left; background: none; border: none; padding: 11px 14px; cursor: pointer; }
.uad__type { font-size: 10px; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase; padding: 3px 8px; border-radius: 20px; border: 1px solid var(--color-line); color: var(--color-ink-soft); flex-shrink: 0; }
.uad__type--request { border-color: color-mix(in oklab, #c9a84c 50%, var(--color-surface)); color: #8a6a1d; }
.uad__order-emp { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.uad__order-name { font-size: 13.5px; font-weight: 700; color: var(--color-ink); }
.uad__order-date { font-size: 11.5px; color: var(--color-muted); }
.uad__chev { color: var(--color-muted); transition: transform 150ms; }
.uad__chev--open { transform: rotate(180deg); }

.uad__status { font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; padding: 3px 9px; border-radius: 20px; border: 1px solid var(--color-line); color: var(--color-ink-soft); flex-shrink: 0; }
.uad__status--sm { padding: 2px 7px; }
.uad__status--pending { color: #8a6a1d; border-color: color-mix(in oklab, #c9a84c 50%, var(--color-surface)); }
.uad__status--ordered, .uad__status--received, .uad__status--notified { color: #1b4d8a; border-color: color-mix(in oklab, #1b4d8a 35%, var(--color-surface)); }
.uad__status--delivered, .uad__status--approved, .uad__status--issued { color: #1d6b3a; border-color: color-mix(in oklab, #1d6b3a 35%, var(--color-surface)); }
.uad__status--denied, .uad__status--cancelled { color: #8a2b2b; border-color: color-mix(in oklab, #8a2b2b 35%, var(--color-surface)); }
.uad__status--embroidery { color: #6b4d8a; border-color: color-mix(in oklab, #6b4d8a 35%, var(--color-surface)); }
.uad__status--ready { color: #8a6a1d; border-color: color-mix(in oklab, #c9a84c 55%, var(--color-surface)); }
.uad__status--out { color: #1b4d8a; border-color: color-mix(in oklab, #1b4d8a 35%, var(--color-surface)); font-weight: 800; }

/* Flow-v2 flags on the order header */
.uad__flag {
  font-size: 10.5px; font-weight: 700; color: var(--color-ink-soft);
  border: 1px solid var(--color-line); border-radius: 2px; padding: 1px 6px; width: fit-content;
}
.uad__flag--over { color: #8a2b2b; border-color: color-mix(in oklab, #8a2b2b 45%, var(--color-surface)); background: color-mix(in oklab, #8a2b2b 7%, var(--color-surface)); }
.uad__flag--self { color: #8a6a1d; border-color: color-mix(in oklab, #c9a84c 55%, var(--color-surface)); }
.uad__lane { font-size: 10.5px; color: var(--color-muted); }
.uad__pickupbar {
  font-size: 12px; color: var(--color-ink-soft);
  border: 1px solid var(--color-line); border-left: 3px solid #182644;
  padding: 7px 10px; margin: 10px 0 0; background: color-mix(in oklab, #182644 4%, var(--color-surface));
}
.uad__acct-note { font-size: 12px; color: var(--color-muted); margin: 0; }

/* Explicit-choice & hand-off dialogs */
.uadc__scrim {
  position: fixed; inset: 0; z-index: 70; background: rgba(12, 16, 28, 0.45);
  display: flex; align-items: center; justify-content: center; padding: 16px;
}
.uadc {
  width: min(460px, 100%); background: var(--color-surface);
  border: 1px solid var(--color-line); border-top: 3px solid #182644;
  box-shadow: 0 18px 50px rgba(10, 14, 24, 0.3); padding: 18px 18px 16px;
}
.uadc__t { margin: 0 0 8px; font-size: 16px; color: var(--color-ink); }
.uadc__b { margin: 0 0 14px; font-size: 13px; line-height: 1.55; color: var(--color-ink-soft); }
.uadc__b--note { font-weight: 700; color: #8a6a1d; }
.uadc__field { display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; font-weight: 600; color: var(--color-ink-soft); margin-bottom: 14px; }
.uadc__btns { display: flex; flex-direction: column; gap: 8px; }
.uadc__btn {
  font: inherit; font-size: 13px; font-weight: 700; text-align: left;
  border: 1px solid var(--color-line); border-radius: 2px; padding: 10px 12px; cursor: pointer;
  background: var(--color-surface); color: var(--color-ink);
}
.uadc__btn--primary { background: #182644; border-color: #182644; color: #fff; }
.uadc__btn--primary:disabled { opacity: 0.55; cursor: default; }
.uadc__btn--danger { color: #8a2b2b; border-color: color-mix(in oklab, #8a2b2b 45%, var(--color-surface)); }
.uadc__btn--plain { color: var(--color-ink-soft); }
.uadc__btn:not(:disabled):hover { filter: brightness(1.05); }

.uad__panel { border-top: 1px solid var(--color-line-soft); padding: 10px 14px 14px; }
.uad__notes { font-size: 12.5px; color: var(--color-ink-soft); margin: 2px 0 10px; }
.uad__item { display: flex; align-items: flex-start; gap: 18px; padding: 12px 0; border-bottom: 1px solid var(--color-line-soft); flex-wrap: wrap; }
.uad__item--final { opacity: 0.72; }
.uad__item-info { flex: 1; min-width: 260px; display: flex; flex-direction: column; gap: 3px; }

/* Right column: inputs (only when relevant) + ONE primary next-step button */
.uad__item-side { display: flex; flex-direction: column; gap: 6px; width: 240px; flex-shrink: 0; }
.uad__sidebtn {
  font: inherit; font-size: 12.5px; font-weight: 700; color: #fff; background: #182644;
  border: 1px solid #182644; border-radius: 2px; padding: 9px 12px; cursor: pointer; text-align: center; width: 100%;
}
.uad__sidebtn:hover:not(:disabled) { background: #223358; }
.uad__sidebtn:disabled { opacity: 0.55; cursor: default; }
.uad__side-link {
  font: inherit; font-size: 11px; font-weight: 600; color: var(--color-ink-soft); background: none; border: none;
  padding: 0; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; text-align: center; width: 100%;
}
.uad__side-link--deny { color: #8a2b2b; }
.uad__side-note { font-size: 11px; color: var(--color-muted); text-align: center; padding: 6px 0; }

/* Per-item progress rail */
.uad__rail { display: flex; margin: 8px 0 3px; max-width: 540px; }
.uad__rail-step { flex: 1; display: flex; flex-direction: column; align-items: center; position: relative; min-width: 0; }
.uad__rail-step::before { content: ''; position: absolute; top: 4px; right: 50%; width: 100%; height: 2px; background: var(--color-line); }
.uad__rail-step:first-child::before { display: none; }
.uad__rail-step--done::before, .uad__rail-step--current::before { background: #182644; }
.uad__rail-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--color-surface); border: 2px solid var(--color-line); z-index: 1; }
.uad__rail-step--done .uad__rail-dot { background: #182644; border-color: #182644; }
.uad__rail-step--current .uad__rail-dot { border-color: #B38E2D; box-shadow: 0 0 0 3px color-mix(in oklab, #B38E2D 28%, var(--color-surface)); }
.uad__rail-lbl { font-size: 8.5px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--color-muted); margin-top: 4px; white-space: nowrap; }
.uad__rail-step--done .uad__rail-lbl { color: #182644; }
.uad__rail-step--current .uad__rail-lbl { color: #8a6a1d; }
.uad__item-name { font-size: 13px; font-weight: 700; color: var(--color-ink); }
.uad__item-sub { font-size: 11.5px; color: var(--color-muted); display: inline-flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.uad__link { display: inline-flex; align-items: center; gap: 3px; color: var(--color-ink-soft); text-decoration: none; }
.uad__link:hover { color: var(--color-ink); }
.uad__stamp { font-size: 11px; color: var(--color-muted); }
.uad__stamp--deny { color: #8a2b2b; }
.uad__jchip { margin-left: 7px; font-size: 9.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #8a6a1d; }
.uad__jchip--on { margin-left: 0; }
.uad__jchip--provided { color: #1d6b3a; }
.uad__jchip--warn { color: #8a2b2b; }

.uad__item-ctrl { display: flex; flex-direction: column; gap: 6px; }
.uad__price-wrap { position: relative; }
.uad__price-prefix { position: absolute; left: 8px; top: 50%; transform: translateY(-50%); font-size: 12px; color: var(--color-muted); }
.uad__input { font: inherit; font-size: 12.5px; color: var(--color-ink); background: var(--color-surface); border: 1px solid var(--color-line); border-radius: 2px; padding: 6px 9px; }
.uad__input:focus { outline: none; border-color: var(--color-ink); }
.uad__input--price { width: 96px; padding-left: 20px; }
.uad__input--track { width: 150px; }
.uad__input--search { min-width: 200px; }
.uad__input--date { padding: 5px 7px; font-size: 12px; }
.uad__dates { align-items: center; gap: 6px; }
.uad__dates-sep { color: var(--color-muted); font-size: 12px; }
.uad__lnkbtn { font: inherit; font-size: 11.5px; color: var(--color-ink-soft); background: none; border: none; text-decoration: underline; cursor: pointer; padding: 0 0 0 6px; }
.uad__lnkbtn:hover { color: var(--color-ink); }
.uad__benefit { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; color: #8a6a1d; }
.uad__price-final { font-size: 13px; font-weight: 700; color: var(--color-ink); }

.uad__item-actions { display: flex; flex-direction: column; align-items: flex-end; gap: 5px; }
.uad__act {
  display: inline-flex; align-items: center; gap: 5px; font: inherit; font-size: 11.5px; font-weight: 700;
  color: var(--color-ink-soft); background: var(--color-surface); border: 1px solid var(--color-line); border-radius: 2px;
  padding: 5px 10px; cursor: pointer;
}
.uad__act:hover:not(:disabled) { color: var(--color-ink); border-color: var(--color-ink); }
.uad__act:disabled { opacity: 0.45; cursor: default; }
.uad__act--deny { color: #8a2b2b; }
.uad__act--deny:hover:not(:disabled) { color: #8a2b2b; border-color: #8a2b2b; }
.uad__act--approve { color: #1d6b3a; }
.uad__act--approve:hover:not(:disabled) { color: #1d6b3a; border-color: #1d6b3a; }
/* The workflow's next step reads as THE button, not one of many
   (Justin, 2026-12-02: the action buttons got lost in the row). */
.uad__act--primary {
  background: #182644; border-color: #182644; color: #fff;
  font-size: 12.5px; padding: 8px 16px; border-radius: 4px;
  box-shadow: 0 1px 3px rgba(24, 38, 68, 0.3);
}
.uad__act--primary:hover:not(:disabled) { background: #24365e; border-color: #24365e; color: #fff; }
.uad__act--go { background: #1d6b3a; border-color: #1d6b3a; }
.uad__act--go:hover:not(:disabled) { background: #27864b; border-color: #27864b; color: #fff; }

.uad__panel-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-top: 10px; }
.uad__panel-foot-l { display: flex; gap: 8px; }
.uad__total { font-size: 12px; color: var(--color-ink-soft); }
.uad__total b { font-size: 14px; color: var(--color-ink); }

.uad__reimb { display: flex; gap: 20px; flex-wrap: wrap; }
.uad__reimb-items { flex: 1; min-width: 260px; }
.uad__reimb-row { display: flex; justify-content: space-between; gap: 12px; font-size: 13px; color: var(--color-ink); padding: 6px 0; border-bottom: 1px solid var(--color-line-soft); }
.uad__reimb-row--total { border-bottom: none; font-weight: 700; }
.uad__reimb-actions { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.uad__receipt { width: 200px; display: flex; flex-direction: column; gap: 6px; }
.uad__receipt-label { font-size: 10.5px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-muted); }
.uad__receipt-img { max-width: 100%; max-height: 240px; object-fit: contain; border: 1px solid var(--color-line); }
.uad__receipt-none { font-size: 12px; color: var(--color-muted); }

.uad__table { display: flex; flex-direction: column; }
.uad__emp { display: flex; align-items: center; gap: 14px; padding: 10px 2px; border-bottom: 1px solid var(--color-line-soft); flex-wrap: wrap; }
.uad__emp--off { opacity: 0.55; }
.uad__emp-main { flex: 1; min-width: 220px; display: flex; flex-direction: column; gap: 1px; }
.uad__emp-name { font-size: 13.5px; font-weight: 700; color: var(--color-ink); }
.uad__emp-email { font-size: 11.5px; color: var(--color-muted); display: inline-flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.uad__emp-money { display: flex; flex-direction: column; align-items: flex-end; gap: 1px; }
.uad__emp-balance { font-size: 14px; font-weight: 700; color: var(--color-ink); }
.uad__emp-balance--low { color: #8a2b2b; }
.uad__emp-allow { font-size: 11px; color: var(--color-muted); }
.uad__emp-actions { display: flex; gap: 6px; }
.uad__after { font-size: 10.5px; font-weight: 650; color: var(--color-muted); }
.uad__after--neg { color: #8a2b2b; font-weight: 750; }

/* ── Per-employee history modal ─────────────────────────────────── */
.uadh__scrim {
  position: fixed; inset: 0; z-index: 80;
  background: oklch(0.2 0.03 260 / 0.45);
  display: flex; align-items: center; justify-content: center; padding: 18px;
}
.uadh {
  width: min(640px, 96vw); max-height: 86vh;
  background: var(--color-surface); border-radius: 12px; overflow: hidden;
  display: flex; flex-direction: column;
  box-shadow: 0 18px 50px oklch(0.2 0.05 260 / 0.3);
}
.uadh__hd {
  display: flex; align-items: flex-start; gap: 10px;
  background: linear-gradient(180deg, var(--color-brand-800), var(--color-brand-950));
  color: #fff; padding: 13px 18px;
  border-bottom: 2px solid var(--color-accent-600, oklch(0.664 0.119 86.8));
}
.uadh__t { font-size: 17px; font-weight: 700; }
.uadh__s { font-size: 11.5px; color: oklch(0.8 0.035 250); margin-top: 2px; }
.uadh__x { margin-left: auto; background: none; border: 0; color: oklch(0.8 0.035 250); cursor: pointer; padding: 2px; }
.uadh__x:hover { color: #fff; }
.uadh__bd { padding: 12px 18px 18px; overflow: auto; }
.uadh__sec {
  display: flex; align-items: center; gap: 8px;
  font-size: 10.5px; font-weight: 800; letter-spacing: 0.09em; text-transform: uppercase;
  color: var(--color-muted); margin: 14px 0 6px;
}
.uadh__sec::after { content: ''; flex: 1; height: 1px; background: var(--color-line); }
.uadh__count { font-weight: 700; color: var(--color-ink-soft); }
.uadh__row {
  display: flex; align-items: center; gap: 10px;
  padding: 8px 0; border-bottom: 1px solid var(--color-line-soft);
}
.uadh__row-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.uadh__row-items {
  font-size: 12.5px; font-weight: 650; color: var(--color-ink);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.uadh__row-date { font-size: 11px; color: var(--color-muted); }
.uadh__row-amt { font-size: 12.5px; font-weight: 700; color: var(--color-ink); white-space: nowrap; }
.uadh__tx { display: flex; align-items: baseline; gap: 10px; padding: 5px 0; border-bottom: 1px solid var(--color-line-soft); }
.uadh__tx-note { flex: 1; min-width: 0; font-size: 12px; color: var(--color-ink-soft); }
.uadh__tx-date { font-size: 11px; color: var(--color-muted); white-space: nowrap; }
.uadh__tx-amt { font-size: 12px; font-weight: 700; color: #8a2b2b; white-space: nowrap; }
.uadh__tx-amt--credit { color: var(--color-success-600, #1d6b3c); }
</style>

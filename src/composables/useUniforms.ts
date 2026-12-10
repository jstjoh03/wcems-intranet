import { ref, computed } from 'vue'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'

/**
 * Uniform program state (Justin, 2026-12-02) — the standalone uniforms
 * PWA folded into the portal. Module singleton: my account + balance,
 * the Chief's approved list, the unfurled Galls catalog behind the
 * shop grid, my orders and my add-an-item requests.
 *
 * Field names stay snake_case, matching the uniform_* tables 1:1 —
 * these shapes exist only between here and the views.
 */

export interface UniformAccount {
  id: string
  user_id: string | null
  name: string
  email: string | null
  employee_type: 'full_time' | 'part_time'
  annual_allowance: number
  current_balance: number
  is_admin: boolean
  active: boolean
  jacket_benefit_used_at: string | null
}

export interface UniformOrderItem {
  id: string
  order_id: string
  item_name: string
  item_url: string | null
  size: string | null
  qty: number
  amount: number | null
  final_price: number | null
  tracking_number: string | null
  status: string
  denial_reason: string | null
  is_jacket: boolean
  is_provided: boolean
  jacket_benefit: boolean
  notified_at: string | null
  notified_by: string | null
  delivered_at: string | null
  delivered_by: string | null
  delivery_method: string | null
  /** 'galls' | 'office_embroidery' | 'office' — which lane this item moves through. */
  fulfillment?: string
}

export interface UniformOrder {
  id: string
  account_id: string
  type: 'request' | 'reimbursement'
  status: string
  receipt_path: string | null
  notes: string | null
  denial_reason: string | null
  balance_deducted: boolean
  reimbursement_issued_at: string | null
  reimbursement_issued_by: string | null
  reimbursement_method: string | null
  created_at: string
  /* Stale-queue tracking (admin view only; a DB trigger bumps
     status_changed_at on every status move and clears the follow-up).
     followed_up_at / follow_up_note hold the admin's "backordered /
     lost / reordered" update so slow orders don't sit unnoticed. */
  status_changed_at?: string
  followed_up_at?: string | null
  follow_up_note?: string | null
  /** Galls confirmation number, entered by the admin once placed. */
  galls_order_no?: string | null
  /* Flow v2 (Justin, 2026-12-10): over-allowance flag + admin override,
     pickup accountability chain, and the employee's pickup preference. */
  over_allowance?: boolean
  over_amount?: number | null
  override_mode?: string | null
  pickup_preference?: string
  picked_up_by?: string | null
  picked_up_at?: string | null
  picked_up_supervisor_user_id?: string | null
  delivery_confirmed_at?: string | null
  delivery_confirmed_by?: string | null
  uniform_order_items: UniformOrderItem[]
}

export interface UniformApprovedItem {
  id: string
  name: string
  item_url: string | null
  price_note: string | null
  notes: string | null
  category: string
  sort: number
  active: boolean
  /** Company stock (undershirts, uniform polos): no charge, qty capped. */
  provided: boolean
  max_per_order: number | null
  /** Fulfillment lane: 'galls' | 'office_embroidery' (polos) | 'office' (undershirts). */
  fulfillment?: string | null
  /* Direct image_url column wins; else joined from uniform_catalog_cache by URL. */
  image_url?: string | null
  price?: number | null
}

export interface UniformCatalogItem {
  id: string
  item_url: string
  name: string | null
  image_url: string | null
  price: number | null
  order_count: number
  active: boolean
}

export interface UniformItemRequest {
  id: string
  item_name: string
  item_url: string | null
  reason: string | null
  status: 'pending' | 'approved' | 'denied'
  decided_by: string | null
  decided_at: string | null
  created_at: string
}

export interface UnfurlResult {
  url: string
  name: string
  image: string | null
  price: number | null
}

/* ── Dev-stub data (preview without a database) ───────────────────── */
const DEV_ACCOUNT: UniformAccount = {
  id: 'dev-acct',
  user_id: 'dev-user',
  name: 'Justin St. John',
  email: 'justin.stjohn@wallercountyems.com',
  employee_type: 'full_time',
  annual_allowance: 250,
  current_balance: 161.5,
  is_admin: true,
  active: true,
  jacket_benefit_used_at: null,
}
const DEV_APPROVED: UniformApprovedItem[] = [
  { id: 'aj1', name: "Galls Men's Softshell Jacket", item_url: 'https://www.galls.com/galls-mens-softshell-jacket', price_note: 'about $62', notes: null, category: 'jacket', sort: 100, active: true, provided: false, max_per_order: null, image_url: 'https://placehold.co/300x220/f4f4f2/999?text=Jacket', price: 61.75 },
  { id: 'aj2', name: "Galls Women's Softshell Jacket", item_url: 'https://www.galls.com/galls-womens-softshell-jacket', price_note: 'about $62', notes: null, category: 'jacket', sort: 100, active: true, provided: false, max_per_order: null, image_url: null, price: 61.75 },
  { id: 'aj3', name: '5.11 Tactical 1/4 Zip Job Shirt 2.0', item_url: 'https://www.galls.com/5-11-tactical-1-4-zip-job-shirt-2-0', price_note: null, notes: null, category: 'jacket', sort: 100, active: true, provided: false, max_per_order: null, image_url: null, price: null },
  { id: 'aj4', name: 'Galls Three Season Duty Jacket', item_url: 'https://www.galls.com/galls-three-season-duty-jacket', price_note: null, notes: null, category: 'jacket', sort: 100, active: true, provided: false, max_per_order: null, image_url: 'https://placehold.co/300x220/f4f4f2/999?text=Duty+Jacket', price: 94.0 },
  { id: 'pv1', name: "WCEMS Uniform Polo (Men's)", item_url: null, price_note: 'No charge — provided by WCEMS', notes: 'Embroidered uniform polo, issued from stock.', category: 'provided', sort: 10, active: true, provided: true, max_per_order: 2, image_url: 'https://placehold.co/300x220/f4f4f2/999?text=Polo+M', price: null },
  { id: 'pv3', name: "WCEMS Uniform Polo (Women's)", item_url: null, price_note: 'No charge — provided by WCEMS', notes: "Embroidered uniform polo (women's cut), issued from stock.", category: 'provided', sort: 15, active: true, provided: true, max_per_order: 2, image_url: 'https://placehold.co/300x220/f4f4f2/999?text=Polo+W', price: null },
  { id: 'pv2', name: 'Undershirt', item_url: null, price_note: 'No charge — provided by WCEMS', notes: 'Duty undershirt, issued from stock.', category: 'provided', sort: 20, active: true, provided: true, max_per_order: 3, image_url: null, price: null },
]
const DEV_CATALOG: UniformCatalogItem[] = [
  { id: 'c1', item_url: 'https://www.galls.com/propper-1-4-zip-long-sleeve-soft-shell-job-shirt', name: 'Propper 1/4 Zip Soft Shell Job Shirt', image_url: 'https://placehold.co/300x220/f4f4f2/999?text=Job+Shirt', price: 77.74, order_count: 9, active: true },
  { id: 'c2', item_url: 'https://www.galls.com/511-taclite-pro-pants', name: '5.11 Taclite Pro Pants (navy)', image_url: null, price: 54.99, order_count: 7, active: true },
  { id: 'c3', item_url: 'https://www.galls.com/galls-g-tac-polo', name: 'Galls G-Tac Performance Polo', image_url: null, price: 32.0, order_count: 5, active: true },
]
const DEV_ORDERS: UniformOrder[] = [
  {
    id: 'o1', account_id: 'dev-acct', type: 'request', status: 'ordered', receipt_path: null,
    notes: null, denial_reason: null, balance_deducted: false,
    reimbursement_issued_at: null, reimbursement_issued_by: null, reimbursement_method: null,
    created_at: '2026-10-20T16:00:00Z', status_changed_at: '2026-10-22T16:00:00Z',
    followed_up_at: null, follow_up_note: null, galls_order_no: '10482291',
    uniform_order_items: [
      { id: 'i1', order_id: 'o1', item_name: 'Propper 1/4 Zip Soft Shell Job Shirt', item_url: 'https://www.galls.com/propper-1-4-zip-long-sleeve-soft-shell-job-shirt', size: 'L', qty: 1, amount: null, final_price: 77.74, tracking_number: '1Z999AA10123456784', status: 'ordered', denial_reason: null, is_jacket: false, is_provided: false, jacket_benefit: false, notified_at: null, notified_by: null, delivered_at: null, delivered_by: null, delivery_method: null },
    ],
  },
  {
    id: 'o2', account_id: 'dev-acct', type: 'request', status: 'pending', receipt_path: null,
    notes: null, denial_reason: null, balance_deducted: false,
    reimbursement_issued_at: null, reimbursement_issued_by: null, reimbursement_method: null,
    created_at: '2026-11-30T14:00:00Z', status_changed_at: '2026-11-30T14:00:00Z',
    followed_up_at: null, follow_up_note: null,
    uniform_order_items: [
      { id: 'i2', order_id: 'o2', item_name: '5.11 Taclite Pro Pants (navy)', item_url: 'https://www.galls.com/511-taclite-pro-pants', size: '34x32', qty: 2, amount: null, final_price: null, tracking_number: null, status: 'pending', denial_reason: null, is_jacket: false, is_provided: false, jacket_benefit: false, notified_at: null, notified_by: null, delivered_at: null, delivered_by: null, delivery_method: null },
    ],
  },
  {
    id: 'o3', account_id: 'dev-acct', type: 'request', status: 'delivered', receipt_path: null,
    notes: null, denial_reason: null, balance_deducted: true,
    reimbursement_issued_at: null, reimbursement_issued_by: null, reimbursement_method: null,
    created_at: '2026-09-02T10:00:00Z', status_changed_at: '2026-09-18T10:00:00Z',
    followed_up_at: null, follow_up_note: null,
    uniform_order_items: [
      { id: 'i3', order_id: 'o3', item_name: 'Galls G-Tac Performance Polo', item_url: 'https://www.galls.com/galls-g-tac-polo', size: 'L', qty: 2, amount: null, final_price: 64.0, tracking_number: null, status: 'delivered', denial_reason: null, is_jacket: false, is_provided: false, jacket_benefit: false, notified_at: '2026-09-15T10:00:00Z', notified_by: 'Laurel', delivered_at: '2026-09-18T10:00:00Z', delivered_by: 'Laurel', delivery_method: 'picked_up' },
    ],
  },
]

export interface SupervisorDelivery {
  id: string
  picked_up_by: string | null
  picked_up_at: string | null
  delivery_confirmed_at: string | null
  account: { name: string } | null
  uniform_order_items: Array<Pick<UniformOrderItem, 'item_name' | 'size' | 'qty' | 'status'>>
}

/* ── Singleton state ──────────────────────────────────────────────── */
const account = ref<UniformAccount | null>(null)
const supervisorDeliveries = ref<SupervisorDelivery[]>([])
const approvedItems = ref<UniformApprovedItem[]>([])
const catalog = ref<UniformCatalogItem[]>([])
const myOrders = ref<UniformOrder[]>([])
const myRequests = ref<UniformItemRequest[]>([])
const ready = ref(false)
let loadPromise: Promise<void> | null = null

const ORDER_SELECT = `
  id, account_id, type, status, receipt_path, notes, denial_reason, balance_deducted,
  reimbursement_issued_at, reimbursement_issued_by, reimbursement_method, created_at,
  over_allowance, over_amount, override_mode, pickup_preference,
  picked_up_by, picked_up_at, picked_up_supervisor_user_id,
  delivery_confirmed_at, delivery_confirmed_by,
  uniform_order_items (
    id, order_id, item_name, item_url, size, qty, amount, final_price, tracking_number,
    status, denial_reason, is_jacket, is_provided, jacket_benefit, fulfillment,
    notified_at, notified_by, delivered_at, delivered_by, delivery_method
  )
`

async function loadShared() {
  const [{ data: items }, { data: cat }] = await Promise.all([
    supabase
      .from('uniform_approved_items')
      .select('id, name, item_url, price_note, notes, category, sort, active, provided, max_per_order, image_url, fulfillment')
      .eq('active', true)
      .order('sort')
      .order('name'),
    supabase
      .from('uniform_catalog_cache')
      .select('id, item_url, name, image_url, price, order_count, active')
      .eq('active', true)
      .order('order_count', { ascending: false })
      .limit(60),
  ])
  const cache = (cat ?? []) as UniformCatalogItem[]
  /* The approved list stores name+URL only; photos and prices live in the
     unfurl cache. Join by URL, and keep approved items out of the catalog
     grid so a jacket never shows up in both sections. */
  const byUrl = new Map(cache.map((c) => [c.item_url, c]))
  const approved = ((items ?? []) as UniformApprovedItem[]).map((a) => {
    const hit = a.item_url ? byUrl.get(a.item_url) : undefined
    return { ...a, image_url: a.image_url ?? hit?.image_url ?? null, price: hit?.price ?? null }
  })
  const approvedUrls = new Set(approved.map((a) => a.item_url).filter(Boolean))
  approvedItems.value = approved
  catalog.value = cache.filter((c) => !approvedUrls.has(c.item_url))
}

async function loadMine() {
  const auth = useAuthStore()
  const uid = auth.appUser?.id
  if (!uid) return
  const { data: acct } = await supabase
    .from('uniform_accounts')
    .select('id, user_id, name, email, employee_type, annual_allowance, current_balance, is_admin, active, jacket_benefit_used_at')
    .eq('user_id', uid)
    .maybeSingle()
  account.value = (acct ?? null) as UniformAccount | null
  if (!account.value) {
    myOrders.value = []
    myRequests.value = []
    return
  }
  const [{ data: orders }, { data: reqs }] = await Promise.all([
    supabase
      .from('uniform_orders')
      .select(ORDER_SELECT)
      .eq('account_id', account.value.id)
      .order('created_at', { ascending: false }),
    supabase
      .from('uniform_item_requests')
      .select('id, item_name, item_url, reason, status, decided_by, decided_at, created_at')
      .eq('account_id', account.value.id)
      .order('created_at', { ascending: false }),
  ])
  myOrders.value = (orders ?? []) as unknown as UniformOrder[]
  myRequests.value = (reqs ?? []) as UniformItemRequest[]
}

export function useUniforms() {
  const auth = useAuthStore()

  async function load(force = false) {
    if (auth.usingDevStub) {
      if (!ready.value) {
        account.value = { ...DEV_ACCOUNT }
        approvedItems.value = [...DEV_APPROVED]
        catalog.value = [...DEV_CATALOG]
        myOrders.value = [...DEV_ORDERS]
        myRequests.value = []
        ready.value = true
      }
      return
    }
    if (loadPromise && !force) return loadPromise
    loadPromise = (async () => {
      await Promise.all([loadShared(), loadMine()])
      ready.value = true
    })()
    return loadPromise
  }

  async function refreshMine() {
    if (auth.usingDevStub) return
    await loadMine()
  }

  /** Submit a Galls request. Items carry name/url/size/qty/is_jacket.
   *  opts (flow v2): over-allowance flag + estimated shortfall at submit
   *  time, and the employee's pickup preference. */
  async function submitOrder(
    items: Array<{ item_name: string; item_url: string | null; size: string | null; qty: number; is_jacket: boolean; is_provided: boolean; fulfillment?: string }>,
    notes: string,
    opts?: { overAllowance?: boolean; overAmount?: number; pickupPreference?: 'supervisor' | 'self' },
  ): Promise<string | null> {
    if (auth.usingDevStub) {
      const o: UniformOrder = {
        id: `dev-${Date.now()}`, account_id: 'dev-acct', type: 'request', status: 'pending',
        receipt_path: null, notes: notes || null, denial_reason: null, balance_deducted: false,
        reimbursement_issued_at: null, reimbursement_issued_by: null, reimbursement_method: null,
        created_at: new Date().toISOString(),
        uniform_order_items: items.map((it, i) => ({
          id: `dev-i-${i}`, order_id: 'dev', status: 'pending', amount: null, final_price: null,
          tracking_number: null, denial_reason: null, jacket_benefit: false,
          notified_at: null, notified_by: null, delivered_at: null, delivered_by: null, delivery_method: null,
          ...it,
        })),
      }
      myOrders.value = [o, ...myOrders.value]
      return null
    }
    if (!account.value) return 'No uniform account found for your login — check with admin.'
    const { data: order, error } = await supabase
      .from('uniform_orders')
      .insert({
        account_id: account.value.id, type: 'request', status: 'pending', notes: notes.trim() || null,
        over_allowance: !!opts?.overAllowance,
        over_amount: opts?.overAllowance ? Math.round((opts?.overAmount ?? 0) * 100) / 100 : null,
        pickup_preference: opts?.pickupPreference ?? 'supervisor',
      })
      .select('id')
      .single()
    if (error || !order) return 'Could not submit the order. Try again.'
    const { error: itemsErr } = await supabase.from('uniform_order_items').insert(
      items.map((it) => ({
        order_id: order.id,
        item_name: it.item_name.trim(),
        item_url: it.item_url?.trim() || null,
        size: it.size?.trim() || null,
        qty: it.qty,
        is_jacket: it.is_jacket,
        is_provided: it.is_provided,
        fulfillment: it.fulfillment ?? 'galls',
        status: 'pending',
      })),
    )
    if (itemsErr) return 'The order saved but its items did not — contact admin.'
    await refreshMine()
    return null
  }

  /** Submit a reimbursement: receipt file + item lines. */
  async function submitReimbursement(
    file: File,
    items: Array<{ item_name: string; amount: number }>,
    notes: string,
  ): Promise<string | null> {
    if (auth.usingDevStub) {
      myOrders.value = [
        {
          id: `dev-${Date.now()}`, account_id: 'dev-acct', type: 'reimbursement', status: 'pending',
          receipt_path: 'dev', notes: notes || null, denial_reason: null, balance_deducted: false,
          reimbursement_issued_at: null, reimbursement_issued_by: null, reimbursement_method: null,
          created_at: new Date().toISOString(),
          uniform_order_items: items.map((it, i) => ({
            id: `dev-r-${i}`, order_id: 'dev', item_name: it.item_name, item_url: null, size: null, qty: 1,
            amount: it.amount, final_price: null, tracking_number: null, status: 'pending', denial_reason: null,
            is_jacket: false, is_provided: false, jacket_benefit: false, notified_at: null, notified_by: null,
            delivered_at: null, delivered_by: null, delivery_method: null,
          })),
        },
        ...myOrders.value,
      ]
      return null
    }
    if (!account.value) return 'No uniform account found for your login — check with admin.'
    const ext = file.name.split('.').pop() || 'jpg'
    const path = `${account.value.id}/${Date.now()}.${ext}`
    const { error: upErr } = await supabase.storage.from('uniform-receipts').upload(path, file, { upsert: false })
    if (upErr) return 'The receipt photo failed to upload. Try again.'
    const { data: order, error } = await supabase
      .from('uniform_orders')
      .insert({ account_id: account.value.id, type: 'reimbursement', status: 'pending', receipt_path: path, notes: notes.trim() || null })
      .select('id')
      .single()
    if (error || !order) return 'Could not submit the request. Try again.'
    const { error: itemsErr } = await supabase.from('uniform_order_items').insert(
      items.map((it) => ({ order_id: order.id, item_name: it.item_name.trim(), amount: it.amount, status: 'pending' })),
    )
    if (itemsErr) return 'The request saved but its items did not — contact admin.'
    await refreshMine()
    return null
  }

  /** Ask for an item to be added to the approved list. */
  async function submitItemRequest(item_name: string, item_url: string, reason: string): Promise<string | null> {
    if (auth.usingDevStub) {
      myRequests.value = [
        { id: `dev-${Date.now()}`, item_name, item_url: item_url || null, reason: reason || null, status: 'pending', decided_by: null, decided_at: null, created_at: new Date().toISOString() },
        ...myRequests.value,
      ]
      return null
    }
    if (!account.value) return 'No uniform account found for your login — check with admin.'
    const { error } = await supabase.from('uniform_item_requests').insert({
      account_id: account.value.id,
      requested_by_name: account.value.name,
      item_name: item_name.trim(),
      item_url: item_url.trim() || null,
      reason: reason.trim() || null,
    })
    if (error) return 'Could not send the request. Try again.'
    await refreshMine()
    return null
  }

  /** Unfurl a Galls product link into {name, image, price}. */
  async function unfurl(url: string): Promise<UnfurlResult | { error: string }> {
    if (auth.usingDevStub) {
      await new Promise((r) => setTimeout(r, 400))
      return { url, name: 'Galls Sample Product (dev)', image: null, price: 49.99 }
    }
    const { data, error } = await supabase.functions.invoke('uniform-unfurl', { body: { url } })
    if (error) return { error: 'Preview failed — check the link.' }
    if (data?.error) return { error: String(data.error) }
    return data as UnfurlResult
  }

  /** Confirm a picked-up order made it to the employee (employee, the
   *  named supervisor, or admin — the DB function checks who you are). */
  async function confirmDelivery(orderId: string): Promise<string | null> {
    if (auth.usingDevStub) {
      const o = myOrders.value.find((x) => x.id === orderId)
      if (o) {
        o.delivery_confirmed_at = new Date().toISOString()
        o.status = 'delivered'
        for (const i of o.uniform_order_items) if (i.status === 'out') i.status = 'delivered'
      }
      return null
    }
    const { error } = await supabase.rpc('uniform_confirm_delivery', { p_order_id: orderId })
    if (error) return 'Could not confirm — reload and try again.'
    await refreshMine()
    await loadSupervisorDeliveries()
    return null
  }

  /** Deliveries the signed-in user picked up as a supervisor and has not
   *  yet confirmed handing off. */
  async function loadSupervisorDeliveries() {
    if (auth.usingDevStub) return
    const uid = auth.appUser?.id
    if (!uid) return
    const { data } = await supabase
      .from('uniform_orders')
      .select(`id, picked_up_by, picked_up_at, delivery_confirmed_at,
               account:uniform_accounts (name),
               uniform_order_items (item_name, size, qty, status)`)
      .eq('picked_up_supervisor_user_id', uid)
      .is('delivery_confirmed_at', null)
      .order('picked_up_at', { ascending: false })
    supervisorDeliveries.value = (data ?? []) as unknown as SupervisorDelivery[]
  }

  const jacketBenefitAvailable = computed(() => !!account.value && !account.value.jacket_benefit_used_at)
  const usedAmount = computed(() =>
    account.value ? Math.max(0, account.value.annual_allowance - account.value.current_balance) : 0,
  )

  return {
    account, approvedItems, catalog, myOrders, myRequests, ready, supervisorDeliveries,
    jacketBenefitAvailable, usedAmount,
    load, refreshMine, submitOrder, submitReimbursement, submitItemRequest, unfurl,
    confirmDelivery, loadSupervisorDeliveries,
  }
}

export function fmtMoney(v: number | null | undefined): string {
  return Number(v ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function fmtOrderDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

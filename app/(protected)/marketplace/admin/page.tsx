'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Clock } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { createClient } from '@/lib/supabase/client';
import { MARKETPLACE_ENABLED, formatPkr } from '@/lib/marketplace/shared';
import { MoneySummary, PayoutTotals, StatusModeration, VendorScores, type MoneyRow } from '@/components/marketplace/AdminInsights';
import { ModeratorManager } from '@/components/marketplace/ModeratorManager';
import { OrderInquiries } from '@/components/marketplace/OrderInquiries';
import { WaitingSignups } from '@/components/marketplace/WaitingSignups';
import { NO_ACCESS, can, isStaff, loadStaffAccess, type StaffAccess } from '@/lib/marketplace/staff';

interface PrivateRow {
  vendor_price: number | string;
  commission: number | string;
  vendor_paid_at: string | null;
}

interface OrderRow {
  id: string;
  order_no: string;
  product_name: string;
  package_title: string;
  vendor_name: string;
  price: number | string;
  customer_name: string;
  customer_whatsapp: string;
  customer_email: string | null;
  notes: string | null;
  package_description: string | null;
  package_warranty: string | null;
  package_duration_months: number | null;
  status: string;
  delivery_hours: number;
  confirm_hours: number;
  problem_reason: string | null;
  created_at: string;
  delivery_due_at: string | null;
  confirm_deadline_at: string | null;
  mp_order_private: PrivateRow | PrivateRow[] | null;
}

const STATUS_LABEL: Record<string, string> = {
  requested: 'New request',
  awaiting_payment: 'Waiting for payment',
  payment_confirmed: 'Paid, timer running',
  with_vendor: 'With vendor',
  received_checked: 'Received and checked',
  delivered: 'Delivered, waiting customer',
  completed: 'Completed',
  disputed: 'Problem reported',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
};

interface Action {
  to: string;
  label: string;
  danger?: boolean;
}

// The buttons shown for each status (the database enforces the same rules)
const ACTIONS: Record<string, Action[]> = {
  requested: [
    { to: 'awaiting_payment', label: 'Payment details sent' },
    { to: 'cancelled', label: 'Cancel', danger: true },
  ],
  awaiting_payment: [
    { to: 'payment_confirmed', label: 'Payment received' },
    { to: 'cancelled', label: 'Cancel', danger: true },
  ],
  payment_confirmed: [
    { to: 'with_vendor', label: 'Sent to vendor' },
    { to: 'refunded', label: 'Refund', danger: true },
  ],
  with_vendor: [
    { to: 'received_checked', label: 'Received and checked' },
    { to: 'refunded', label: 'Refund', danger: true },
  ],
  received_checked: [
    { to: 'delivered', label: 'Delivered to customer' },
    { to: 'refunded', label: 'Refund', danger: true },
  ],
  delivered: [
    { to: 'completed', label: 'Mark completed' },
    { to: 'refunded', label: 'Refund', danger: true },
  ],
  disputed: [
    { to: 'with_vendor', label: 'Send back to vendor' },
    { to: 'completed', label: 'Mark completed' },
    { to: 'refunded', label: 'Refund', danger: true },
  ],
};

const FILTERS: { key: string; label: string }[] = [
  { key: 'attention', label: 'Needs attention' },
  { key: 'open', label: 'Open' },
  { key: 'problems', label: 'Problems' },
  { key: 'payout', label: 'To pay vendor' },
  { key: 'done', label: 'Finished' },
  { key: 'all', label: 'All' },
];

const CLOSED = ['completed', 'cancelled', 'refunded'];

// A short "what to press next" line for the admin
const NEXT_STEP: Record<string, string> = {
  requested: 'Next: send the payment details on WhatsApp, then press "Payment details sent".',
  awaiting_payment: 'Next: when the customer has paid, press "Payment received". This starts the delivery clock.',
  payment_confirmed: 'Next: contact the vendor, then press "Sent to vendor".',
  with_vendor: 'Next: when you have the package and checked it, press "Received and checked".',
  received_checked: 'Next: give the package to the customer, then press "Delivered to customer".',
  delivered: 'Next: wait for the customer to confirm. You can send a reminder on WhatsApp.',
  disputed: 'The customer reported a problem. Contact the customer and the vendor, then choose what to do.',
};

// An order needs your attention when a deadline has passed or the customer reported a problem
function needsAttention(o: { status: string; delivery_due_at: string | null; confirm_deadline_at: string | null }): string | null {
  const now = Date.now();
  if (o.status === 'disputed') return 'Customer reported a problem';
  if (
    ['payment_confirmed', 'with_vendor', 'received_checked'].includes(o.status) &&
    o.delivery_due_at &&
    new Date(o.delivery_due_at).getTime() < now
  )
    return 'Delivery is late';
  if (o.status === 'delivered' && o.confirm_deadline_at && new Date(o.confirm_deadline_at).getTime() < now)
    return 'Customer did not confirm in time';
  return null;
}

function getPrivate(o: OrderRow): PrivateRow | null {
  const p = o.mp_order_private;
  return Array.isArray(p) ? p[0] ?? null : p;
}

function formatDate(value: string | null): string {
  if (!value) return '-';
  try {
    return new Date(value).toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return value;
  }
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

// A live clock that ticks every second: 23:59:41 left, or 00:12:05 late (red)
function Countdown({ target, label }: { target: string; label: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const diff = new Date(target).getTime() - now;
  const late = diff < 0;
  const total = Math.floor(Math.abs(diff) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  return (
    <div
      className={
        'inline-flex items-center gap-2 rounded-xl border px-3 py-2 ' +
        (late
          ? 'border-red-500/40 bg-red-500/10 text-red-600'
          : 'border-border/60 bg-muted/50 text-foreground')
      }
    >
      <Clock className="h-4 w-4" />
      <div className="leading-tight">
        <div className="text-[11px] font-semibold text-muted-foreground">{label}</div>
        <div className="font-mono text-lg font-extrabold tabular-nums">
          {pad2(h)}:{pad2(m)}:{pad2(sec)}
          <span className="ml-1.5 text-xs font-semibold">{late ? 'late' : 'left'}</span>
        </div>
        <div className="text-[11px] text-muted-foreground">Due {formatDate(target)}</div>
      </div>
    </div>
  );
}

function onlyDigits(v: string): string {
  return v.replace(/[^0-9]/g, '');
}

export default function MarketplaceAdminPage() {
  if (!MARKETPLACE_ENABLED) {
    return (
      <div className="max-w-xl mx-auto py-24 text-center space-y-2">
        <h1 className="text-2xl font-extrabold text-foreground">Marketplace</h1>
        <p className="text-sm text-muted-foreground">This page is not available yet.</p>
      </div>
    );
  }
  return <AdminOrders />;
}

function AdminOrders() {
  const [loading, setLoading] = useState(true);
  const [access, setAccess] = useState<StaffAccess>(NO_ACCESS);
  const [error, setError] = useState<string | null>(null);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [filter, setFilter] = useState('attention');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const seenInquiries = useRef<Set<string> | null>(null); // to announce only inquiries that arrive while the page is open
  const [pendingVendors, setPendingVendors] = useState(0);
  const [vendorWarnings, setVendorWarnings] = useState(0);
  const [view, setView] = useState<'inquiries' | 'orders' | 'vendors' | 'statuses' | 'moderators' | 'signups' | null>(null);

  const load = useCallback(async () => {
    try {
      const supabase = createClient();
      // Super Admin sees everything; a moderator only what the Super Admin ticked (the database checks again)
      const acc = await loadStaffAccess(supabase);
      setAccess(acc);
      if (!isStaff(acc)) return;
      setView((v) =>
        v ??
        (can(acc, 'orders_view') ? 'inquiries' : can(acc, 'vendors') || can(acc, 'insights') ? 'vendors' : can(acc, 'statuses') ? 'statuses' : can(acc, 'signups') ? 'signups' : acc.super ? 'moderators' : null)
      );
      if (can(acc, 'vendors')) {
        const pv = await supabase.from('mp_vendors').select('id', { count: 'exact', head: true }).eq('status', 'pending');
        setPendingVendors(pv.count ?? 0);
        const wa = await supabase.from('mp_vendor_alerts').select('id', { count: 'exact', head: true }).eq('seen', false);
        setVendorWarnings(wa.count ?? 0);
      }
      if (!can(acc, 'orders_view')) {
        setError(null);
        return;
      }
      await supabase.rpc('mp_auto_complete_due');
      const columns =
        'id, order_no, product_name, package_title, vendor_name, price, customer_name, customer_whatsapp, customer_email, notes, package_description, package_warranty, package_duration_months, status, delivery_hours, confirm_hours, problem_reason, created_at, delivery_due_at, confirm_deadline_at, mp_order_private(vendor_price, commission, vendor_paid_at)';
      const { data, error: err } = await supabase
        .from('mp_orders')
        .select(columns)
        .order('created_at', { ascending: false })
        .limit(200);
      if (err) throw new Error(err.message);
      const list = (data ?? []) as unknown as OrderRow[];
      // Requests waiting for a reply are always loaded, however old they are, so none is ever missed
      const waiting = await supabase
        .from('mp_orders')
        .select(columns)
        .in('status', ['requested', 'awaiting_payment'])
        .order('created_at', { ascending: true })
        .limit(1000);
      if (waiting.error) throw new Error(waiting.error.message);
      const have = new Set(list.map((o) => o.id));
      for (const o of (waiting.data ?? []) as unknown as OrderRow[]) if (!have.has(o.id)) list.push(o);
      setOrders(list);
      const pendingNow = list.filter((o) => o.status === 'requested');
      if (seenInquiries.current) {
        const fresh = pendingNow.filter((o) => !seenInquiries.current?.has(o.id));
        if (fresh.length > 0)
          toast.warning(fresh.length === 1 ? 'New order inquiry: ' + fresh[0].order_no : fresh.length + ' new order inquiries', { duration: 15000 });
      }
      seenInquiries.current = new Set(pendingNow.map((o) => o.id));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load orders');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Look for new orders every 30 seconds, and make the counters re-check deadlines every 30 seconds
  useEffect(() => {
    const id = setInterval(() => {
      load();
      setTick((t) => t + 1);
    }, 30000);
    return () => clearInterval(id);
  }, [load]);

  const changeStatus = async (o: { id: string; order_no: string }, a: Action) => {
    if (busyId) return;
    if (a.danger && !window.confirm(a.label + ' order ' + o.order_no + '? This cannot be undone.')) return;
    setBusyId(o.id);
    try {
      const supabase = createClient();
      const { error: err } = await supabase.rpc('mp_admin_set_status', {
        p_order: o.id,
        p_new: a.to,
        p_note: null,
      });
      if (err) throw new Error(err.message);
      toast.success(o.order_no + ': ' + (STATUS_LABEL[a.to] ?? a.to));
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not change the status');
    } finally {
      setBusyId(null);
    }
  };

  const markVendorPaid = async (o: OrderRow) => {
    if (busyId) return;
    if (!window.confirm('Mark the vendor as paid for ' + o.order_no + '?')) return;
    setBusyId(o.id);
    try {
      const supabase = createClient();
      const { error: err } = await supabase.rpc('mp_admin_mark_vendor_paid', { p_order: o.id });
      if (err) throw new Error(err.message);
      toast.success(o.order_no + ': vendor marked as paid');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusyId(null);
    }
  };

  const matches = (o: OrderRow, key: string): boolean => {
    const p = getPrivate(o);
    if (key === 'attention') return needsAttention(o) !== null;
    if (key === 'open') return !CLOSED.includes(o.status);
    if (key === 'problems') return o.status === 'disputed';
    if (key === 'payout') return o.status === 'completed' && !p?.vendor_paid_at;
    if (key === 'done') return CLOSED.includes(o.status);
    return true;
  };

  // The numbers shown on the filter buttons
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const f of FILTERS) c[f.key] = orders.filter((o) => matches(o, f.key)).length;
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders, tick]);
  const newCount = useMemo(() => orders.filter((o) => o.status === 'requested').length, [orders]);
  // Also show the number of pending inquiries in the browser tab
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\) /, '');
    document.title = newCount > 0 ? '(' + newCount + ') ' + base : base;
    return () => {
      document.title = document.title.replace(/^\(\d+\) /, '');
    };
  }, [newCount]);
  const moneyRows: MoneyRow[] = useMemo(
    () =>
      orders.map((o) => {
        const p = getPrivate(o);
        return {
          status: o.status,
          vendor_name: o.vendor_name,
          price: o.price,
          vendor_price: p ? Number(p.vendor_price) : null,
          commission: p ? Number(p.commission) : null,
          vendor_paid_at: p?.vendor_paid_at ?? null,
        };
      }),
    [orders]
  );

  const visible = useMemo(() => {
    return orders.filter((o) => matches(o, filter));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders, filter, tick]);

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto space-y-4 pb-12">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
    );
  }

  const showMoney = can(access, 'insights') || can(access, 'vendor_payments');
  const canManageOrders = can(access, 'orders_manage');
  const canPayVendors = can(access, 'vendor_payments');

  if (!isStaff(access)) {
    return (
      <div className="max-w-xl mx-auto py-24 text-center space-y-2">
        <h1 className="text-2xl font-extrabold text-foreground">Admin only</h1>
        <p className="text-sm text-muted-foreground">{error ?? 'You do not have access to this page.'}</p>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-12">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-foreground">Marketplace admin</h1>
          <p className="text-xs font-semibold text-muted-foreground">
            {access.super ? 'You are the Super Admin (full control).' : 'You are a moderator. You see only the parts the Super Admin allowed.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(can(access, 'catalog') || can(access, 'vendors')) && (
          <Link
            href="/marketplace/admin/catalog"
            className="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90"
          >
            Catalog
          </Link>
          )}
          <Button size="sm" variant="outline" onClick={() => load()}>
            Refresh
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1 rounded-xl bg-muted p-1 w-fit">
        {([
          ['inquiries', 'New Order Inquiries', can(access, 'orders_view')],
          ['orders', 'Orders', can(access, 'orders_view')],
          ['vendors', 'Vendor scores', can(access, 'vendors') || can(access, 'insights')],
          ['statuses', 'Vendor statuses', can(access, 'statuses')],
          ['signups', 'Waiting sign-ups', can(access, 'signups')],
          ['moderators', 'Moderators', access.super],
        ] as const).filter(([, , show]) => show).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setView(key)}
            className={
              'rounded-lg px-4 py-2 text-sm font-semibold transition-colors ' +
              (view === key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')
            }
          >
            {label}
            {key === 'inquiries' && newCount > 0 && (
              <span className="ml-1.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-red-600 px-1.5 text-[11px] font-extrabold text-white">
                {newCount}
              </span>
            )}
          </button>
        ))}
      </div>

      {view === 'inquiries' && can(access, 'orders_view') && (
        <OrderInquiries
          rows={orders}
          canManage={canManageOrders}
          busyId={busyId}
          onAction={(row, a) => changeStatus(row, a)}
          onOpenOrders={() => {
            setView('orders');
            setFilter('open');
          }}
        />
      )}
      {view === 'vendors' && <VendorScores />}
      {view === 'statuses' && <StatusModeration />}
      {view === 'moderators' && access.super && <ModeratorManager />}
      {view === 'signups' && can(access, 'signups') && <WaitingSignups />}

      {view === 'orders' && showMoney && <MoneySummary rows={moneyRows} />}

      {view === 'orders' && (
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={
              'px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ' +
              (filter === f.key
                ? 'bg-primary text-primary-foreground border-primary'
                : 'border-border/60 text-muted-foreground hover:text-foreground hover:bg-accent')
            }
          >
            {f.label}
            {f.key !== 'all' && f.key !== 'done' && counts[f.key] > 0 && (
              <span
                className={
                  'ml-1.5 inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 text-[11px] font-extrabold ' +
                  (filter === f.key ? 'bg-white text-primary' : 'bg-red-600 text-white')
                }
              >
                {counts[f.key]}
              </span>
            )}
          </button>
        ))}
      </div>
      )}

      {error && <p className="text-xs font-semibold text-red-600 break-words">{error}</p>}

      {view !== 'moderators' && view !== 'signups' && pendingVendors > 0 && (
        <Link
          href="/marketplace/admin/catalog?tab=vendors"
          className="block w-full rounded-xl bg-primary/15 px-4 py-3 text-sm font-bold text-primary"
        >
          {pendingVendors} vendor {pendingVendors === 1 ? 'application is' : 'applications are'} waiting for your approval. Tap to open the Vendors tab.
        </Link>
      )}

      {view !== 'moderators' && view !== 'signups' && vendorWarnings > 0 && (
        <Link
          href="/marketplace/admin/catalog?tab=vendors"
          className="block w-full rounded-xl bg-red-500/15 px-4 py-3 text-sm font-bold text-red-700 dark:text-red-300"
        >
          {vendorWarnings} vendor {vendorWarnings === 1 ? 'warning' : 'warnings'}: a vendor tried to write contact details or a real name. Tap to open the Vendors tab.
        </Link>
      )}

      {view === 'orders' && filter === 'payout' && showMoney && <PayoutTotals rows={moneyRows} />}

      {view !== 'inquiries' && can(access, 'orders_view') && newCount > 0 && (
        <button
          type="button"
          onClick={() => setView('inquiries')}
          className="w-full rounded-xl bg-amber-500/15 px-4 py-3 text-left text-sm font-bold text-amber-700 dark:text-amber-300"
        >
          You have {newCount} new order {newCount === 1 ? 'inquiry' : 'inquiries'} waiting. Tap to see them.
        </button>
      )}

      {view !== 'orders' ? null : visible.length === 0 ? (
        <div className="rounded-2xl border border-border/60 bg-card p-10 text-center text-sm text-muted-foreground">
          No orders here.
        </div>
      ) : (
        <div className="space-y-4">
          {visible.map((o) => {
            const p = getPrivate(o);
            const actions = ACTIONS[o.status] ?? [];
            const alert = needsAttention(o);
            const waText =
              o.status === 'delivered'
                ? 'Hello ' + o.customer_name + ', this is OrbinexaCSV. Your order ' + o.order_no +
                  ' was delivered. Please check it and press Confirm on the My orders page, or tell us if there is a problem.'
                : 'Hello ' + o.customer_name + ', this is OrbinexaCSV about your order ' + o.order_no + '.';
            return (
              <div
                key={o.id}
                className="rounded-2xl border border-border/60 bg-card p-4 sm:p-5 shadow-sm space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-extrabold text-foreground">{o.order_no}</span>
                    <Badge variant={o.status === 'disputed' ? 'ai' : 'category'}>
                      {STATUS_LABEL[o.status] ?? o.status}
                    </Badge>
                  </div>
                  <span className="text-xs text-muted-foreground">{formatDate(o.created_at)}</span>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 text-sm">
                  <div className="space-y-0.5">
                    <p className="font-bold text-foreground">
                      {o.product_name} ({o.package_title})
                    </p>
                    <p className="text-muted-foreground">Vendor: {o.vendor_name}</p>
                    <p className="text-muted-foreground">
                      Customer price: <span className="font-bold text-foreground">{formatPkr(Number(o.price))}</span>
                    </p>
                    {p && showMoney && (
                      <p className="text-muted-foreground">
                        Vendor price {formatPkr(Number(p.vendor_price))} | Your commission{' '}
                        {formatPkr(Number(p.commission))}
                      </p>
                    )}
                  </div>
                  <div className="space-y-0.5">
                    <p className="font-bold text-foreground">{o.customer_name}</p>
                    <p className="text-muted-foreground">{o.customer_whatsapp}</p>
                    {o.customer_email && <p className="text-muted-foreground break-all">{o.customer_email}</p>}
                    {o.notes && <p className="text-muted-foreground break-words">Notes: {o.notes}</p>}
                    {(o.package_description || o.package_warranty) && (
                      <details className="pt-1">
                        <summary className="cursor-pointer font-semibold text-foreground">What the customer was promised</summary>
                        <div className="mt-1 space-y-1 rounded-lg bg-muted/50 p-2">
                          {o.package_warranty && <p className="text-muted-foreground">Warranty: {o.package_warranty}</p>}
                          {o.package_duration_months && <p className="text-muted-foreground">Duration: {o.package_duration_months} month(s)</p>}
                          {o.package_description && <p className="whitespace-pre-line break-words text-muted-foreground">{o.package_description}</p>}
                        </div>
                      </details>
                    )}
                  </div>
                </div>

                {NEXT_STEP[o.status] && (
                  <p className="text-xs font-semibold text-muted-foreground">{NEXT_STEP[o.status]}</p>
                )}

                {alert && (
                  <div className="rounded-xl bg-amber-500/15 px-3 py-2 text-xs font-bold text-amber-700 dark:text-amber-300">
                    Needs your attention: {alert}
                  </div>
                )}

                {(o.delivery_due_at || o.confirm_deadline_at) && (
                  <div className="flex flex-wrap gap-3">
                    {o.delivery_due_at && ['payment_confirmed', 'with_vendor', 'received_checked', 'disputed'].includes(o.status) && (
                      <Countdown target={o.delivery_due_at} label="Delivery time" />
                    )}
                    {o.confirm_deadline_at && o.status === 'delivered' && (
                      <Countdown target={o.confirm_deadline_at} label="Customer must confirm in" />
                    )}
                  </div>
                )}

                {o.problem_reason && (
                  <div className="rounded-xl bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300 break-words">
                    Problem reported: {o.problem_reason}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {canManageOrders && actions.map((a) => (
                    <Button
                      key={a.to}
                      size="sm"
                      variant={a.danger ? 'outline' : 'default'}
                      disabled={busyId === o.id}
                      onClick={() => changeStatus(o, a)}
                    >
                      {a.label}
                    </Button>
                  ))}
                  {o.status === 'completed' &&
                    (p?.vendor_paid_at ? (
                      <span className="text-xs font-semibold text-green-600">
                        Vendor paid {formatDate(p.vendor_paid_at)}
                      </span>
                    ) : canPayVendors && (
                      <Button size="sm" disabled={busyId === o.id} onClick={() => markVendorPaid(o)}>
                        Vendor paid
                      </Button>
                    ))}
                  <a
                    href={'https://wa.me/' + onlyDigits(o.customer_whatsapp) + '?text=' + encodeURIComponent(waText)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center rounded-md bg-[#25D366] px-3 py-1.5 text-xs font-bold text-white hover:opacity-90"
                  >
                    {o.status === 'delivered' ? 'Remind customer on WhatsApp' : 'WhatsApp customer'}
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

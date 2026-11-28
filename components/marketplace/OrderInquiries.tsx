'use client';

// Admin: "New Order Inquiries". It shows the saved order requests with simple inquiry statuses.
// An inquiry becomes a confirmed order only when the team presses "Payment verified".

import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  INQUIRY_STATUSES,
  buildInquiryMessage,
  copyText,
  formatInquiryDate,
  formatPkr,
  inquiryStatus,
  type InquiryRecord,
  type InquiryStatus,
} from '@/lib/marketplace/shared';

export interface InquiryRow extends InquiryRecord {
  id: string;
  status: string;
}

const NEXT: Record<string, { to: string; label: string; danger?: boolean }[]> = {
  requested: [
    { to: 'awaiting_payment', label: 'Mark contacted' },
    { to: 'cancelled', label: 'Cancel', danger: true },
  ],
  awaiting_payment: [
    { to: 'payment_confirmed', label: 'Payment verified, confirm order' },
    { to: 'cancelled', label: 'Cancel', danger: true },
  ],
};

const CARD: Record<InquiryStatus, string> = {
  Pending: 'border-amber-500/60 bg-amber-500/10',
  Contacted: 'border-border/60 bg-card',
  Processing: 'border-border/60 bg-card',
  Completed: 'border-border/60 bg-card',
  Cancelled: 'border-border/60 bg-card opacity-75',
};

export function OrderInquiries({
  rows,
  canManage,
  busyId,
  onAction,
  onOpenOrders,
}: {
  rows: InquiryRow[];
  canManage: boolean;
  busyId: string | null;
  onAction: (row: InquiryRow, action: { to: string; label: string; danger?: boolean }) => void;
  onOpenOrders: () => void;
}) {
  const [filter, setFilter] = useState<InquiryStatus | 'All'>('Pending');
  const [search, setSearch] = useState('');

  const counts = useMemo(() => {
    const c: Record<string, number> = { All: rows.length };
    for (const s of INQUIRY_STATUSES) c[s] = 0;
    for (const r of rows) c[inquiryStatus(r.status)] += 1;
    return c;
  }, [rows]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows
      .filter((r) => filter === 'All' || inquiryStatus(r.status) === filter)
      .filter(
        (r) =>
          !q ||
          [r.order_no, r.customer_name, r.customer_whatsapp, r.customer_email, r.product_name, r.package_title, r.vendor_name].some((v) =>
            (v ?? '').toLowerCase().includes(q)
          )
      )
      // the longest-waiting pending request first, everything else newest first
      .sort((a, b) => (filter === 'Pending' ? 1 : -1) * (new Date(a.created_at).getTime() - new Date(b.created_at).getTime()));
  }, [rows, filter, search]);

  return (
    <section className="space-y-4" aria-label="New Order Inquiries">
      <div>
        <h2 className="text-xl font-extrabold text-foreground">New Order Inquiries</h2>
        <p className="text-xs text-muted-foreground">
          Every request is saved here, even if the buyer never sends the WhatsApp message. It is not a confirmed order until you verify the payment.
        </p>
      </div>

      {counts.Pending > 0 && (
        <button
          type="button"
          onClick={() => setFilter('Pending')}
          className="w-full rounded-xl bg-red-600 px-4 py-3 text-left text-sm font-bold text-white"
        >
          {counts.Pending} pending {counts.Pending === 1 ? 'inquiry needs' : 'inquiries need'} your reply.
        </button>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {([...INQUIRY_STATUSES, 'All'] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setFilter(s)}
            className={
              'rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ' +
              (filter === s
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border/60 text-muted-foreground hover:bg-accent hover:text-foreground')
            }
          >
            {s} ({counts[s]})
          </button>
        ))}
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search ID, buyer, package or vendor"
          aria-label="Search inquiries"
          className="h-9 w-full rounded-full border border-border/60 bg-card px-4 text-xs text-foreground sm:ml-auto sm:w-64"
        />
      </div>

      {visible.length === 0 ? (
        <div className="rounded-2xl border border-border/60 bg-card p-10 text-center text-sm text-muted-foreground">No inquiries here.</div>
      ) : (
        visible.map((r) => {
          const st = inquiryStatus(r.status);
          const actions = canManage ? NEXT[r.status] ?? [] : [];
          const waText = 'Hello ' + r.customer_name + ', this is OrbinexaCSV about your order inquiry ' + r.order_no + '.';
          return (
            <article key={r.id} className={'space-y-3 rounded-2xl border p-4 shadow-sm sm:p-5 ' + CARD[st]}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-extrabold text-foreground">{r.order_no}</span>
                  <Badge variant={st === 'Pending' ? 'ai' : 'category'}>{st}</Badge>
                </div>
                <span className="text-xs text-muted-foreground">{formatInquiryDate(r.created_at)}</span>
              </div>
              <div className="grid gap-3 text-sm sm:grid-cols-2">
                <div className="min-w-0 space-y-0.5 text-muted-foreground">
                  <p className="font-bold text-foreground break-words">
                    {r.product_name} ({r.package_title})
                  </p>
                  <p>Vendor: {r.vendor_name}</p>
                  <p>
                    Price: <span className="font-bold text-foreground">{formatPkr(Number(r.price))}</span>
                  </p>
                </div>
                <div className="min-w-0 space-y-0.5 text-muted-foreground">
                  <p className="font-bold text-foreground break-words">{r.customer_name}</p>
                  <p>{r.customer_whatsapp}</p>
                  {r.customer_email && <p className="break-all">{r.customer_email}</p>}
                  {r.notes && <p className="whitespace-pre-line break-words">Notes: {r.notes}</p>}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={'https://wa.me/' + r.customer_whatsapp.replace(/[^0-9]/g, '').replace(/^0(?=3\d{9}$)/, '92') + '?text=' + encodeURIComponent(waText)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center rounded-md bg-[#128C4B] px-3 text-xs font-bold text-white hover:opacity-90"
                >
                  WhatsApp buyer
                </a>
                {actions.map((a) => (
                  <Button key={a.to} size="sm" variant={a.danger ? 'outline' : 'default'} disabled={busyId === r.id} onClick={() => onAction(r, a)}>
                    {a.label}
                  </Button>
                ))}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    if (await copyText(buildInquiryMessage(r))) toast.success('Inquiry copied');
                    else toast.error('Could not copy');
                  }}
                >
                  Copy inquiry
                </Button>
                {st === 'Processing' && (
                  <Button size="sm" variant="outline" onClick={onOpenOrders}>
                    Open in Orders
                  </Button>
                )}
              </div>
            </article>
          );
        })
      )}
    </section>
  );
}

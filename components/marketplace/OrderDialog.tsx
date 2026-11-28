'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createClient } from '@/lib/supabase/client';
import { INQUIRY_COLUMNS, MpListing, buildInquiryMessage, formatPkr, type InquiryRecord } from '@/lib/marketplace/shared';
import { OrderInquiryPopup } from '@/components/marketplace/OrderInquiryPopup';

// ---------- Order form (opens on top of the page) ----------
interface Draft {
  name: string;
  whatsapp: string;
  email: string;
  notes: string;
}

// What the buyer typed stays in this browser tab until the inquiry is saved, so a closed form loses nothing
const draftKey = (listingId: string) => 'mp-order-draft:' + listingId;

function readDraft(listingId: string): Draft {
  const empty: Draft = { name: '', whatsapp: '', email: '', notes: '' };
  try {
    const raw = JSON.parse(sessionStorage.getItem(draftKey(listingId)) ?? '{}') as Partial<Draft>;
    return { ...empty, ...raw };
  } catch {
    return empty;
  }
}

export function OrderDialog({
  listing,
  productName,
  onClose,
}: {
  listing: MpListing;
  productName: string;
  onClose: () => void;
}) {
  const [draft] = useState(() => readDraft(listing.id));
  const [name, setName] = useState(draft.name);
  const [whatsapp, setWhatsapp] = useState(draft.whatsapp);
  const [email, setEmail] = useState(draft.email);
  const [notes, setNotes] = useState(draft.notes);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false); // blocks a second click before the screen updates
  const [formError, setFormError] = useState<string | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [placed, setPlaced] = useState<{ orderNo: string; message: string } | null>(null);

  useEffect(() => {
    if (placed) return;
    try {
      if (name || whatsapp || email || notes) sessionStorage.setItem(draftKey(listing.id), JSON.stringify({ name, whatsapp, email, notes }));
      else sessionStorage.removeItem(draftKey(listing.id));
    } catch {
      // storage is blocked: the form still works
    }
  }, [name, whatsapp, email, notes, placed, listing.id]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending.current) return;
    setFormError(null);
    setNeedLogin(false);
    if (name.trim().length < 2) {
      setFormError('Please enter your name.');
      return;
    }
    if (!/^\+?[0-9 -]{7,20}$/.test(whatsapp.trim())) {
      setFormError('Please enter a valid WhatsApp number, for example +923001234567.');
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      const supabase = createClient();
      const { data, error } = await supabase.rpc('mp_create_order', {
        p_listing: listing.id,
        p_name: name.trim(),
        p_whatsapp: whatsapp.trim(),
        p_email: email.trim() || null,
        p_notes: notes.trim() || null,
      });
      if (error) {
        if (/log in|permission denied|jwt/i.test(error.message)) {
          setNeedLogin(true);
          throw new Error('Please log in to place your order.');
        }
        throw new Error(error.message);
      }
      const row = Array.isArray(data) ? data[0] : data;
      const orderNo: string | undefined = row?.out_order_no;
      if (!orderNo) throw new Error('The order was not created. Please try again.');

      // The inquiry is saved now. Build the message from the saved record; if it cannot be read, from the form.
      let record: InquiryRecord = {
        order_no: orderNo,
        created_at: new Date().toISOString(),
        customer_name: name.trim(),
        customer_whatsapp: whatsapp.trim(),
        customer_email: email.trim() || null,
        product_name: productName,
        package_title: listing.title,
        vendor_name: listing.vendor?.name ?? 'Vendor',
        price: listing.price,
        notes: notes.trim() || null,
        delivery_hours: listing.delivery_hours,
        package_warranty: listing.has_warranty ? listing.warranty_text ?? 'Warranty included' : null,
        package_duration_months: listing.duration_months,
      };
      try {
        const saved = await supabase.from('mp_orders').select(INQUIRY_COLUMNS).eq('id', row.out_order_id).maybeSingle();
        if (saved.data) record = saved.data as unknown as InquiryRecord;
      } catch {
        // keep the form values
      }
      try {
        sessionStorage.removeItem(draftKey(listing.id));
      } catch {
        // nothing to clear
      }
      setPlaced({ orderNo, message: buildInquiryMessage(record) });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  if (placed) return <OrderInquiryPopup orderNo={placed.orderNo} message={placed.message} onClose={onClose} />;

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 p-4"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Place your order"
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-2xl border border-border/60 bg-card p-5 sm:p-6 shadow-xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1">
            <h2 className="text-xl font-extrabold text-foreground">Place your order</h2>
            <p className="text-sm text-muted-foreground">
              {productName} ({listing.title}) from {listing.vendor?.name ?? 'Vendor'}
            </p>
            <p className="text-lg font-extrabold text-foreground">
              {formatPkr(listing.price)}
              {listing.original_price !== null && (
                <span className="ml-2 text-sm font-medium text-muted-foreground line-through">{formatPkr(listing.original_price)}</span>
              )}
            </p>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-foreground">Your name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold text-foreground">Your WhatsApp number</label>
            <Input
              value={whatsapp}
              onChange={(e) => setWhatsapp(e.target.value)}
              placeholder="+923001234567"
              maxLength={20}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold text-foreground">Email (optional)</label>
            <Input value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold text-foreground">Notes (optional)</label>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
          </div>

          {formError && (
            <p role="alert" className="text-xs font-semibold text-red-600 break-words">
              {formError}
              {needLogin && (
                <a href="/login?next=/marketplace" className="ml-1 underline">
                  Log in (your details are kept)
                </a>
              )}
            </p>
          )}

          <div className="flex gap-2">
            <Button type="submit" disabled={busy} className="flex-1">
              {busy ? 'Saving...' : 'Place order'}
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            You do not pay now. We contact you on WhatsApp with the payment details.
          </p>
        </form>
      </div>
    </div>,
    document.body
  );
}

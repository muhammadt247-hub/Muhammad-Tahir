'use client';

// The popup a buyer sees after pressing the purchase button (and later from "My orders").
// A WhatsApp group link can only open the group, so the buyer copies the prepared message and pastes it there.

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { CheckCircle2, Copy, Users } from 'lucide-react';
import { MARKETPLACE_NAME, ORDERS_GROUP_LINK, copyText } from '@/lib/marketplace/shared';

export function OrderInquiryPopup({
  orderNo,
  message,
  kind = 'order',
  onClose,
}: {
  orderNo: string;
  message: string;
  kind?: 'order' | 'question';
  onClose: () => void;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const isOrder = kind === 'order';

  // Escape closes the popup. A click outside does not, so the message is never lost by accident.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-3 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="inquiry-title"
        className="max-h-[92dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl border border-border/60 bg-card p-5 text-center shadow-xl sm:p-6"
      >
        <div className="space-y-1.5">
          <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" />
          <h2 id="inquiry-title" className="text-xl font-extrabold text-foreground">
            {isOrder ? 'Your Order Inquiry Is Ready!' : 'Your Message Is Ready!'}
          </h2>
          <p className="text-sm text-muted-foreground">Thank you for choosing {MARKETPLACE_NAME}.</p>
          <p className="text-xs text-muted-foreground">
            {isOrder ? 'Inquiry ID' : 'Order ID'}: <span className="font-bold text-foreground">{orderNo}</span>
          </p>
        </div>

        <div className="space-y-1 rounded-xl bg-muted/50 p-3 text-left text-xs text-muted-foreground">
          <p className="font-semibold text-foreground">
            {isOrder
              ? 'To contact our Marketplace Team and proceed with your order:'
              : 'To contact our Marketplace Team about your order:'}
          </p>
          <p>1. Join our official WhatsApp group.</p>
          <p>2. Copy your prepared {isOrder ? 'order inquiry' : 'message'}.</p>
          <p>3. Paste the message in the group and send it.</p>
          <p>4. Our Marketplace Team will assist you with your order.</p>
          <p dir="rtl" className="pt-1 text-right">
            واٹس ایپ گروپ جوائن کریں، اپنا پیغام کاپی کریں، اور گروپ میں پیسٹ کر کے بھیج دیں۔
          </p>
        </div>

        <div className="grid gap-2">
          <a
            href={ORDERS_GROUP_LINK}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-[#128C4B] px-4 py-3 text-sm font-bold text-white hover:opacity-90"
          >
            <Users className="h-4 w-4" /> JOIN WHATSAPP GROUP
          </a>
          <button
            type="button"
            onClick={async () => setCopied(await copyText(message))}
            className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground hover:bg-primary/90"
          >
            <Copy className="h-4 w-4" /> {isOrder ? 'COPY ORDER MESSAGE' : 'COPY MESSAGE'}
          </button>
        </div>

        <p aria-live="polite" className="text-xs font-semibold">
          {copied === true && <span className="text-emerald-700 dark:text-emerald-400">Copied. Now paste it in the group and press send.</span>}
          {copied === false && <span className="text-red-600">Could not copy. Press and hold the message below to copy it.</span>}
        </p>

        <pre className="max-h-44 select-all overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-border/60 bg-muted/40 p-3 text-left font-sans text-[11px] leading-relaxed text-foreground">
          {message}
        </pre>

        <p className="text-[11px] text-muted-foreground">
          {isOrder && 'Your inquiry is saved. It becomes an order after our team verifies it. You can open this message again in My orders. '}
          People in the WhatsApp group can see what you send there.
        </p>

        <div className="flex items-center justify-center gap-4 text-sm font-semibold">
          {isOrder && (
            <Link href="/marketplace/orders" onClick={onClose} className="text-primary hover:underline">
              View my orders
            </Link>
          )}
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground">
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

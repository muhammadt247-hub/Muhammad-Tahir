"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Clock, Globe2, Sparkles, TrendingDown, TrendingUp } from "lucide-react";
import {
  KIND_LABEL, demandFor, eventScore, formatDate, marketLabel, prepStatus, todayIso,
  type Demand, type PlannerData, type PlannerEvent,
} from "@/lib/opportunities/types";

// ---- data: loaded once and shared between the dashboard and the event pages ----
let cache: { at: number; data: PlannerData } | null = null;

export function usePlanner() {
  const [data, setData] = useState<PlannerData | null>(cache?.data ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const res = await fetch("/api/opportunities", { cache: "no-store" });
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error?.message || "Could not load the planner.");
        if (stop) return;
        cache = { at: Date.now(), data: json };
        setData(json);
        setError(null);
        // while the daily update runs, check again in a minute for the fresh analysis
        if (json.refreshing) timer = setTimeout(load, 60_000);
      } catch (e) {
        if (!stop) setError(e instanceof Error ? e.message : "Could not load the planner.");
      }
    };
    if (!cache || Date.now() - cache.at > 5 * 60_000 || cache.data.refreshing) load();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, []);
  return { data, error };
}

// ---- small pieces ----
export const DEMAND_STYLE: Record<Demand, { bar: string; chip: string }> = {
  "Very High": { bar: "bg-emerald-500", chip: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  High: { bar: "bg-lime-500", chip: "bg-lime-500/15 text-lime-700 dark:text-lime-300" },
  Medium: { bar: "bg-amber-500", chip: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  Low: { bar: "bg-slate-400", chip: "bg-slate-500/15 text-slate-600 dark:text-slate-300" },
};

export const STAGE_STYLE: Record<string, string> = {
  early: "text-sky-700 dark:text-sky-300",
  "upload-now": "text-emerald-700 dark:text-emerald-300",
  "last-call": "text-orange-600 dark:text-orange-300",
  "too-late": "text-muted-foreground",
  live: "text-primary",
  past: "text-muted-foreground",
};

export function countdown(days: number): string {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days < 0) return "On now";
  if (days < 60) return `In ${days} days`;
  const months = Math.round(days / 30.4);
  return `In ${months} months`;
}

export function dateRange(e: Pick<PlannerEvent, "startsOn" | "endsOn">): string {
  if (!e.endsOn || e.endsOn === e.startsOn) return formatDate(e.startsOn, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const sameYear = e.startsOn.slice(0, 4) === e.endsOn.slice(0, 4);
  return `${formatDate(e.startsOn, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) })} – ${formatDate(e.endsOn)}`;
}

export function CountryChips({ codes, max = 5 }: { codes: string[]; max?: number }) {
  const shown = codes.slice(0, max);
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {shown.map((c) => (
        <span key={c} className="inline-flex items-center gap-0.5 rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-semibold text-foreground/80">
          {c === "GLOBAL" && <Globe2 className="h-3 w-3" />}
          {marketLabel(c)}
        </span>
      ))}
      {codes.length > max && <span className="text-[11px] text-muted-foreground">+{codes.length - max}</span>}
    </span>
  );
}

export function ScoreMeter({ score, compact }: { score: number; compact?: boolean }) {
  const demand = demandFor(score);
  return (
    <div className={compact ? "w-full" : "w-full max-w-xs"}>
      <div className="flex items-baseline justify-between gap-2">
        <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-bold ${DEMAND_STYLE[demand].chip}`}>{demand}</span>
        <span className="text-sm font-bold tabular-nums text-foreground">
          {score}%<span className="ml-1 text-[10px] font-medium text-muted-foreground">AI estimate</span>
        </span>
      </div>
      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted" role="meter" aria-valuenow={score} aria-valuemin={0} aria-valuemax={100} aria-label="Estimated sales potential">
        <div className={`h-full rounded-full ${DEMAND_STYLE[demand].bar}`} style={{ width: `${score}%` }} />
      </div>
    </div>
  );
}

export function TrendIcon({ trend }: { trend?: "rising" | "steady" | "falling" }) {
  if (trend === "rising") return <TrendingUp className="h-3.5 w-3.5 text-emerald-600" aria-label="Rising" />;
  if (trend === "falling") return <TrendingDown className="h-3.5 w-3.5 text-rose-500" aria-label="Falling" />;
  return null;
}

export function EventCard({ e, today = todayIso() }: { e: PlannerEvent; today?: string }) {
  const prep = prepStatus(e, today);
  const score = eventScore(e);
  return (
    <Link
      href={`/tools/seasonal-calendar/${e.slug}`}
      className="group flex flex-col gap-2.5 rounded-2xl border border-border bg-card p-4 transition-colors hover:border-primary/60 hover:shadow-md"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 font-semibold leading-snug text-foreground group-hover:text-primary">
            <span className="truncate">{e.name}</span>
            <TrendIcon trend={e.insight?.trend} />
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {dateRange(e)} · {KIND_LABEL[e.kind]}
          </p>
        </div>
        <span className="shrink-0 rounded-lg bg-primary/10 px-2 py-1 text-xs font-bold text-primary">{countdown(prep.daysToEvent)}</span>
      </div>
      <CountryChips codes={e.countries} />
      <ScoreMeter score={score} compact />
      <p className={`flex items-start gap-1.5 text-xs font-medium ${STAGE_STYLE[prep.stage]}`}>
        <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        {prep.label}
      </p>
      {!e.insight && (
        <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
          <Sparkles className="h-3 w-3" /> AI ideas come with the next daily update
        </p>
      )}
      {e.source === "ai" && !e.verified && (
        <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">Found by AI web research: check the date</p>
      )}
    </Link>
  );
}

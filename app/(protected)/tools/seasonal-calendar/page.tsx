"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { AlertCircle, CalendarDays, Flame, Info, Loader2, Rocket, Search, Sparkles, TrendingUp, X } from "lucide-react";
import {
  KIND_LABEL, MARKETS, addDays, daysBetween, demandFor, eventScore, formatDate, prepStatus, todayIso,
  type Demand, type EventKind, type PlannerEvent,
} from "@/lib/opportunities/types";
import { CATEGORY_NAMES } from "@/lib/opportunities/insight";
import { EventCard, countdown, usePlanner } from "./planner-ui";

type When = "upcoming" | "week" | "month" | "next-month" | "pick" | "year";
type Sort = "soon" | "score";

const pill = (on: boolean) =>
  `rounded-xl px-3 py-1.5 text-sm font-semibold transition-colors ${
    on ? "bg-primary text-primary-foreground shadow-md shadow-primary/25" : "bg-muted text-foreground hover:bg-muted/70"
  }`;
const select = "rounded-xl border border-border bg-card px-3 py-2 text-sm font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40";

function monthKey(iso: string) {
  return iso.slice(0, 7);
}
function monthName(key: string) {
  return formatDate(key + "-01", { month: "long", year: "numeric" });
}

export default function SeasonalPlannerPage() {
  const { data, error } = usePlanner();
  const today = todayIso();
  const [q, setQ] = useState("");
  const [country, setCountry] = useState("ALL");
  const [when, setWhen] = useState<When>("upcoming");
  const [pickMonth, setPickMonth] = useState(monthKey(today));
  const [kind, setKind] = useState<EventKind | "all">("all");
  const [demand, setDemand] = useState<Demand | "all">("all");
  const [category, setCategory] = useState("all");
  const [sort, setSort] = useState<Sort>("soon");

  const events = useMemo(() => data?.events ?? [], [data]);
  const months = useMemo(() => {
    const out: string[] = [];
    for (let i = 0; i < 13; i++) {
      const d = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + i, 1));
      out.push(d.toISOString().slice(0, 7));
    }
    return out;
  }, [today]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const end = (e: PlannerEvent) => e.endsOn ?? e.startsOn;
    const thisMonth = monthKey(today);
    const nextMonth = months[1];
    return events
      .filter((e) => end(e) >= today) // finished events are not shown
      .filter((e) => country === "ALL" || e.countries.includes(country) || e.countries.includes("GLOBAL"))
      .filter((e) => kind === "all" || e.kind === kind)
      .filter((e) => demand === "all" || demandFor(eventScore(e)) === demand)
      .filter((e) => category === "all" || e.insight?.categories.some((c) => c.name === category))
      .filter((e) => {
        switch (when) {
          case "week":
            return e.startsOn <= addDays(today, 7);
          case "month":
            return monthKey(e.startsOn) <= thisMonth;
          case "next-month":
            return monthKey(e.startsOn) === nextMonth || (e.startsOn < nextMonth && monthKey(end(e)) >= nextMonth);
          case "pick":
            return monthKey(e.startsOn) === pickMonth || (monthKey(e.startsOn) < pickMonth && monthKey(end(e)) >= pickMonth);
          case "year":
            return true;
          default:
            return e.startsOn <= addDays(today, 120);
        }
      })
      .filter((e) => {
        if (!needle) return true;
        const hay = [e.name, KIND_LABEL[e.kind], ...(e.insight?.keywords ?? []), ...(e.insight?.concepts ?? []), ...(e.insight?.categories.map((c) => c.name) ?? [])]
          .join(" ")
          .toLowerCase();
        return hay.includes(needle);
      })
      .sort((a, b) => (sort === "score" ? eventScore(b) - eventScore(a) : a.startsOn.localeCompare(b.startsOn) || eventScore(b) - eventScore(a)));
  }, [events, q, country, kind, demand, category, when, pickMonth, sort, today, months]);

  const filtersOn = q || country !== "ALL" || kind !== "all" || demand !== "all" || category !== "all" || when !== "upcoming";
  const clear = () => {
    setQ("");
    setCountry("ALL");
    setKind("all");
    setDemand("all");
    setCategory("all");
    setWhen("upcoming");
    setSort("soon");
  };

  // dashboard sections (country filter applies to them too)
  const inMarket = useMemo(
    () => events.filter((e) => (e.endsOn ?? e.startsOn) >= today && (country === "ALL" || e.countries.includes(country) || e.countries.includes("GLOBAL"))),
    [events, country, today],
  );
  const worthNow = useMemo(
    () =>
      inMarket
        .filter((e) => ["upload-now", "last-call"].includes(prepStatus(e, today).stage) && eventScore(e) >= 45)
        .sort((a, b) => eventScore(b) - eventScore(a))
        .slice(0, 6),
    [inMarket, today],
  );
  const high = useMemo(
    () =>
      inMarket
        .filter((e) => e.startsOn > today && e.startsOn <= addDays(today, 180) && eventScore(e) >= 70 && !worthNow.includes(e))
        .sort((a, b) => eventScore(b) - eventScore(a))
        .slice(0, 6),
    [inMarket, today, worthNow],
  );
  const trending = useMemo(
    () => inMarket.filter((e) => e.insight?.trend === "rising" && e.startsOn <= addDays(today, 200)).sort((a, b) => eventScore(b) - eventScore(a)).slice(0, 6),
    [inMarket, today],
  );
  const nextBig = useMemo(() => inMarket.filter((e) => e.startsOn >= today && eventScore(e) >= 75).sort((a, b) => a.startsOn.localeCompare(b.startsOn))[0], [inMarket, today]);
  const uploadNowCount = useMemo(() => inMarket.filter((e) => ["upload-now", "last-call"].includes(prepStatus(e, today).stage)).length, [inMarket, today]);
  const thisMonthCount = useMemo(() => inMarket.filter((e) => monthKey(e.startsOn) === monthKey(today)).length, [inMarket, today]);

  const grouped = useMemo(() => {
    if (sort === "score") return [["", filtered] as const];
    const map = new Map<string, PlannerEvent[]>();
    for (const e of filtered) {
      const k = monthKey(e.startsOn < today ? today : e.startsOn);
      map.set(k, [...(map.get(k) ?? []), e]);
    }
    return [...map.entries()];
  }, [filtered, sort, today]);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">Seasonal Opportunity Planner</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Know what to create for Adobe Stock, and when to upload it. Events for the USA, UK, Canada, Australia, Europe, Saudi Arabia and the
            UAE, with AI ideas for every asset type.
          </p>
        </div>
        <UpdateBadge lastRun={data?.lastRun ?? null} refreshing={!!data?.refreshing} />
      </div>

      <p className="flex items-start gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        Sales potential % and demand levels are AI estimates to help you plan, not real Adobe Stock sales data. Holiday dates come from official
        public holiday lists and calendar rules; events found by AI web research are marked so you can check them.
      </p>

      {error && !data && (
        <div className="flex items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertCircle className="h-4 w-4" /> {error}
        </div>
      )}

      {!data && !error && (
        <div className="grid h-60 place-items-center rounded-2xl border border-border bg-card text-sm text-muted-foreground">
          <span className="inline-flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading events…
          </span>
        </div>
      )}

      {data && data.events.length === 0 && (
        <div className="rounded-2xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
          The planner is collecting this year&apos;s events for the first time. This takes a minute or two; the page updates by itself.
        </div>
      )}

      {data && data.events.length > 0 && (
        <>
          {/* summary */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat icon={<Rocket className="h-4 w-4" />} label="Next big event">
              {nextBig ? (
                <Link href={`/tools/seasonal-calendar/${nextBig.slug}`} className="hover:text-primary">
                  {nextBig.name}
                  <span className="block text-xs font-medium text-muted-foreground">{countdown(daysBetween(today, nextBig.startsOn))}</span>
                </Link>
              ) : (
                "—"
              )}
            </Stat>
            <Stat icon={<Flame className="h-4 w-4" />} label="In the upload window now">
              {uploadNowCount} events
            </Stat>
            <Stat icon={<CalendarDays className="h-4 w-4" />} label={`Starting in ${formatDate(today, { month: "long" })}`}>
              {thisMonthCount} events
            </Stat>
            <Stat icon={<Sparkles className="h-4 w-4" />} label="With AI analysis">
              {events.filter((e) => e.insight).length} of {events.length}
            </Stat>
          </div>

          {/* filters */}
          <div className="space-y-3 rounded-2xl border border-border bg-card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search events, ideas or keywords (e.g. Ramadan, gift, beach)"
                  aria-label="Search events"
                  className="w-full rounded-xl border border-border bg-background py-2 pl-9 pr-8 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
                {q && (
                  <button type="button" aria-label="Clear search" onClick={() => setQ("")} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 hover:bg-muted">
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <select aria-label="Country" className={select} value={country} onChange={(e) => setCountry(e.target.value)}>
                <option value="ALL">All countries</option>
                {MARKETS.filter((m) => m.code !== "GLOBAL").map((m) => (
                  <option key={m.code} value={m.code}>
                    {m.name}
                  </option>
                ))}
              </select>
              <select aria-label="Sort" className={select} value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                <option value="soon">Soonest first</option>
                <option value="score">Best opportunity first</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  ["upcoming", "Next 4 months"],
                  ["week", "This week"],
                  ["month", "This month"],
                  ["next-month", "Next month"],
                  ["year", "Whole year"],
                ] as [When, string][]
              ).map(([id, label]) => (
                <button key={id} type="button" className={pill(when === id)} onClick={() => setWhen(id)}>
                  {label}
                </button>
              ))}
              <select
                aria-label="Pick a month"
                className={`${select} ${when === "pick" ? "ring-2 ring-primary/50" : ""}`}
                value={when === "pick" ? pickMonth : ""}
                onChange={(e) => {
                  setPickMonth(e.target.value);
                  setWhen("pick");
                }}
              >
                <option value="" disabled>
                  Pick a month…
                </option>
                {months.map((m) => (
                  <option key={m} value={m}>
                    {monthName(m)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="Event type" className={select} value={kind} onChange={(e) => setKind(e.target.value as EventKind | "all")}>
                <option value="all">All event types</option>
                {(Object.keys(KIND_LABEL) as EventKind[]).map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABEL[k]}
                  </option>
                ))}
              </select>
              <select aria-label="Demand" className={select} value={demand} onChange={(e) => setDemand(e.target.value as Demand | "all")}>
                <option value="all">Any demand</option>
                {(["Very High", "High", "Medium", "Low"] as Demand[]).map((d) => (
                  <option key={d} value={d}>
                    {d} demand
                  </option>
                ))}
              </select>
              <select aria-label="Adobe Stock category" className={select} value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="all">All Adobe Stock categories</option>
                {CATEGORY_NAMES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              {filtersOn && (
                <button type="button" onClick={clear} className="rounded-xl px-3 py-1.5 text-sm font-semibold text-primary hover:bg-primary/10">
                  Clear filters
                </button>
              )}
            </div>
          </div>

          {/* highlights (hidden while searching or filtering) */}
          {!q && kind === "all" && demand === "all" && category === "all" && when === "upcoming" && (
            <>
              <Section
                icon={<Flame className="h-5 w-5 text-orange-500" />}
                title="Worth creating now"
                hint="In the best upload window right now, best opportunities first."
                events={worthNow}
                empty="Nothing is in its upload window for this market right now."
                today={today}
              />
              <Section
                icon={<Rocket className="h-5 w-5 text-emerald-600" />}
                title="High opportunity in the next 6 months"
                hint="Start planning these early: they sell the most."
                events={high}
                today={today}
              />
              {trending.length > 0 && (
                <Section icon={<TrendingUp className="h-5 w-5 text-sky-600" />} title="Trending up" hint="The AI expects more buyers than last year." events={trending} today={today} />
              )}
            </>
          )}

          <div className="space-y-5">
            <h2 className="text-lg font-semibold text-foreground">
              {filtersOn ? `${filtered.length} matching events` : "All upcoming events"}
            </h2>
            {filtered.length === 0 && (
              <p className="rounded-2xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">No events match. Try another month or clear the filters.</p>
            )}
            {grouped.map(([key, list]) => (
              <div key={key || "all"} className="space-y-3">
                {key && <h3 className="text-sm font-bold uppercase tracking-wide text-muted-foreground">{monthName(key)}</h3>}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {list.map((e) => (
                    <EventCard key={e.slug} e={e} today={today} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Stat({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        {icon}
        {label}
      </p>
      <div className="mt-1 text-base font-semibold leading-tight text-foreground">{children}</div>
    </div>
  );
}

function Section({
  icon, title, hint, events, empty, today,
}: { icon: React.ReactNode; title: string; hint: string; events: PlannerEvent[]; empty?: string; today: string }) {
  if (!events.length && !empty) return null;
  return (
    <section className="space-y-3">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground">
          {icon}
          {title}
        </h2>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      {events.length ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {events.map((e) => (
            <EventCard key={e.slug} e={e} today={today} />
          ))}
        </div>
      ) : (
        <p className="rounded-2xl border border-dashed border-border p-4 text-sm text-muted-foreground">{empty}</p>
      )}
    </section>
  );
}

function UpdateBadge({ lastRun, refreshing }: { lastRun: { finishedAt: string | null } | null; refreshing: boolean }) {
  if (refreshing)
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Updating today&apos;s events…
      </span>
    );
  if (!lastRun?.finishedAt) return null;
  const at = new Date(lastRun.finishedAt);
  return (
    <span className="rounded-full bg-muted px-3 py-1 text-xs font-medium text-muted-foreground" title={at.toLocaleString()}>
      Updated daily · last update {at.toLocaleDateString(undefined, { day: "numeric", month: "short" })}
    </span>
  );
}

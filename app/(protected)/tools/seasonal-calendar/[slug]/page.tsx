"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertTriangle, ArrowLeft, Box, Camera, Check, CheckCircle2, Copy, ExternalLink, Image as ImageIcon, Layers, Lightbulb,
  Loader2, PenTool, ShieldCheck, Sparkles, Target, Video, Wallpaper,
} from "lucide-react";
import {
  ASSET_TYPES, DEFAULT_UPLOAD, KIND_LABEL, MARKET_NAME, SOURCE_LABEL, addDays, eventScore, formatDate, prepStatus, todayIso,
  type AssetType, type PlannerEvent,
} from "@/lib/opportunities/types";
import { CountryChips, STAGE_STYLE, ScoreMeter, TrendIcon, countdown, dateRange, usePlanner } from "../planner-ui";

const ASSET_ICON: Record<AssetType, React.ComponentType<{ className?: string }>> = {
  ai_image: Sparkles,
  photo: Camera,
  video: Video,
  vector: PenTool,
  png: Layers,
  background: Wallpaper,
  "3d": Box,
};

export default function EventPage() {
  const { slug } = useParams<{ slug: string }>();
  const { data, error } = usePlanner();
  const ev = data?.events.find((e) => e.slug === slug);

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 space-y-6">
      <Link href="/tools/seasonal-calendar" className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-primary">
        <ArrowLeft className="h-4 w-4" /> All events
      </Link>
      {!data && !error && (
        <div className="grid h-60 place-items-center text-sm text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      )}
      {error && !data && <p className="text-sm text-destructive">{error}</p>}
      {data && !ev && (
        <div className="rounded-2xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          This event is not in the planner any more (it may have finished). <Link className="font-semibold text-primary" href="/tools/seasonal-calendar">See upcoming events</Link>
        </div>
      )}
      {ev && <EventDetail e={ev} />}
    </div>
  );
}

function EventDetail({ e }: { e: PlannerEvent }) {
  const today = todayIso();
  const prep = prepStatus(e, today);
  const ins = e.insight;
  const score = eventScore(e);
  return (
    <>
      {/* header */}
      <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-wide text-primary">{KIND_LABEL[e.kind]}</p>
            <h1 className="flex items-center gap-2 text-2xl font-semibold text-foreground">
              {e.name} <TrendIcon trend={ins?.trend} />
            </h1>
            <p className="text-sm text-muted-foreground">{dateRange(e)}</p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <CountryChips codes={e.countries} max={12} />
            </div>
            <p className="text-xs text-muted-foreground">
              Markets: {e.countries.map((c) => MARKET_NAME[c] ?? c).join(", ")}
            </p>
          </div>
          <div className="w-full max-w-[260px] space-y-3">
            <div className="rounded-xl bg-primary/10 px-3 py-2 text-center">
              <p className="text-2xl font-bold text-primary">{countdown(prep.daysToEvent)}</p>
              <p className="text-xs text-muted-foreground">{prep.daysToEvent > 0 ? `${prep.daysToEvent} days to go` : ""}</p>
            </div>
            <ScoreMeter score={score} />
          </div>
        </div>
        {ins?.why && <p className="text-sm leading-relaxed text-foreground/90">{ins.why}</p>}
        {e.note && <p className="text-xs text-muted-foreground">Note: {e.note}</p>}
        <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          {e.verified ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> : <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />}
          Date source: {SOURCE_LABEL[e.source]}
          {e.sourceUrl && (
            <a href={e.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-0.5 font-semibold text-primary hover:underline">
              source <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </p>
      </div>

      {/* timeline */}
      <Timeline e={e} />

      {!ins ? (
        <div className="rounded-2xl border border-dashed border-border bg-card p-6 text-sm text-muted-foreground space-y-2">
          <p className="flex items-center gap-2 font-semibold text-foreground">
            <Sparkles className="h-4 w-4 text-primary" /> AI analysis is coming
          </p>
          <p>
            The planner analyses the most important events first, every day. Until then: start creating about {DEFAULT_UPLOAD.startDaysBefore} days
            before the event and finish uploading {DEFAULT_UPLOAD.endDaysBefore} days before, so Adobe Stock has time to review your files.
          </p>
        </div>
      ) : (
        <>
          {/* content ideas */}
          <Card title="What to create" icon={<Lightbulb className="h-5 w-5 text-amber-500" />}>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {ASSET_TYPES.filter((a) => ins.content.some((c) => c.type === a.id)).map((a) => {
                const Icon = ASSET_ICON[a.id];
                const ideas = ins.content.find((c) => c.type === a.id)!.ideas;
                return (
                  <div key={a.id} className="rounded-xl border border-border p-3">
                    <p className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-foreground">
                      <Icon className="h-4 w-4 text-primary" /> {a.label}
                    </p>
                    <ul className="space-y-1 text-sm text-foreground/85">
                      {ideas.map((i) => (
                        <li key={i} className="flex gap-2">
                          <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-primary" />
                          {i}
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          </Card>

          {/* categories */}
          {ins.categories.length > 0 && (
            <Card title="Best Adobe Stock categories" icon={<Target className="h-5 w-5 text-primary" />}>
              <div className="space-y-3">
                {ins.categories.map((c) => (
                  <div key={c.name} className="grid grid-cols-1 gap-1 sm:grid-cols-[180px_1fr] sm:gap-4">
                    <div>
                      <div className="flex items-center justify-between text-sm font-semibold">
                        <span>{c.name}</span>
                        <span className="tabular-nums text-muted-foreground">{c.score}</span>
                      </div>
                      <div className="mt-1 h-1.5 rounded-full bg-muted">
                        <div className="h-full rounded-full bg-primary" style={{ width: `${c.score}%` }} />
                      </div>
                    </div>
                    <p className="text-sm text-muted-foreground">{c.ideas.join(" · ")}</p>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {/* market gaps */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Card title="Underserved: buyers want more" icon={<CheckCircle2 className="h-5 w-5 text-emerald-600" />}>
              <List items={ins.underserved} dot="bg-emerald-500" />
            </Card>
            <Card title="Oversaturated: avoid or do differently" icon={<AlertTriangle className="h-5 w-5 text-orange-500" />}>
              <List items={ins.saturated} dot="bg-orange-500" />
            </Card>
          </div>

          {ins.concepts.length > 0 && (
            <Card title="Trending concepts" icon={<Sparkles className="h-5 w-5 text-sky-500" />}>
              <div className="flex flex-wrap gap-2">
                {ins.concepts.map((c) => (
                  <span key={c} className="rounded-lg bg-muted px-2.5 py-1 text-sm text-foreground">
                    {c}
                  </span>
                ))}
              </div>
            </Card>
          )}

          {/* strategy */}
          <Card title="Upload strategy" icon={<ImageIcon className="h-5 w-5 text-primary" />}>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <Fact label="Aim for">{ins.quantity.total} files</Fact>
              <Fact label="Mix">{ins.quantity.mix || "—"}</Fact>
              <Fact label="When">{ins.upload.note || `${ins.upload.startDaysBefore} to ${ins.upload.endDaysBefore} days before`}</Fact>
            </div>
            {ins.variations.length > 0 && (
              <div className="mt-4">
                <p className="mb-1.5 text-sm font-semibold text-foreground">Make these variations</p>
                <List items={ins.variations} dot="bg-primary" />
              </div>
            )}
          </Card>

          {ins.compliance.length > 0 && (
            <Card title="Adobe Stock rules to watch" icon={<ShieldCheck className="h-5 w-5 text-rose-500" />}>
              <List items={ins.compliance} dot="bg-rose-500" />
            </Card>
          )}

          {ins.keywords.length > 0 && <Keywords words={ins.keywords} />}

          <p className="text-xs text-muted-foreground">
            AI analysis from {e.insightAt ? formatDate(e.insightAt.slice(0, 10)) : "today"}. Scores and ideas are estimates to guide your planning.
            When your files are ready, the{" "}
            <Link href="/generator" className="font-semibold text-primary hover:underline">
              Metadata Generator
            </Link>{" "}
            writes titles and keywords for them.
          </p>
        </>
      )}
    </>
  );
}

function Timeline({ e }: { e: PlannerEvent }) {
  const today = todayIso();
  const p = prepStatus(e, today);
  const steps = [
    { date: addDays(p.windowOpens, -21), label: "Start creating", hint: "Plan and produce your files" },
    { date: p.windowOpens, label: "Upload window opens", hint: "Buyers start searching" },
    { date: p.windowCloses, label: "Last upload", hint: "Leaves time for Adobe review" },
    { date: e.startsOn, label: "Event day", hint: e.endsOn && e.endsOn !== e.startsOn ? `Until ${formatDate(e.endsOn)}` : "" },
  ];
  const doneIndex = steps.filter((s) => s.date <= today).length - 1;
  return (
    <Card title="Preparation timeline" icon={<Layers className="h-5 w-5 text-primary" />}>
      <p className={`mb-4 text-sm font-semibold ${STAGE_STYLE[p.stage]}`}>{p.label}</p>
      <ol className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        {steps.map((s, i) => (
          <li key={s.label} className={`relative rounded-xl border p-3 ${i === doneIndex ? "border-primary bg-primary/5" : "border-border"}`}>
            <span className={`mb-1 inline-grid h-6 w-6 place-items-center rounded-full text-xs font-bold ${i <= doneIndex ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
              {i < doneIndex ? <Check className="h-3.5 w-3.5" /> : i + 1}
            </span>
            <p className="text-sm font-semibold text-foreground">{s.label}</p>
            <p className="text-xs text-muted-foreground">{formatDate(s.date)}</p>
            {s.hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{s.hint}</p>}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Card({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-border bg-card p-5">
      <h2 className="mb-3 flex items-center gap-2 text-base font-semibold text-foreground">
        {icon}
        {title}
      </h2>
      {children}
    </section>
  );
}

function List({ items, dot }: { items: string[]; dot: string }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">—</p>;
  return (
    <ul className="space-y-1.5 text-sm text-foreground/85">
      {items.map((i) => (
        <li key={i} className="flex gap-2">
          <span className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
          {i}
        </li>
      ))}
    </ul>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-muted/50 p-3">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-sm font-semibold text-foreground">{children}</p>
    </div>
  );
}

function Keywords({ words }: { words: string[] }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(words.join(", "));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked */
    }
  };
  return (
    <Card title="Keyword ideas" icon={<PenTool className="h-5 w-5 text-primary" />}>
      <div className="flex flex-wrap gap-1.5">
        {words.map((w) => (
          <span key={w} className="rounded-md border border-border px-2 py-0.5 text-xs text-foreground">
            {w}
          </span>
        ))}
      </div>
      <button type="button" onClick={copy} className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted">
        {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
        {copied ? "Copied" : "Copy all keywords"}
      </button>
    </Card>
  );
}

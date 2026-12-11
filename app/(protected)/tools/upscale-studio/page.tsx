"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AlertCircle, ArrowRight, CheckCircle2, Download, ImagePlus, Loader2, Maximize2, Minus, Plus,
  RotateCcw, Square, Trash2, Upload, X,
} from "lucide-react";
import {
  MAX_OUTPUT_MP, SCALES, Scale, formatMp, outputSize, scaleAllowed, stockNote, suggestedScale, upscaledName,
} from "@/lib/upscale/sizes";
import { ENGINE_LABEL, hasTransparency, loadImage, toJpg, upscaleImage, type Engine, type UpscaleResult } from "@/lib/upscale/engine";

// No limit on how many pictures. Big batches are saved as several ZIP files of about this size each,
// because one huge ZIP can be more than a browser can hold in memory.
const ZIP_PART_BYTES = 800 * 1024 * 1024;
const ALLOWED = ["image/jpeg", "image/png", "image/webp"];
const ZOOMS = [1, 2, 4];

type Status = "ready" | "working" | "done" | "failed";
type Stage = "model" | "working" | "finishing";
type Format = "auto" | "jpg" | "png";

type Item = {
  id: string;
  name: string;
  url: string;
  w: number;
  h: number;
  alpha: boolean;
  status: Status;
  stage?: Stage;
  progress: number;
  usedScale?: Scale;
  result?: UpscaleResult;
  error?: string;
};

// Biggest scale up to the chosen one that this picture allows
function scaleFor(it: Item, wanted: Scale): Scale | null {
  const ok = SCALES.filter((s) => s <= wanted && scaleAllowed(it.w, it.h, s));
  return ok.length ? ok[ok.length - 1] : null;
}

function extFor(it: Item, format: Format): "jpg" | "png" {
  if (format === "auto") return it.alpha ? "png" : "jpg";
  return format;
}

function saveBlob(url: string, name: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const pill = (on: boolean) =>
  `rounded-xl px-3 py-2 text-sm font-semibold transition-colors ${
    on ? "bg-primary text-primary-foreground shadow-md shadow-primary/25" : "bg-muted text-foreground hover:bg-muted/70"
  }`;

export default function UpscaleStudioPage() {
  const [items, setItems] = useState<Item[]>([]);
  const itemsRef = useRef<Item[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scale, setScale] = useState<Scale>(2);
  const [format, setFormat] = useState<Format>("auto");
  const [running, setRunning] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState("");
  const [zoom, setZoom] = useState(1);
  const [split, setSplit] = useState(50);
  const [zipping, setZipping] = useState(false);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [pro, setPro] = useState<boolean | null>(null);
  const [modelShare, setModelShare] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  function update(id: string, patch: Partial<Item>) {
    itemsRef.current = itemsRef.current.map((i) => (i.id === id ? { ...i, ...patch } : i));
    setItems(itemsRef.current);
  }

  // free picture memory when leaving the page
  useEffect(
    () => () => {
      abortRef.current?.abort();
      itemsRef.current.forEach((i) => {
        URL.revokeObjectURL(i.url);
        if (i.result) URL.revokeObjectURL(i.result.url);
      });
    },
    [],
  );

  async function addFiles(list: FileList | null) {
    if (!list) return;
    const files = Array.from(list).filter((f) => ALLOWED.includes(f.type));
    const skipped = list.length - files.length;
    const take = files;
    const notes: string[] = [];
    if (skipped) notes.push(`${skipped} file(s) skipped: only JPG, PNG and WebP pictures work here.`);
    setNotice(notes.join(" "));

    const added: Item[] = [];
    for (const file of take) {
      const url = URL.createObjectURL(file);
      try {
        const img = await loadImage(url);
        added.push({
          id: crypto.randomUUID(),
          name: file.name,
          url,
          w: img.naturalWidth,
          h: img.naturalHeight,
          alpha: file.type !== "image/jpeg" && hasTransparency(img),
          status: "ready",
          progress: 0,
        });
      } catch {
        URL.revokeObjectURL(url);
        notes.push(`${file.name} could not be opened.`);
        setNotice(notes.join(" "));
      }
    }
    if (!added.length) return;
    const first = itemsRef.current.length === 0;
    itemsRef.current = [...itemsRef.current, ...added];
    setItems(itemsRef.current);
    if (first) {
      setSelectedId(added[0].id);
      setScale(suggestedScale(added[0].w, added[0].h)); // start with a size that is big enough for stock
      setZoom(1);
    }
  }

  async function run(onlyId?: string) {
    if (running) return;
    const todo = itemsRef.current.filter((i) => (onlyId ? i.id === onlyId : i.status === "ready" || i.status === "failed"));
    if (!todo.length) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    try {
      for (const it of todo) {
        if (ctrl.signal.aborted) break;
        const use = scaleFor(it, scale);
        if (!use) {
          update(it.id, {
            status: "failed",
            error: `Already ${formatMp(it.w * it.h / 1e6)} MP: even 2x would pass ${MAX_OUTPUT_MP} MP, more than a browser can handle.`,
          });
          continue;
        }
        // an earlier result stays until the new one is ready (so Stop does not lose it)
        const prev = itemsRef.current.find((i) => i.id === it.id);
        update(it.id, { status: "working", progress: 0, stage: "model", error: undefined });
        setSelectedId((cur) => cur ?? it.id);
        try {
          const img = await loadImage(it.url);
          const result = await upscaleImage(img, use, {
            keepAlpha: it.alpha,
            signal: ctrl.signal,
            onStage: (s) => update(it.id, { stage: s }),
            onProgress: (p) => update(it.id, { progress: p }),
            onEngine: setEngine,
            onModel: (share) => setModelShare(share < 1 ? share : null),
            onPro: setPro,
          });
          if (prev?.result) URL.revokeObjectURL(prev.result.url);
          update(it.id, { status: "done", progress: 1, result, usedScale: use, stage: undefined });
        } catch (e) {
          const stopped = ctrl.signal.aborted || (e instanceof Error && e.name === "AbortError");
          update(it.id, {
            // stopped while redoing: go back to the finished result
            status: stopped ? (prev?.result ? "done" : "ready") : "failed",
            progress: 0,
            stage: undefined,
            error: stopped ? undefined : e instanceof Error ? e.message : "Upscaling failed. Please try again.",
          });
          if (stopped) break;
        }
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  }

  function stop() {
    abortRef.current?.abort();
  }

  async function downloadOne(it: Item) {
    if (!it.result || !it.usedScale) return;
    const ext = extFor(it, format);
    const blob = ext === "jpg" ? await toJpg(it.result.blob) : it.result.blob;
    const url = URL.createObjectURL(blob);
    saveBlob(url, upscaledName(it.name, it.usedScale, ext));
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  async function downloadAll() {
    const done = itemsRef.current.filter((i) => i.status === "done" && i.result && i.usedScale);
    if (!done.length || zipping) return;
    setZipping(true);
    try {
      const JSZip = (await import("jszip")).default;
      const used = new Set<string>();
      // split into parts so a big batch never runs the browser out of memory
      const parts: { name: string; blob: Blob }[][] = [[]];
      let size = 0;
      for (const it of done) {
        const ext = extFor(it, format);
        const first = upscaledName(it.name, it.usedScale as Scale, ext);
        let name = first;
        let k = 2;
        while (used.has(name.toLowerCase())) name = first.replace(/\.(png|jpg)$/, `-${k++}.$1`);
        used.add(name.toLowerCase());
        const blob = (it.result as UpscaleResult).blob;
        if (size > 0 && size + blob.size > ZIP_PART_BYTES) {
          parts.push([]);
          size = 0;
        }
        parts[parts.length - 1].push({ name, blob });
        size += blob.size;
      }
      for (let p = 0; p < parts.length; p++) {
        const zip = new JSZip();
        for (const f of parts[p]) zip.file(f.name, f.name.endsWith(".jpg") ? await toJpg(f.blob) : f.blob);
        const blob = await zip.generateAsync({ type: "blob", compression: "STORE" });
        const url = URL.createObjectURL(blob);
        saveBlob(url, parts.length > 1 ? `orbinexa-upscaled-part${p + 1}-of-${parts.length}.zip` : "orbinexa-upscaled.zip");
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        if (parts.length > 1) setNotice(`Saved ZIP part ${p + 1} of ${parts.length}.`);
      }
    } catch {
      setNotice("Could not make the ZIP file. Please try again.");
    } finally {
      setZipping(false);
    }
  }

  function remove(id: string) {
    const it = itemsRef.current.find((i) => i.id === id);
    if (!it || it.status === "working") return;
    URL.revokeObjectURL(it.url);
    if (it.result) URL.revokeObjectURL(it.result.url);
    itemsRef.current = itemsRef.current.filter((i) => i.id !== id);
    setItems(itemsRef.current);
    if (selectedId === id) setSelectedId(itemsRef.current[0]?.id ?? null);
  }

  function clearAll() {
    if (running) return;
    itemsRef.current.forEach((i) => {
      URL.revokeObjectURL(i.url);
      if (i.result) URL.revokeObjectURL(i.result.url);
    });
    itemsRef.current = [];
    setItems([]);
    setSelectedId(null);
    setNotice("");
  }

  const sel = items.find((i) => i.id === selectedId) ?? null;
  const selScale = sel ? scaleFor(sel, scale) : null;
  const target = sel && selScale ? outputSize(sel.w, sel.h, selScale) : null;
  const note = target ? stockNote(target.mp) : null;
  const waiting = items.filter((i) => i.status === "ready" || i.status === "failed").length;
  const doneCount = items.filter((i) => i.status === "done").length;
  const working = items.find((i) => i.status === "working");

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">Upscale Studio</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Make small images 2x, 4x or 8x bigger and sharper with Pro AI that rebuilds real photo detail and keeps the original light and colours. Free, and your pictures never leave your computer.
        </p>
      </div>

      {items.length === 0 ? (
        <DropZone dragging={dragging} setDragging={setDragging} onFiles={addFiles} big />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-5">
          {/* viewer */}
          <div className="rounded-2xl border border-border bg-card overflow-hidden">
            {sel ? (
              <Viewer item={sel} zoom={zoom} split={split} setSplit={setSplit} />
            ) : (
              <div className="grid h-80 place-items-center text-sm text-muted-foreground">Choose a picture below.</div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2">
              <span className="truncate text-xs text-muted-foreground max-w-[55%]">
                {sel ? `${sel.name} · ${sel.w}×${sel.h}` : ""}
              </span>
              <div className="flex items-center gap-1">
                <button type="button" aria-label="Zoom out" className="rounded-lg p-1.5 hover:bg-muted disabled:opacity-40" disabled={zoom === ZOOMS[0]} onClick={() => setZoom(ZOOMS[Math.max(0, ZOOMS.indexOf(zoom) - 1)])}>
                  <Minus className="h-4 w-4" />
                </button>
                <button type="button" aria-label="Fit to screen" className="rounded-lg px-2 py-1 text-xs font-semibold hover:bg-muted" onClick={() => setZoom(1)}>
                  {zoom === 1 ? "Fit" : `${zoom}x zoom`}
                </button>
                <button type="button" aria-label="Zoom in" className="rounded-lg p-1.5 hover:bg-muted disabled:opacity-40" disabled={zoom === ZOOMS[ZOOMS.length - 1]} onClick={() => setZoom(ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(zoom) + 1)])}>
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>

          {/* settings panel */}
          <aside className="rounded-2xl border border-border bg-card p-4 space-y-4 self-start">
            <div className="flex items-center gap-2">
              <Maximize2 className="h-4 w-4 text-primary" />
              <h2 className="font-sans text-base font-semibold">Upscale</h2>
              <span className="ml-auto rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">FREE</span>
            </div>

            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">Scale</p>
              <div className="grid grid-cols-3 gap-1.5">
                {SCALES.map((s) => {
                  const ok = !sel || scaleAllowed(sel.w, sel.h, s);
                  return (
                    <button
                      key={s}
                      type="button"
                      className={`${pill(scale === s)} disabled:opacity-40 disabled:cursor-not-allowed`}
                      disabled={running || !ok}
                      title={ok ? undefined : `Too big: over ${MAX_OUTPUT_MP} MP`}
                      onClick={() => setScale(s)}
                    >
                      {s}x
                    </button>
                  );
                })}
              </div>
            </div>

            {sel && target && (
              <div className="rounded-xl bg-muted/60 p-3 space-y-1.5">
                <div className="flex items-center justify-center gap-2 text-sm">
                  <span className="text-muted-foreground">{sel.w}×{sel.h}</span>
                  <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="font-semibold">{target.w}×{target.h}</span>
                </div>
                <p className="text-center text-xs text-muted-foreground">
                  {formatMp((sel.w * sel.h) / 1e6)} MP → <b className="text-foreground">{formatMp(target.mp)} MP</b>
                  {selScale !== scale && ` (${selScale}x is the most for this picture)`}
                </p>
                {note && (
                  <p className={`flex items-start gap-1.5 text-xs ${note.ok ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`}>
                    {note.ok ? <CheckCircle2 className="h-3.5 w-3.5 mt-0.5 shrink-0" /> : <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" />}
                    {note.text}
                  </p>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">Download as</p>
              <div className="grid grid-cols-3 gap-1.5">
                {(["auto", "jpg", "png"] as Format[]).map((f) => (
                  <button key={f} type="button" className={pill(format === f)} onClick={() => setFormat(f)}>
                    {f === "auto" ? "Auto" : f.toUpperCase()}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {format === "auto" && "JPG for photos (what stock sites want); PNG when the picture has a see-through background."}
                {format === "jpg" && "Best quality JPG (95%). See-through parts become white."}
                {format === "png" && "No quality loss, keeps see-through backgrounds. Bigger files."}
              </p>
            </div>

            {running ? (
              <button type="button" onClick={stop} className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-border py-2.5 text-sm font-semibold hover:bg-muted">
                <Square className="h-4 w-4" /> Stop
              </button>
            ) : (
              <button
                type="button"
                disabled={!waiting}
                onClick={() => run()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-primary py-2.5 text-sm font-semibold text-primary-foreground shadow-md shadow-primary/25 hover:bg-primary/90 disabled:opacity-50"
              >
                <Maximize2 className="h-4 w-4" />
                {waiting > 1 ? `Upscale ${waiting} pictures` : "Upscale"}
              </button>
            )}

            {working && (
              <div className="space-y-1">
                <div className="h-2 rounded-full bg-muted overflow-hidden">
                  <div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${Math.round(working.progress * 100)}%` }} />
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {working.stage === "model" &&
                    (modelShare !== null
                      ? `Downloading the Pro AI model (about 34 MB, only the first time): ${Math.round(modelShare * 100)}%`
                      : "Loading the AI model…")}
                  {working.stage === "working" && `Upscaling ${working.name}: ${Math.round(working.progress * 100)}%`}
                  {working.stage === "finishing" && "Finishing…"}
                </p>
                {pro && (
                  <p className="text-[11px] text-muted-foreground">
                    Pro AI on your graphics card: real photo detail, original light and colours kept.
                  </p>
                )}
                {!pro && engine && (
                  <p className="text-[11px] text-muted-foreground">
                    Running on your {ENGINE_LABEL[engine]}.
                    {(engine === "wasm" || engine === "cpu") && " Your graphics card could not run the AI, so this takes longer; 2x is quickest."}
                  </p>
                )}
              </div>
            )}

            {sel?.status === "done" && (
              <button type="button" onClick={() => downloadOne(sel)} className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-foreground py-2.5 text-sm font-semibold text-background hover:opacity-90">
                <Download className="h-4 w-4" /> Download {extFor(sel, format).toUpperCase()}
              </button>
            )}
            {sel?.status === "done" && !running && (
              <button type="button" onClick={() => run(sel.id)} className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-border py-2 text-xs font-semibold hover:bg-muted">
                <RotateCcw className="h-3.5 w-3.5" /> Redo this picture at {scale}x
              </button>
            )}
            {doneCount > 1 && (
              <button type="button" disabled={zipping} onClick={downloadAll} className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-border py-2 text-xs font-semibold hover:bg-muted disabled:opacity-50">
                {zipping ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                Download all {doneCount} as ZIP
              </button>
            )}

            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Works best on photos and illustrations that are already sharp. AI makes edges and details cleaner but cannot invent detail that was never there.
              Bigger scales take longer: 8x can take a few minutes on slower computers.
            </p>
          </aside>
        </div>
      )}

      {notice && (
        <p className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          <AlertCircle className="h-4 w-4 shrink-0" /> {notice}
          <button type="button" aria-label="Close" className="ml-auto" onClick={() => setNotice("")}><X className="h-4 w-4" /></button>
        </p>
      )}

      {items.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium">{items.length} picture{items.length > 1 ? "s" : ""}{doneCount ? ` · ${doneCount} done` : ""}</p>
            <button type="button" disabled={running} onClick={clearAll} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-40">
              <Trash2 className="h-3.5 w-3.5" /> Clear all
            </button>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-2">
            {items.map((it) => (
              <div key={it.id} className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setSelectedId(it.id)}
                  className={`relative block h-20 w-20 overflow-hidden rounded-xl border-2 bg-muted ${it.id === selectedId ? "border-primary" : "border-transparent"}`}
                  title={it.name}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={it.result?.url ?? it.url} alt={it.name} className="h-full w-full object-cover" />
                  <span className="absolute inset-x-0 bottom-0 bg-black/55 py-0.5 text-center text-[10px] font-semibold text-white">
                    {it.status === "done" && `${it.usedScale}x ✓`}
                    {it.status === "working" && `${Math.round(it.progress * 100)}%`}
                    {it.status === "ready" && "Waiting"}
                    {it.status === "failed" && "Failed"}
                  </span>
                </button>
                {it.status !== "working" && (
                  <button type="button" aria-label={`Remove ${it.name}`} onClick={() => remove(it.id)} className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full bg-foreground text-background">
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
            <DropZone dragging={dragging} setDragging={setDragging} onFiles={addFiles} />
          </div>
          {sel?.status === "failed" && sel.error && (
            <p className="flex items-start gap-2 text-xs text-red-600"><AlertCircle className="h-4 w-4 shrink-0" /> {sel.error}</p>
          )}
        </div>
      )}
    </div>
  );
}

function DropZone({
  dragging, setDragging, onFiles, big,
}: { dragging: boolean; setDragging: (v: boolean) => void; onFiles: (f: FileList | null) => void; big?: boolean }) {
  return (
    <label
      className={
        big
          ? "dropzone-static flex flex-col items-center justify-center text-center rounded-2xl border-2 border-dashed border-border bg-card px-6 py-16 cursor-pointer"
          : "grid h-20 w-20 shrink-0 place-items-center rounded-xl border-2 border-dashed border-border bg-card cursor-pointer hover:border-primary"
      }
      style={dragging ? { borderColor: "hsl(21 90% 44%)" } : undefined}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        onFiles(e.dataTransfer.files);
      }}
      title="Add pictures"
    >
      <input
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          onFiles(e.target.files);
          e.target.value = "";
        }}
      />
      {big ? (
        <>
          <Upload className="h-8 w-8 text-primary mb-3" />
          <p className="text-sm font-medium text-foreground">
            Drag &amp; drop pictures, or <span className="underline underline-offset-4">browse</span>
          </p>
          <p className="text-xs text-muted-foreground mt-1">JPG, PNG or WebP · as many as you like · result up to {MAX_OUTPUT_MP} MP</p>
        </>
      ) : (
        <ImagePlus className="h-5 w-5 text-muted-foreground" />
      )}
    </label>
  );
}

// Before / after viewer with a slider and zoom
function Viewer({ item, zoom, split, setSplit }: { item: Item; zoom: number; split: number; setSplit: (n: number) => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const done = item.status === "done" && item.result;

  // zoom into the middle of the picture, not the top-left corner
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoom, item.id]);

  function moveTo(clientX: number) {
    const box = boxRef.current;
    if (!box) return;
    const r = box.getBoundingClientRect();
    setSplit(Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100)));
  }

  return (
    <div ref={scrollRef} className="relative max-h-[70vh] overflow-auto bg-[repeating-conic-gradient(hsl(var(--muted))_0%_25%,transparent_0%_50%)] [background-size:20px_20px]">
      <div
        ref={boxRef}
        className="relative mx-auto select-none"
        style={{
          width: zoom === 1 ? "100%" : `${zoom * 100}%`,
          maxWidth: zoom === 1 ? `min(100%, calc(70vh * ${item.w / item.h}))` : undefined,
          aspectRatio: `${item.w} / ${item.h}`,
          touchAction: done ? "none" : undefined,
        }}
        onPointerDown={(e) => {
          if (!done) return;
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          moveTo(e.clientX);
        }}
        onPointerMove={(e) => {
          if (done && e.buttons) moveTo(e.clientX);
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={done ? item.result!.url : item.url} alt="" className="absolute inset-0 h-full w-full" draggable={false} />
        {done && (
          <>
            {/* the original, enlarged the ordinary way, on the left of the line */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={item.url}
              alt=""
              draggable={false}
              className="absolute inset-0 h-full w-full"
              style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
            />
            <div className="absolute inset-y-0 w-0.5 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.25)]" style={{ left: `${split}%` }}>
              <span className="absolute top-1/2 left-1/2 grid h-8 w-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white text-xs font-bold text-neutral-700 shadow-md cursor-ew-resize">
                ⇆
              </span>
            </div>
            <span className="absolute left-2 top-2 rounded-md bg-black/60 px-2 py-0.5 text-[11px] font-semibold text-white">Before</span>
            <span className="absolute right-2 top-2 rounded-md bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground">
              After {item.usedScale}x
            </span>
          </>
        )}
        {item.status === "working" && (
          <div className="absolute inset-0 grid place-items-center bg-black/35">
            <div className="flex items-center gap-2 rounded-xl bg-black/70 px-4 py-2 text-sm font-semibold text-white">
              <Loader2 className="h-4 w-4 animate-spin" /> {Math.round(item.progress * 100)}%
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

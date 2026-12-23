import { useEffect, useRef, useState } from "react";
import type { HealthHours } from "../../../shared/types.ts";
import { fitRange, timeTicks } from "../timeAxis.ts";
import { cx, linkCls, muted, rule, strong } from "./ui.tsx";

export const HISTORY_RANGES: [HealthHours, string][] = [
  [24, "24 hours"],
  [168, "7 days"],
  [720, "30 days"],
];

export function Ranges<T extends number>({ ranges, value, onChange, label }: { ranges: [T, string][]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex gap-5">
      {ranges.map(([h, text]) => (
        <button
          key={h}
          type="button"
          aria-pressed={value === h}
          onClick={() => onChange(h)}
          className={cx(
            "border-b-2 py-1 font-medium",
            value === h
              ? "border-sky-500 text-sky-700 dark:text-sky-400"
              : "border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white",
          )}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

const HEIGHT = 200;
const HOUR = 3_600_000;

const COLORS = [
  { line: "stroke-sky-500", dot: "fill-sky-500", key: "bg-sky-500" },
  { line: "stroke-violet-500", dot: "fill-violet-500", key: "bg-violet-500" },
];

/** Round values from 0 to at least `max`, two to five steps apart */
export function roundLines(max: number): number[] {
  const unit = 10 ** Math.floor(Math.log10(max));
  const step = [0.2, 0.5, 1, 2].map((m) => m * unit).find((s) => max / s <= 5)!;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => Number((i * step).toPrecision(3)));
}

/** A bar from the bottom of `y` up, `h` tall, with its top corners rounded if it's the top one */
function barPath(x: number, y: number, w: number, h: number, rounded: boolean) {
  const r = rounded ? Math.min(4, w / 2, h) : 0;
  return `M${x},${y}v${r - h}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}v${h - r}z`;
}

/** One moment on the chart, with a value for each series */
export interface Mark {
  /** Milliseconds */
  at: number;
  values: number[];
}

export const moment = (t: number | string) =>
  new Date(t).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** The numbers behind something, folded away until asked for. The second column is the main one. */
export function TableView({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <details className="mt-3">
      <summary className={linkCls}>Show as a table</summary>
      <div className="mt-2 max-h-72 overflow-auto">
        <table className="w-full text-left whitespace-nowrap">
          <thead className={cx("border-b text-xs", rule, muted)}>
            <tr>
              {head.map((h) => (
                <th key={h} className="py-2 pr-4 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {rows.map((row, r) => (
              <tr key={r} className="tabular-nums">
                {row.map((cell, c) => (
                  <td key={c} className={cx("py-2 pr-4", c === 1 && strong)}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** Values over time, with a readout for each point and the same numbers as a table. Needs at least one mark, oldest first. */
export function TimeChart({
  marks,
  series,
  hours,
  top,
  bottom,
  lines,
  labels,
  minSpan,
  maxGap = Infinity,
  dots,
  bars,
  summary,
  readout,
  table,
}: {
  marks: Mark[];
  /** Up to two. They're named above the chart when there's more than one */
  series: string[];
  /** How far back it can go. It covers less until there's that much to show */
  hours: number;
  /** Values at the top and bottom edges. Anything beyond is drawn at the edge */
  top: number;
  bottom: number;
  /** Values to draw a line across at */
  lines: number[];
  labels: { value: number; text: string }[];
  /** The shortest time it covers, in milliseconds */
  minSpan: number;
  /** Points further apart than this, in milliseconds, aren't joined */
  maxGap?: number;
  /** Show every point, for measurements taken one at a time */
  dots?: boolean;
  /** Draw stacked bars instead of lines, each lasting this many milliseconds, with its mark in the middle */
  bars?: number;
  /** What a screen reader says about it */
  summary: string;
  readout: (index: number) => React.ReactNode;
  /** Rows latest first */
  table: { head: string[]; rows: string[][] };
}) {
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    observer.observe(plot.current!);
    return () => observer.disconnect();
  }, []);

  // Bars end when the last one does, which is a little after now
  const range = bars
    ? fitRange({ first: marks[0]!.at - bars / 2, last: 0, now: marks.at(-1)!.at + bars / 2, limit: Infinity, minSpan, toLast: false })
    : fitRange({ first: marks[0]!.at, last: marks.at(-1)!.at, now: Date.now(), limit: hours * HOUR, minSpan, toLast: !!dots });
  const { start, end } = range;
  const x = (t: number) => Math.min(1, Math.max(0, (t - start) / (end - start))) * width;
  const y = (v: number) => ((top - Math.min(top, Math.max(bottom, v))) / (top - bottom)) * HEIGHT;

  const slot = bars ? (bars / (end - start)) * width : 0;
  const barWidth = Math.max(1, Math.min(48, slot - 2));
  /** Each series sits on the one before, with a gap between so they don't run together */
  const stack = (m: Mark) => {
    let from = HEIGHT;
    const last = m.values.reduce((top, v, s) => (v > 0 ? s : top), -1);
    return m.values.map((v, s) => {
      const h = v > 0 ? Math.max(1, HEIGHT - y(v)) : 0;
      const d = h ? barPath(x(m.at) - barWidth / 2, from, barWidth, h, s === last) : null;
      if (h) from -= h + 1.5;
      return d;
    });
  };

  // Break the line where nothing was measured, rather than drawing something nobody saw
  const runs: Mark[][] = [];
  marks.forEach((m, i) => {
    if (i > 0 && m.at - marks[i - 1]!.at <= maxGap) runs.at(-1)!.push(m);
    else runs.push([m]);
  });

  const index = active === null ? null : Math.min(active, marks.length - 1);
  const shown = index === null ? undefined : marks[index];
  const nearest = (clientX: number) => {
    const at = clientX - plot.current!.getBoundingClientRect().left;
    setActive(marks.reduce((best, m, i) => (Math.abs(x(m.at) - at) < Math.abs(x(marks[best]!.at) - at) ? i : best), 0));
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!move) return;
    e.preventDefault();
    setActive(Math.min(marks.length - 1, Math.max(0, (index ?? marks.length - 1) + move)));
  };

  return (
    <figure>
      {series.length > 1 && (
        <figcaption className="mb-3 flex gap-5">
          {series.map((name, i) => (
            <span key={name} className="flex items-center gap-2">
              <span aria-hidden className={cx(bars ? "size-2.5 rounded-xs" : "h-0.5 w-4 rounded-full", COLORS[i]!.key)} />
              {name}
            </span>
          ))}
        </figcaption>
      )}
      <div className="flex">
        <div aria-hidden className={cx("relative w-18 shrink-0 text-xs tabular-nums", muted)} style={{ height: HEIGHT }}>
          {labels.map((l) => (
            <span key={l.text} className="absolute -translate-y-1/2" style={{ top: y(l.value) }}>
              {l.text}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div
            ref={plot}
            role="group"
            tabIndex={0}
            aria-label={`${summary} Use the arrow keys to read each point.`}
            className={cx("relative border-b", rule)}
            style={{ height: HEIGHT }}
            onPointerMove={(e) => nearest(e.clientX)}
            onPointerDown={(e) => nearest(e.clientX)}
            onPointerLeave={() => setActive(null)}
            onFocus={() => setActive((i) => i ?? marks.length - 1)}
            onBlur={() => setActive(null)}
            onKeyDown={onKeyDown}
          >
            <svg aria-hidden width={width} height={HEIGHT} className="absolute inset-0 overflow-visible">
              {lines.map((v) => (
                <line key={v} x2={width} y1={y(v)} y2={y(v)} className="stroke-slate-200 dark:stroke-slate-800" />
              ))}
              {bars && shown && <rect x={x(shown.at) - slot / 2} width={slot} height={HEIGHT} className="fill-slate-100 dark:fill-slate-800/60" />}
              {bars && marks.map((m) => stack(m).map((d, s) => d && <path key={`${m.at}-${s}`} d={d} className={COLORS[s]!.dot} />))}
              {!bars && series.map((name, s) => (
                <g key={name}>
                  {runs
                    .filter((r) => r.length > 1)
                    .map((r) => (
                      <polyline
                        key={r[0]!.at}
                        points={r.map((m) => `${x(m.at)},${y(m.values[s]!)}`).join(" ")}
                        className={cx("fill-none", COLORS[s]!.line)}
                        strokeWidth={2}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    ))}
                  {runs
                    .filter((r) => dots || r.length === 1)
                    .flat()
                    .map((m) => (
                      <circle key={m.at} cx={x(m.at)} cy={y(m.values[s]!)} r={dots ? 4 : 3} className={COLORS[s]!.dot} />
                    ))}
                </g>
              ))}
              {shown && !bars && (
                <>
                  <line x1={x(shown.at)} x2={x(shown.at)} y2={HEIGHT} className="stroke-slate-400 dark:stroke-slate-500" />
                  {series.map((name, s) => (
                    <circle key={name} cx={x(shown.at)} cy={y(shown.values[s]!)} r={5} strokeWidth={2} className={cx("stroke-white dark:stroke-slate-900", COLORS[s]!.dot)} />
                  ))}
                </>
              )}
            </svg>
            {shown && (
              <div
                role="status"
                className={cx("pointer-events-none absolute top-1 z-10 rounded-lg border bg-white px-3 py-2 text-[13px] whitespace-nowrap shadow-md dark:bg-slate-800", rule)}
                style={x(shown.at) > width / 2 ? { right: width - x(shown.at) + 10 } : { left: x(shown.at) + 10 }}
              >
                {readout(index!)}
              </div>
            )}
          </div>
          <div aria-hidden className={cx("relative h-6 text-xs", muted)}>
            {timeTicks(range, Math.min(7, Math.max(2, Math.floor(width / 70))))
              .filter(({ t }) => x(t) > 20 && x(t) < width - 20)
              .map(({ t, label }) => (
                <span key={t} className="absolute top-1.5 -translate-x-1/2 whitespace-nowrap" style={{ left: x(t) }}>
                  {label}
                </span>
              ))}
          </div>
        </div>
      </div>
      <TableView {...table} />
    </figure>
  );
}

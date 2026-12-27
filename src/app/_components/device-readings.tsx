"use client";

import { useState, useMemo, useEffect } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  ComposedChart,
  Bar,
} from "recharts";
import { api } from "~/trpc/react";
import { cToF } from "~/lib/units";
import { BLOWER_ON_MIN_PA } from "~/lib/energy";
import { useChartTheme } from "~/lib/chart-theme";
import { IconLock } from "~/app/_components/icons";

interface DeviceReadingsProps {
  deviceId: string;
  /** Allowed RISE (Pa) above the fresh-filter baseline before alerting. */
  pressureThreshold: number;
  /** Fresh-filter baseline ΔP (Pa); null until first capture. */
  baselineDeltaP: number | null;
  /** Filter AutoShip members get full history; free tier is live-only (1h). */
  isAutoShipMember: boolean;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function getPressureColor(pressure: number, threshold: number): string {
  const pct = pressure / threshold;
  if (pct >= 1.0) return "text-red-600";
  if (pct >= 0.7) return "text-clay";
  return "text-sage";
}

function getPressureBg(pressure: number, threshold: number): string {
  const pct = pressure / threshold;
  if (pct >= 1.0) return "bg-red-50 border-red-200";
  if (pct >= 0.7) return "bg-clay/10 border-clay/30";
  return "bg-sagemist border-sage/30";
}

// ─── Time Range Config ───────────────────────────────────────────────────────

type RangeKey = "1h" | "6h" | "24h" | "7d" | "30d";

interface RangeConfig {
  label: string;
  ms: number;
  /** true = one point per local day: average of blower-ON readings only.
   *  Averaging idle near-zeros in would make the line track duty cycle
   *  instead of filter condition. */
  dailyOnAvg: boolean;
  tickFormat: (ts: number) => string;
}

const RANGES: Record<RangeKey, RangeConfig> = {
  "1h": {
    label: "1h",
    ms: 60 * 60 * 1000,
    dailyOnAvg: false,
    tickFormat: (ts) =>
      new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
  },
  "6h": {
    label: "6h",
    ms: 6 * 60 * 60 * 1000,
    dailyOnAvg: false,
    tickFormat: (ts) =>
      new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
  },
  "24h": {
    label: "24h",
    ms: 24 * 60 * 60 * 1000,
    dailyOnAvg: false,
    tickFormat: (ts) =>
      new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
  },
  "7d": {
    label: "7d",
    ms: 7 * 24 * 60 * 60 * 1000,
    dailyOnAvg: true,
    tickFormat: (ts) =>
      new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
  },
  "30d": {
    label: "30d",
    ms: 30 * 24 * 60 * 60 * 1000,
    dailyOnAvg: true,
    tickFormat: (ts) =>
      new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
  },
};

const RANGE_ORDER: RangeKey[] = ["1h", "6h", "24h", "7d", "30d"];

// ─── Downsampling ────────────────────────────────────────────────────────────

interface RawReading {
  id: string;
  timestamp: Date;
  pressure: number;
  temperature: number;
}

interface ChartPoint {
  ts: number;
  /** Absent on daily points for days the blower never ran — the bar gaps
   *  while temperature/humidity continue through the quiet day. */
  pressure?: number;
  /** Daily mode: the system never ran this day (bar gap is intentional). */
  restDay?: boolean;
  /** Injected by ChartPanel: baseline-level y for the rest-day marker dot. */
  rest?: number;
  temperature: number;
  /** Daily mode only: minutes the blower ran that day. */
  runtimeMin?: number;
  /** Daily mode only: least-squares trend across the days. */
  trend?: number;
  /** Outdoor overlay (hourly nearest-hour; daily mode = that day's MAX). */
  outdoorTempF?: number;
  outdoorRh?: number;
  /** Indoor humidity from a linked Nest (nearest sample; daily = MAX). */
  indoorRh?: number;
}

interface OutdoorWeather {
  available: boolean;
  reason?: string;
  points?: { ts: number; tempF: number; rh: number }[];
}

interface IndoorHumidity {
  available: boolean;
  points?: { ts: number; humidityPct: number }[];
}

/** Dry-coil measurement window within each blower run (seconds from run
 *  start). Pilot data (Aug–Sep 2026) shows: minute 0–1 is blower spin-up
 *  overshoot, and from ~minute 4 the wetting cooling coil drags ΔP down
 *  1–2 Pa (airflow eases as condensate films the fins). Minutes 2–4 is the
 *  flat, repeatable "filter only" window — sampling there keeps the daily
 *  trend tracking dirt, not weather. */
const DRY_WINDOW_START_S = 120;
const DRY_WINDOW_END_S = 300;
/** An on-to-on gap longer than this splits a run in two. */
const RUN_GAP_S = 150;
/** A run's dry window only counts as TRULY dry when the system rested at
 *  least this long first — a coil still damp from the previous cycle reads
 *  ~1 Pa low even in minutes 2–4 (measured on pilot data, Sep 2026). */
const DRY_MIN_OFF_S = 30 * 60;

/** One point per local day. Pressure = average of each run's DRY-WINDOW
 *  readings (minutes 2–4, before the coil wets), preferring runs that
 *  started after ≥30 min of rest (fully dry coil). Fallbacks in order:
 *  ungated dry windows (days of back-to-back cycling), then the plain
 *  blower-on average (days with only short cycles). Days where the blower
 *  never ran are omitted, so the line connects real measurements instead
 *  of dipping to zero. Temperature = daily average of all readings. */
function dailyOnAverage(readings: RawReading[]): ChartPoint[] {
  const days = new Map<
    number,
    {
      on: number[];
      dry: number[];
      dryRested: number[];
      temperature: number[];
      runtimeSec: number;
    }
  >();

  let prev: RawReading | null = null;
  let runStartMs: number | null = null;
  let runIsRested = false;
  let offStartMs: number | null = null; // when the current off period began
  for (const r of readings) {
    const d = r.timestamp;
    const key = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (!days.has(key))
      days.set(key, {
        on: [],
        dry: [],
        dryRested: [],
        temperature: [],
        runtimeSec: 0,
      });
    const b = days.get(key)!;
    b.temperature.push(r.temperature);
    if (r.pressure >= BLOWER_ON_MIN_PA) {
      const prevOn = prev !== null && prev.pressure >= BLOWER_ON_MIN_PA;
      const gapSec = prev
        ? (r.timestamp.getTime() - prev.timestamp.getTime()) / 1000
        : Infinity;
      if (!prevOn || gapSec > RUN_GAP_S) {
        runStartMs = r.timestamp.getTime();
        // Rested = a confirmed off period of ≥30 min before this run. An
        // unknown history (range starts mid-run, or a data gap) does NOT
        // qualify — better to under-claim dryness than over-claim it.
        const offSec =
          offStartMs !== null
            ? (runStartMs - offStartMs) / 1000
            : prevOn && gapSec > RUN_GAP_S
              ? gapSec // data gap between on-readings — count only if huge
              : null;
        runIsRested = offSec !== null && offSec >= DRY_MIN_OFF_S;
      }
      offStartMs = null;
      b.on.push(r.pressure);
      if (runStartMs !== null) {
        const sec = (r.timestamp.getTime() - runStartMs) / 1000;
        if (sec >= DRY_WINDOW_START_S && sec <= DRY_WINDOW_END_S) {
          b.dry.push(r.pressure);
          if (runIsRested) b.dryRested.push(r.pressure);
        }
      }
      // Runtime: sum the gaps between consecutive blower-on readings.
      // Samples arrive every ~10-15 s while running; cap the credited gap so
      // a data outage doesn't count as runtime.
      if (prevOn) {
        b.runtimeSec += Math.min(Math.max(gapSec, 0), 150);
      }
    } else {
      if (offStartMs === null) offStartMs = r.timestamp.getTime();
      runStartMs = null;
    }
    prev = r;
  }

  const points: ChartPoint[] = Array.from(days.entries())
    .sort(([a], [b]) => a - b)
    .map(([key, b]) => {
      const src =
        b.dryRested.length > 0 ? b.dryRested : b.dry.length > 0 ? b.dry : b.on;
      return {
        ts: key,
        // Quiet day (blower never ran): no pressure bar, but the day stays
        // on the axis so temperature/humidity context doesn't vanish
        ...(src.length > 0
          ? { pressure: src.reduce((a, c) => a + c, 0) / src.length }
          : { restDay: true }),
        temperature: cToF(
          b.temperature.reduce((a, c) => a + c, 0) / b.temperature.length
        ),
        runtimeMin: Math.round(b.runtimeSec / 60),
      };
    });

  // Least-squares trend across the daily averages — the slow, steady rise
  // of a loading filter is exactly what this line makes visible. Quiet days
  // carry no pressure, so the fit runs over measured days only.
  const measured = points.filter(
    (pt): pt is ChartPoint & { pressure: number } => pt.pressure !== undefined
  );
  if (measured.length >= 2) {
    const n = measured.length;
    const xs = measured.map((_, i) => i);
    const ys = measured.map((pt) => pt.pressure);
    const xMean = xs.reduce((a, c) => a + c, 0) / n;
    const yMean = ys.reduce((a, c) => a + c, 0) / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      num += (xs[i]! - xMean) * (ys[i]! - yMean);
      den += (xs[i]! - xMean) ** 2;
    }
    const slope = den === 0 ? 0 : num / den;
    const intercept = yMean - slope * xMean;
    measured.forEach((pt, i) => {
      pt.trend = Math.max(0, intercept + slope * i);
    });
  }

  return points;
}

function toChartPoints(readings: RawReading[], cfg: RangeConfig): ChartPoint[] {
  const sorted = [...readings].sort(
    (a, b) => a.timestamp.getTime() - b.timestamp.getTime(),
  );
  if (cfg.dailyOnAvg) return dailyOnAverage(sorted);
  return sorted.map((r) => ({
    ts: r.timestamp.getTime(),
    pressure: r.pressure,
    temperature: cToF(r.temperature),
  }));
}

// ─── Sparkline (kept for backward compat) ───────────────────────────────────

function PressureSparkline({
  readings,
  threshold,
}: {
  readings: { pressure: number }[];
  threshold: number;
}) {
  const theme = useChartTheme();
  const points = [...readings].reverse().slice(-20);
  if (points.length < 2) {
    return (
      <div className="flex items-center justify-center h-16 text-faint text-sm">
        Not enough data for chart
      </div>
    );
  }

  const W = 400;
  const H = 80;
  const padX = 8;
  const padY = 8;

  const pressures = points.map((p) => p.pressure);
  const minP = Math.min(...pressures);
  const maxP = Math.max(...pressures, threshold * 1.1);
  const range = maxP - minP || 1;

  const toX = (i: number) =>
    padX + (i / (points.length - 1)) * (W - padX * 2);
  const toY = (p: number) =>
    H - padY - ((p - minP) / range) * (H - padY * 2);

  const polyPoints = points
    .map((p, i) => `${toX(i)},${toY(p.pressure)}`)
    .join(" ");

  const areaPath =
    `M${toX(0)},${toY(points[0]!.pressure)} ` +
    points.map((p, i) => `L${toX(i)},${toY(p.pressure)}`).join(" ") +
    ` L${toX(points.length - 1)},${H - padY} L${toX(0)},${H - padY} Z`;

  const thresholdY = toY(threshold);
  const thresholdVisible = thresholdY >= padY && thresholdY <= H - padY;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="w-full h-16"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="sparkGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={theme.sage} stopOpacity="0.25" />
          <stop offset="100%" stopColor={theme.sage} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill="url(#sparkGrad)" />
      {thresholdVisible && (
        <>
          <line
            x1={padX}
            y1={thresholdY}
            x2={W - padX}
            y2={thresholdY}
            stroke={theme.clay}
            strokeWidth="1"
            strokeDasharray="4 3"
            opacity="0.7"
          />
          <text
            x={W - padX - 2}
            y={thresholdY - 3}
            fill={theme.clay}
            fontSize="9"
            textAnchor="end"
            opacity="0.8"
          >
            threshold
          </text>
        </>
      )}
      <polyline
        points={polyPoints}
        fill="none"
        stroke={theme.sage}
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle
        cx={toX(points.length - 1)}
        cy={toY(points[points.length - 1]!.pressure)}
        r="3"
        fill={theme.sage}
      />
    </svg>
  );
}

// ─── Custom Tooltip ──────────────────────────────────────────────────────────

interface TooltipPayload {
  name: string;
  value: number;
  color: string;
  unit?: string;
  payload?: { runtimeMin?: number };
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: TooltipPayload[];
  label?: number;
  rangeKey: RangeKey;
}

function CustomTooltip({ active, payload, label, rangeKey }: CustomTooltipProps) {
  if (!active || !payload?.length || label === undefined) return null;

  const dateStr =
    rangeKey === "7d" || rangeKey === "30d"
      ? new Date(label).toLocaleDateString(undefined, {
          weekday: "short",
          month: "short",
          day: "numeric",
        })
      : new Date(label).toLocaleTimeString(undefined, {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });

  return (
    <div className="bg-card border border-mist rounded-xl px-3 py-2 text-xs shadow-lg">
      <p className="text-faint mb-1">{dateStr}</p>
      {payload.some((p) => p.name === "Rest day") && (
        <p className="text-faint">System off all day — nothing to measure</p>
      )}
      {payload
        .filter((p) => p.name !== "Trend" && p.name !== "Rest day")
        .map((p) => (
          <p key={p.name} style={{ color: p.color }} className="font-mono">
            {p.name}: <span className="font-bold">{p.value.toFixed(1)}</span>{" "}
            {p.unit}
          </p>
        ))}
      {payload[0]?.payload?.runtimeMin !== undefined && (
        <p className="text-body font-mono mt-1">
          HVAC ran:{" "}
          <span className="font-bold">
            {Math.floor(payload[0].payload.runtimeMin / 60)}h{" "}
            {payload[0].payload.runtimeMin % 60}m
          </span>
        </p>
      )}
    </div>
  );
}

// ─── Chart Panel ─────────────────────────────────────────────────────────────

interface ChartPanelProps {
  title: string;
  /** Tooltip label for the main series (defaults to title). */
  seriesName?: string;
  unit: string;
  dataKey: "pressure" | "temperature" | "outdoorRh";
  color: string;
  /** Optional second series (e.g. outdoor temp on the temperature chart). */
  extraLine?: {
    dataKey: "outdoorTempF" | "indoorRh";
    name: string;
    color: string;
    /** Defaults to dashed; pass false for a solid line. */
    dashed?: boolean;
  };
  data: ChartPoint[];
  rangeKey: RangeKey;
  referenceLine?: number;
  referenceColor?: string;
  referenceLabel?: string;
  referenceLine2?: number;
  referenceColor2?: string;
  referenceLabel2?: string;
  /** Fit the Y axis to the data (with padding) instead of starting at 0 —
   *  essential for temperature, where the interesting detail is a few
   *  degrees of movement around room temperature. */
  autoScaleY?: boolean;
  /** Render daily points as bars with the trend line across their tops. */
  bars?: boolean;
  isLoading: boolean;
}

function ChartPanel({
  title,
  seriesName,
  unit,
  dataKey,
  color,
  extraLine,
  data,
  rangeKey,
  referenceLine,
  referenceColor,
  referenceLabel,
  referenceLine2,
  referenceColor2,
  referenceLabel2,
  autoScaleY = false,
  bars = false,
  isLoading,
}: ChartPanelProps) {
  const theme = useChartTheme();
  const cfg = RANGES[rangeKey];
  const ChartComp = bars ? ComposedChart : LineChart;
  const hasTrend = bars && data.some((d) => d.trend !== undefined);

  // Daily-bar mode zooms the Y axis to the data: a fresh filter sits at a
  // high absolute pressure, and against a zero-based axis the slow loading
  // slope — the entire point of the long views — is invisible.
  let yDomain: React.ComponentProps<typeof YAxis>["domain"] = autoScaleY
    ? [
        (dataMin: number) => Math.floor(dataMin - 1),
        (dataMax: number) => Math.ceil(dataMax + 1),
      ]
    : [0, "auto"];
  if (bars) {
    const vals = data
      .map((d) => d[dataKey])
      .filter((v): v is number => typeof v === "number");
    if (vals.length > 0) {
      const mn = Math.min(...vals);
      const mx = Math.max(...vals);
      const span = Math.max(mx - mn, 4);
      yDomain = [
        Math.max(0, Math.floor(mn - span * 0.3)),
        Math.ceil(mx + span * 0.3),
      ];
    }
  }

  // Rest-day markers: quiet days get a muted dot along the chart floor so a
  // bar gap reads as "system off", not "data missing"
  let plotted = data;
  if (bars && Array.isArray(yDomain) && typeof yDomain[0] === "number") {
    const [lo, hi] = yDomain as [number, number];
    const restY = lo + (hi - lo) * 0.03;
    if (data.some((d) => d.restDay)) {
      plotted = data.map((d) => (d.restDay ? { ...d, rest: restY } : d));
    }
  }

  return (
    <div className="rounded-2xl border border-mist bg-paper p-4">
      <div className="flex items-center justify-between mb-3">
        <p className="text-sm font-medium text-body">{title}</p>
        <span className="text-xs text-faint">{unit}</span>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center h-40">
          <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-sage" />
        </div>
      ) : data.length < 2 ? (
        <div className="flex items-center justify-center h-40 text-faint text-sm">
          No data for this time range
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={160}>
          <ChartComp data={plotted} margin={{ top: 4, right: 8, left: -20, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={theme.grid} />
            <XAxis
              dataKey="ts"
              type="number"
              domain={bars ? ["dataMin - 43200000", "dataMax + 43200000"] : ["dataMin", "dataMax"]}
              scale="time"
              tickFormatter={cfg.tickFormat}
              tick={{ fill: theme.tick, fontSize: 10 }}
              tickLine={false}
              axisLine={{ stroke: theme.axis }}
              minTickGap={40}
            />
            <YAxis
              domain={yDomain}
              tick={{ fill: theme.tick, fontSize: 10 }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v: number) => v.toFixed(0)}
            />
            <Tooltip
              content={
                <CustomTooltip rangeKey={rangeKey} />
              }
            />
            {referenceLine !== undefined && (
              <ReferenceLine
                y={referenceLine}
                stroke={referenceColor ?? theme.clay}
                strokeDasharray="4 3"
                strokeOpacity={0.7}
                label={{
                  value: referenceLabel ?? "",
                  fill: referenceColor ?? theme.clay,
                  fontSize: 9,
                  position: "insideTopRight",
                }}
              />
            )}
            {referenceLine2 !== undefined && (
              <ReferenceLine
                y={referenceLine2}
                stroke={referenceColor2 ?? theme.sage}
                strokeDasharray="4 3"
                strokeOpacity={0.8}
                label={{
                  value: referenceLabel2 ?? "",
                  fill: referenceColor2 ?? theme.sage,
                  fontSize: 9,
                  position: "insideBottomRight",
                }}
              />
            )}
            {bars ? (
              <Bar
                dataKey={dataKey}
                name={seriesName ?? title}
                unit={` ${unit}`}
                fill={color}
                fillOpacity={0.65}
                radius={[4, 4, 0, 0]}
                maxBarSize={26}
                isAnimationActive={false}
              />
            ) : (
              <Line
                type="monotone"
                dataKey={dataKey}
                name={seriesName ?? title}
                unit={` ${unit}`}
                stroke={color}
                strokeWidth={1.5}
                dot={false}
                activeDot={{ r: 4, fill: color, strokeWidth: 0 }}
                isAnimationActive={false}
              />
            )}
            {extraLine && (
              <Line
                type="monotone"
                dataKey={extraLine.dataKey}
                name={extraLine.name}
                unit={` ${unit}`}
                stroke={extraLine.color}
                strokeWidth={1.5}
                strokeDasharray={extraLine.dashed === false ? undefined : "5 4"}
                dot={false}
                activeDot={{ r: 3, fill: extraLine.color, strokeWidth: 0 }}
                connectNulls
                isAnimationActive={false}
              />
            )}
            {bars && (
              <Line
                dataKey="rest"
                name="Rest day"
                stroke="none"
                dot={{ r: 3, fill: theme.muted, strokeWidth: 0, fillOpacity: 0.8 }}
                activeDot={{ r: 4, fill: theme.muted, strokeWidth: 0 }}
                isAnimationActive={false}
              />
            )}
            {hasTrend && (
              <Line
                type="linear"
                dataKey="trend"
                name="Trend"
                unit={` ${unit}`}
                stroke={theme.clay}
                strokeWidth={2}
                strokeDasharray="6 4"
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            )}
          </ChartComp>
        </ResponsiveContainer>
      )}
    </div>
  );
}

// ─── Main Component ──────────────────────────────────────────────────────────

// ─── Sensor type labels ───────────────────────────────────────────────────────

const SENSOR_TYPE_LABELS: Record<string, { name: string; unit: string }> = {
  pressure_differential: { name: "Pressure", unit: "Pa" },
  humidity: { name: "Humidity", unit: "%RH" },
  co2: { name: "CO₂", unit: "ppm" },
  voc: { name: "VOC", unit: "ppb" },
};

/** "Updated Xs ago" + a tappable refresh — visible proof the data is live. */
function FreshnessBadge({
  updatedAt,
  fetching,
  onRefresh,
}: {
  updatedAt: number;
  fetching: boolean;
  onRefresh: () => void;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 5000);
    return () => clearInterval(id);
  }, []);

  const secs = Math.max(0, Math.round((Date.now() - updatedAt) / 1000));
  const ago =
    secs < 5 ? "just now" : secs < 90 ? `${secs}s ago` : `${Math.round(secs / 60)}m ago`;

  return (
    <button
      onClick={onRefresh}
      className="flex items-center gap-1.5 text-xs text-faint hover:text-ink transition-colors"
      title="Refresh now"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 20 20"
        fill="currentColor"
        className={`h-3.5 w-3.5 ${fetching ? "animate-spin text-sage" : ""}`}
      >
        <path
          fillRule="evenodd"
          d="M15.312 11.424a5.5 5.5 0 01-9.201 2.466l-.312-.311h2.433a.75.75 0 000-1.5H3.989a.75.75 0 00-.75.75v4.242a.75.75 0 001.5 0v-2.43l.31.31a7 7 0 0011.712-3.138.75.75 0 00-1.449-.39zm1.23-3.723a.75.75 0 00.219-.53V2.929a.75.75 0 00-1.5 0V5.36l-.31-.31A7 7 0 003.239 8.188a.75.75 0 101.448.389A5.5 5.5 0 0113.89 6.11l.311.31h-2.432a.75.75 0 000 1.5h4.243a.75.75 0 00.53-.22z"
          clipRule="evenodd"
        />
      </svg>
      {fetching ? "Refreshing…" : `Updated ${ago}`}
    </button>
  );
}

export function DeviceReadings({
  deviceId,
  pressureThreshold,
  baselineDeltaP,
  isAutoShipMember,
}: DeviceReadingsProps) {
  const theme = useChartTheme();
  // Absolute alert level shown to the user: baseline + allowed rise
  const alertCeiling = (baselineDeltaP ?? 0) + pressureThreshold;
  const [activeRange, setActiveRange] = useState<RangeKey>(
    isAutoShipMember ? "24h" : "1h"
  );
  const [activeSensorType, setActiveSensorType] = useState<string>("pressure_differential");

  const rangeCfg = RANGES[activeRange];
  const now = useMemo(() => Date.now(), [activeRange]); // refresh anchor on range change
  const startDate = useMemo(() => new Date(now - rangeCfg.ms), [now, rangeCfg.ms]);
  const endDate = useMemo(() => new Date(now), [now]);

  // Available sensor types for this device
  const { data: sensorTypes = ["pressure_differential"] } = api.sensor.getSensorTypes.useQuery(
    { deviceId },
    { refetchInterval: 60_000 },
  );

  // Recent readings (for stats bar + table + sparkline)
  const {
    data: recentReadings,
    isLoading: recentLoading,
    isError: recentError,
    isFetching: recentFetching,
    dataUpdatedAt: recentUpdatedAt,
    refetch: refetchRecent,
  } = api.sensor.getByDevice.useQuery(
    { deviceId, limit: 50, sensorType: activeSensorType },
    { refetchInterval: 30_000 },
  );

  // Time-range readings (for charts)
  const {
    data: rangeReadings,
    isLoading: rangeLoading,
    refetch: refetchRange,
  } = api.sensor.getByTimeRange.useQuery(
    { deviceId, startDate, endDate, sensorType: activeSensorType },
    { refetchInterval: 30_000 },
  );

  const chartPoints = useMemo(() => {
    if (!rangeReadings) return [];
    return toChartPoints(rangeReadings, rangeCfg);
  }, [rangeReadings, rangeCfg]);

  // ── Outdoor weather overlay (toggleable) ─────────────────────────────────
  const [showOutdoorTemp, setShowOutdoorTemp] = useState(true);
  const [showOutdoorRh, setShowOutdoorRh] = useState(true);
  const [outdoor, setOutdoor] = useState<OutdoorWeather | null>(null);

  useEffect(() => {
    if (!showOutdoorTemp && !showOutdoorRh) return;
    let cancelled = false;
    fetch(
      `/api/device/${deviceId}/weather?start=${startDate.toISOString()}&end=${endDate.toISOString()}`
    )
      .then((r) => (r.ok ? (r.json() as Promise<OutdoorWeather>) : null))
      .then((d) => {
        if (!cancelled) setOutdoor(d ?? { available: false });
      })
      .catch(() => {
        if (!cancelled) setOutdoor({ available: false });
      });
    return () => {
      cancelled = true;
    };
  }, [deviceId, startDate, endDate, showOutdoorTemp, showOutdoorRh]);

  // Indoor humidity from a linked Nest (empty payload when none is linked)
  const [indoor, setIndoor] = useState<IndoorHumidity | null>(null);
  useEffect(() => {
    if (!showOutdoorRh) return;
    let cancelled = false;
    fetch(`/api/nest/samples?start=${startDate.toISOString()}&end=${endDate.toISOString()}`)
      .then((r) => (r.ok ? (r.json() as Promise<IndoorHumidity>) : null))
      .then((d) => {
        if (!cancelled) setIndoor(d ?? { available: false });
      })
      .catch(() => {
        if (!cancelled) setIndoor({ available: false });
      });
    return () => {
      cancelled = true;
    };
  }, [startDate, endDate, showOutdoorRh]);

  // Join weather onto the chart points: nearest hour (outdoor) / nearest
  // 10-min bucket (indoor Nest samples) on live views, that day's MAX on
  // the 7d/30d daily views.
  const mergedPoints = useMemo(() => {
    const outPts = outdoor?.available ? outdoor.points ?? [] : [];
    const inPts = indoor?.available ? indoor.points ?? [] : [];
    const wantOut = showOutdoorTemp || showOutdoorRh;
    if ((outPts.length === 0 || !wantOut) && (inPts.length === 0 || !showOutdoorRh)) {
      return chartPoints;
    }

    const localDayKey = (ts: number) => {
      const d = new Date(ts);
      return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    };

    if (rangeCfg.dailyOnAvg) {
      const dayMax = new Map<number, { tempF?: number; rh?: number; inRh?: number }>();
      const bump = (key: number, patch: Partial<{ tempF: number; rh: number; inRh: number }>) => {
        const cur = dayMax.get(key) ?? {};
        if (patch.tempF !== undefined)
          cur.tempF = cur.tempF === undefined ? patch.tempF : Math.max(cur.tempF, patch.tempF);
        if (patch.rh !== undefined)
          cur.rh = cur.rh === undefined ? patch.rh : Math.max(cur.rh, patch.rh);
        if (patch.inRh !== undefined)
          cur.inRh = cur.inRh === undefined ? patch.inRh : Math.max(cur.inRh, patch.inRh);
        dayMax.set(key, cur);
      };
      for (const p of outPts) bump(localDayKey(p.ts), { tempF: p.tempF, rh: p.rh });
      for (const p of inPts) bump(localDayKey(p.ts), { inRh: p.humidityPct });
      return chartPoints.map((pt) => {
        const w = dayMax.get(pt.ts);
        if (!w) return pt;
        return {
          ...pt,
          outdoorTempF: w.tempF,
          outdoorRh: w.rh,
          indoorRh: w.inRh,
        };
      });
    }

    const byHour = new Map(outPts.map((p) => [p.ts, p]));
    const byTenMin = new Map(
      inPts.map((p) => [Math.floor(p.ts / 600000) * 600000, p.humidityPct])
    );
    return chartPoints.map((pt) => {
      const w = byHour.get(Math.floor(pt.ts / 3600000) * 3600000);
      const bucket = Math.floor(pt.ts / 600000) * 600000;
      const inRh = byTenMin.get(bucket) ?? byTenMin.get(bucket - 600000);
      if (!w && inRh === undefined) return pt;
      return {
        ...pt,
        ...(w && { outdoorTempF: w.tempF, outdoorRh: w.rh }),
        ...(inRh !== undefined && { indoorRh: inRh }),
      };
    });
  }, [chartPoints, outdoor, indoor, rangeCfg.dailyOnAvg, showOutdoorTemp, showOutdoorRh]);

  const hasOutdoorTemp = useMemo(
    () => mergedPoints.some((p) => p.outdoorTempF !== undefined),
    [mergedPoints]
  );
  const hasOutdoorRh = useMemo(
    () => mergedPoints.some((p) => p.outdoorRh !== undefined),
    [mergedPoints]
  );
  const hasIndoorRh = useMemo(
    () => mergedPoints.some((p) => p.indoorRh !== undefined),
    [mergedPoints]
  );

  // ── Loading state ────────────────────────────────────────────────────────
  if (recentLoading) {
    return (
      <div className="rounded-[24px] border border-mist bg-card p-6">
        <h2 className="text-lg font-semibold text-ink mb-4">Sensor Data</h2>
        <div className="flex items-center justify-center py-10">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-sage" />
        </div>
      </div>
    );
  }

  if (recentError || !recentReadings) {
    return (
      <div className="rounded-[24px] border border-mist bg-card p-6">
        <h2 className="text-lg font-semibold text-ink mb-4">Sensor Data</h2>
        <p className="text-red-600 text-sm">Failed to load sensor readings.</p>
      </div>
    );
  }

  if (recentReadings.length === 0) {
    return (
      <div className="rounded-[24px] border border-mist bg-card p-6">
        <h2 className="text-lg font-semibold text-ink mb-4">Sensor Data</h2>
        <p className="text-body text-sm">
          No readings yet. Your device will start sending data once it comes online.
        </p>
      </div>
    );
  }

  // Stat tiles follow the SELECTED RANGE (falling back to the recent list
  // while the range query loads or returns nothing)
  const statsReadings =
    rangeReadings && rangeReadings.length > 0 ? rangeReadings : recentReadings;
  const pressures = statsReadings.map((r) => r.pressure);
  const temperatures = statsReadings.map((r) => r.temperature);
  // "Average" means average while the system is RUNNING — near-zero readings
  // from idle periods would drag it down and hide the number that matters
  const runningPressures = pressures.filter((v) => v >= BLOWER_ON_MIN_PA);
  const avgRunning =
    runningPressures.length > 0
      ? runningPressures.reduce((a, b) => a + b, 0) / runningPressures.length
      : null;
  const maxPressure = Math.max(...pressures);
  const avgTemp = temperatures.reduce((a, b) => a + b, 0) / temperatures.length;
  const recentTen = recentReadings.slice(0, 10);

  return (
    <div className="rounded-[24px] border border-mist bg-card p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-ink">Sensor Data</h2>
        <FreshnessBadge
          updatedAt={recentUpdatedAt}
          fetching={recentFetching}
          onRefresh={() => {
            void refetchRecent();
            void refetchRange();
          }}
        />
      </div>

      {/* Sensor Type Tabs — only shown when multiple types are present */}
      {sensorTypes.length > 1 && (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs text-faint">Sensor:</span>
          {sensorTypes.map((type) => {
            const label = SENSOR_TYPE_LABELS[type] ?? { name: type, unit: "" };
            return (
              <button
                key={type}
                onClick={() => setActiveSensorType(type)}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-all border ${
                  activeSensorType === type
                    ? "bg-sagemist border-sage/40 text-sage-deep"
                    : "bg-card border-mist text-faint hover:bg-mist/60 hover:text-ink"
                }`}
              >
                {label.name} {label.unit ? `(${label.unit})` : ""}
              </button>
            );
          })}
        </div>
      )}

      {/* ── Charts Section ──────────────────────────────────────────────── */}
      <div className="space-y-4">
        {/* Time Range Selector — history beyond 1h is a Filter AutoShip feature */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-xs text-faint mr-1">Range:</span>
          {RANGE_ORDER.map((key) => {
            const locked = !isAutoShipMember && key !== "1h";
            return (
              <button
                key={key}
                onClick={() => !locked && setActiveRange(key)}
                disabled={locked}
                title={locked ? "Historical trending is included with Filter AutoShip" : undefined}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-all border ${
                  activeRange === key
                    ? "bg-sagemist border-sage/40 text-sage-deep"
                    : locked
                      ? "bg-card border-mist text-whisper cursor-not-allowed"
                      : "bg-card border-mist text-faint hover:bg-mist/60 hover:text-ink"
                }`}
              >
                {locked && <IconLock size={11} className="mr-1 inline -mt-0.5" />}
                {RANGES[key].label}
              </button>
            );
          })}
        </div>
        {!isAutoShipMember && (
          <p className="text-xs text-clay">
            You&apos;re seeing live data. Historical trending is included with
            Filter AutoShip — enable Auto-Order in this device&apos;s Filter
            Settings to unlock it.
          </p>
        )}

        {/* Outdoor weather toggles */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-xs text-faint mr-1">Outdoor:</span>
          <button
            onClick={() => setShowOutdoorTemp((v) => !v)}
            className={`px-3 py-1 rounded-full text-xs font-medium transition-all border ${
              showOutdoorTemp
                ? "bg-sagemist border-sage/40 text-sage-deep"
                : "bg-card border-mist text-faint hover:bg-mist/60 hover:text-ink"
            }`}
          >
            Temp
          </button>
          <button
            onClick={() => setShowOutdoorRh((v) => !v)}
            className={`px-3 py-1 rounded-full text-xs font-medium transition-all border ${
              showOutdoorRh
                ? "bg-sagemist border-sage/40 text-sage-deep"
                : "bg-card border-mist text-faint hover:bg-mist/60 hover:text-ink"
            }`}
          >
            Humidity
          </button>
          {(showOutdoorTemp || showOutdoorRh) && outdoor && !outdoor.available && (
            <span className="text-xs text-faint">
              {outdoor.reason === "no-address"
                ? "Add a shipping address to your profile to enable outdoor weather"
                : "Outdoor weather is unavailable right now"}
            </span>
          )}
        </div>

        {/* Pressure Chart */}
        <ChartPanel
          title="Pressure Drop Across Filter"
          unit="Pa"
          dataKey="pressure"
          color={theme.sage}
          data={mergedPoints}
          rangeKey={activeRange}
          bars={rangeCfg.dailyOnAvg}
          referenceLine={alertCeiling}
          referenceColor={theme.red}
          referenceLabel="Alert level"
          referenceLine2={avgRunning ?? undefined}
          referenceColor2={theme.sage}
          referenceLabel2="Average while running"
          isLoading={rangeLoading}
        />
        {rangeCfg.dailyOnAvg && (
          <p className="text-[10px] text-whisper -mt-2">
            Daily bars use each run&apos;s first-minutes reading — taken after
            the system has rested and before the cooling coil wets — so the
            trend shows filter condition, not weather. Dots along the floor
            mark days the system never ran.
          </p>
        )}

        {/* Temperature Chart (+ optional outdoor overlay) */}
        <ChartPanel
          title="Temperature"
          unit="°F"
          dataKey="temperature"
          color={theme.clay}
          extraLine={
            showOutdoorTemp && hasOutdoorTemp
              ? {
                  dataKey: "outdoorTempF",
                  name: rangeCfg.dailyOnAvg ? "Outdoor max" : "Outdoor",
                  color: theme.leaf,
                }
              : undefined
          }
          data={mergedPoints}
          rangeKey={activeRange}
          autoScaleY
          isLoading={rangeLoading}
        />

        {/* Humidity Chart — outdoor (dashed) vs indoor Nest (solid) */}
        {showOutdoorRh && (hasOutdoorRh || hasIndoorRh) && (
          <ChartPanel
            title={
              hasIndoorRh
                ? rangeCfg.dailyOnAvg
                  ? "Humidity (daily max) — indoor vs outdoor"
                  : "Humidity — indoor vs outdoor"
                : rangeCfg.dailyOnAvg
                  ? "Outdoor Humidity (daily max)"
                  : "Outdoor Humidity"
            }
            unit="%"
            dataKey="outdoorRh"
            color={theme.leaf}
            extraLine={
              hasIndoorRh
                ? {
                    dataKey: "indoorRh",
                    name: rangeCfg.dailyOnAvg ? "Indoor max" : "Indoor",
                    color: theme.sage,
                    dashed: false,
                  }
                : undefined
            }
            data={mergedPoints}
            rangeKey={activeRange}
            autoScaleY
            isLoading={rangeLoading}
          />
        )}

        {(showOutdoorTemp || showOutdoorRh) && outdoor?.available && (
          <p className="text-[10px] text-whisper">
            Outdoor data by{" "}
            <a
              href="https://open-meteo.com/"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2 hover:text-faint"
            >
              Open-Meteo.com
            </a>
          </p>
        )}
      </div>

      {/* ── Stats Bar ──────────────────────────────────────────────────── */}
      <div className="grid grid-cols-4 gap-3">
        <div className="rounded-2xl border border-mist bg-paper p-3 text-center">
          <p className="text-faint text-xs mb-1">Avg While Running</p>
          {avgRunning !== null ? (
            <p className={`text-lg font-bold ${getPressureColor(avgRunning, alertCeiling)}`}>
              {avgRunning.toFixed(1)}
              <span className="text-xs font-normal text-faint ml-1">Pa</span>
            </p>
          ) : (
            <p className="text-lg font-bold text-whisper">—</p>
          )}
        </div>
        <div className="rounded-2xl border border-mist bg-paper p-3 text-center">
          <p className="text-faint text-xs mb-1">Peak Pressure</p>
          <p className={`text-lg font-bold ${getPressureColor(maxPressure, alertCeiling)}`}>
            {maxPressure.toFixed(1)}
            <span className="text-xs font-normal text-faint ml-1">Pa</span>
          </p>
        </div>
        <div className="rounded-2xl border border-mist bg-paper p-3 text-center">
          <p className="text-faint text-xs mb-1">Avg Temp</p>
          <p className="text-lg font-bold text-clay">
            {cToF(avgTemp).toFixed(1)}
            <span className="text-xs font-normal text-faint ml-1">°F</span>
          </p>
        </div>
        <div className="rounded-2xl border border-mist bg-paper p-3 text-center">
          <p className="text-faint text-xs mb-1">Readings · {rangeCfg.label}</p>
          <p className="text-lg font-bold text-ink">
            {statsReadings.length}
            <span className="text-xs font-normal text-faint ml-1">pts</span>
          </p>
        </div>
      </div>

      {/* ── Sparkline (legacy) ──────────────────────────────────────────── */}
      <div className="rounded-2xl border border-mist bg-paper p-4">
        <p className="text-xs text-faint mb-2">Pressure trend — last 20 readings</p>
        <PressureSparkline readings={recentReadings} threshold={alertCeiling} />
        <div className="flex items-center gap-4 mt-2">
          <div className="flex items-center gap-1.5">
            <div className="w-3 h-0.5 bg-sage rounded" />
            <span className="text-xs text-faint">Pressure (Pa)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <div className="w-3 h-0.5 bg-clay rounded" />
            <span className="text-xs text-faint">Alert level ({Math.round(alertCeiling)} Pa)</span>
          </div>
        </div>
      </div>

      {/* ── Readings Table ──────────────────────────────────────────────── */}
      <div>
        <p className="text-xs text-faint mb-3 uppercase tracking-wider">Last 10 Readings</p>
        <div className="overflow-x-auto rounded-2xl border border-mist">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-mist bg-paper">
                <th className="text-left px-4 py-2 text-faint font-medium">Time</th>
                <th className="text-right px-4 py-2 text-faint font-medium">Pressure (Pa)</th>
                <th className="text-right px-4 py-2 text-faint font-medium">Temp (°F)</th>
                {(recentReadings.some((r) => r.humidity != null)) && (
                  <th className="text-right px-4 py-2 text-faint font-medium">Humidity (%)</th>
                )}
                {(recentReadings.some((r) => r.co2 != null)) && (
                  <th className="text-right px-4 py-2 text-faint font-medium">CO₂ (ppm)</th>
                )}
                {(recentReadings.some((r) => r.voc != null)) && (
                  <th className="text-right px-4 py-2 text-faint font-medium">VOC (ppb)</th>
                )}
                <th className="text-center px-4 py-2 text-faint font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {recentTen.map((reading, i) => {
                const pct = reading.pressure / alertCeiling;
                const label =
                  pct >= 1.0 ? "High" : pct >= 0.7 ? "Warning" : "Normal";
                return (
                  <tr
                    key={reading.id}
                    className={`border-b border-mist transition-colors ${
                      i % 2 === 0 ? "bg-paper/60" : ""
                    } hover:bg-mist/40`}
                  >
                    <td className="px-4 py-2.5 text-body tabular-nums">
                      {new Date(reading.timestamp).toLocaleString(undefined, {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      })}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono font-semibold ${getPressureColor(reading.pressure, alertCeiling)}`}
                    >
                      {reading.pressure.toFixed(1)} Pa
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-body">
                      {cToF(reading.temperature).toFixed(1)} °F
                    </td>
                    {recentReadings.some((r) => r.humidity != null) && (
                      <td className="px-4 py-2.5 text-right font-mono text-body">
                        {reading.humidity != null ? `${reading.humidity.toFixed(1)}%` : "—"}
                      </td>
                    )}
                    {recentReadings.some((r) => r.co2 != null) && (
                      <td className="px-4 py-2.5 text-right font-mono text-body">
                        {reading.co2 != null ? `${reading.co2.toFixed(0)} ppm` : "—"}
                      </td>
                    )}
                    {recentReadings.some((r) => r.voc != null) && (
                      <td className="px-4 py-2.5 text-right font-mono text-body">
                        {reading.voc != null ? `${reading.voc.toFixed(0)} ppb` : "—"}
                      </td>
                    )}
                    {/* Badges only for exceptions — a page of "Normal" pills is noise */}
                    <td className="px-4 py-2.5 text-center">
                      {label === "Normal" ? (
                        <span className="text-xs text-faint">—</span>
                      ) : (
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium border ${getPressureBg(reading.pressure, alertCeiling)} ${getPressureColor(reading.pressure, alertCeiling)}`}
                        >
                          {label}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

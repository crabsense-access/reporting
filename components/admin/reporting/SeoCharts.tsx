"use client";

// Gráficos del reporte de SEO (ver SeoReport.tsx), en SVG a mano como el resto del reporte:
//   - SeoComboChart: barras (clics) + línea (impresiones) con escalas independientes.
//   - SeoStackedBars: barras apiladas (clics de marca / no marca por mes).
// El viewBox es fijo y el SVG escala al ancho del contenedor manteniendo la proporción.

import { useState } from "react";

import { formatCompactNumber, formatNumber } from "@/lib/format";

const W = 1000;
const H = 280;
const PAD = { top: 16, right: 60, bottom: 34, left: 60 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;
const TICKS = 4;

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * mag >= value) return step * mag;
  }
  return 10 * mag;
}

function Tooltip({ x, children }: { x: number; children: React.ReactNode }) {
  const pct = (x / W) * 100;
  return (
    <div
      className="pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded-md border border-border bg-background px-3 py-2 text-xs shadow-md"
      style={{ left: `${pct}%`, transform: `translateX(${pct > 70 ? "-100%" : pct < 30 ? "0" : "-50%"})` }}
    >
      {children}
    </div>
  );
}

function Legend({ items }: { items: Array<{ label: string; color: string; kind: "bar" | "line" }> }) {
  return (
    <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
      {items.map((item) => (
        <span key={item.label} className="flex items-center gap-1.5">
          {item.kind === "bar" ? (
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: item.color }} />
          ) : (
            <span className="inline-block h-0.5 w-4 rounded" style={{ background: item.color }} />
          )}
          {item.label}
        </span>
      ))}
    </div>
  );
}

export interface SeoComboPoint {
  /** Etiqueta corta del eje X. */
  label: string;
  /** Título del tooltip. */
  tooltip: string;
  bar: number;
  line: number;
  /** Dato parcial (mes en curso): barra más clara. */
  partial?: boolean;
}

export function SeoComboChart({
  points,
  barName,
  lineName,
  barColor,
  lineColor,
  labelEvery = 1,
}: {
  points: SeoComboPoint[];
  barName: string;
  lineName: string;
  barColor: string;
  lineColor: string;
  /** Mostrar 1 de cada N etiquetas del eje X. */
  labelEvery?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const n = Math.max(points.length, 1);
  const slot = PLOT_W / n;
  const barMax = niceMax(Math.max(0, ...points.map((p) => p.bar)));
  const lineMax = niceMax(Math.max(0, ...points.map((p) => p.line)));
  const x = (i: number) => PAD.left + slot * i + slot / 2;
  const yBar = (v: number) => PAD.top + PLOT_H - (v / barMax) * PLOT_H;
  const yLine = (v: number) => PAD.top + PLOT_H - (v / lineMax) * PLOT_H;
  const path = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${yLine(p.line).toFixed(1)}`).join(" ");
  const hovered = hover === null ? null : points[hover];

  return (
    <div className="flex flex-col gap-2">
      <div className="relative" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${barName} y ${lineName}`}>
          {Array.from({ length: TICKS + 1 }, (_, i) => {
            const y = PAD.top + PLOT_H - (i / TICKS) * PLOT_H;
            return (
              <g key={i}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} stroke="hsl(var(--border))" strokeWidth={1} />
                <text x={PAD.left - 8} y={y + 4} textAnchor="end" fontSize={12} fill={barColor}>
                  {formatCompactNumber((barMax * i) / TICKS)}
                </text>
                <text x={W - PAD.right + 8} y={y + 4} textAnchor="start" fontSize={12} fill={lineColor}>
                  {formatCompactNumber((lineMax * i) / TICKS)}
                </text>
              </g>
            );
          })}
          {points.map((p, i) => {
            const barW = Math.max(2, slot * 0.6);
            return (
              <g key={i}>
                <rect
                  x={x(i) - barW / 2}
                  y={yBar(p.bar)}
                  width={barW}
                  height={Math.max(0, PAD.top + PLOT_H - yBar(p.bar))}
                  rx={2}
                  fill={barColor}
                  opacity={p.partial ? 0.45 : hover === null || hover === i ? 1 : 0.6}
                />
                {i % labelEvery === 0 && (
                  <text x={x(i)} y={H - 12} textAnchor="middle" fontSize={12} fill="hsl(var(--muted-foreground))">
                    {p.label}
                  </text>
                )}
              </g>
            );
          })}
          <path d={path} fill="none" stroke={lineColor} strokeWidth={2.5} strokeLinejoin="round" />
          {points.map((p, i) => (
            <circle key={i} cx={x(i)} cy={yLine(p.line)} r={hover === i ? 5 : points.length <= 16 ? 3 : 0} fill={lineColor} />
          ))}
          {points.map((_, i) => (
            <rect
              key={i}
              x={PAD.left + slot * i}
              y={PAD.top}
              width={slot}
              height={PLOT_H}
              fill="transparent"
              onMouseEnter={() => setHover(i)}
            />
          ))}
        </svg>
        {hovered && (
          <Tooltip x={x(hover!)}>
            <div className="mb-1 font-semibold text-foreground">
              {hovered.tooltip}
              {hovered.partial ? " (parcial)" : ""}
            </div>
            <div style={{ color: barColor }}>
              {barName}: {formatNumber(hovered.bar)}
            </div>
            <div style={{ color: lineColor }}>
              {lineName}: {formatNumber(hovered.line)}
            </div>
          </Tooltip>
        )}
      </div>
      <Legend
        items={[
          { label: barName, color: barColor, kind: "bar" },
          { label: lineName, color: lineColor, kind: "line" },
        ]}
      />
    </div>
  );
}

export interface SeoStackedPoint {
  label: string;
  tooltip: string;
  values: number[];
  partial?: boolean;
}

export function SeoStackedBars({
  points,
  series,
}: {
  points: SeoStackedPoint[];
  series: Array<{ name: string; color: string }>;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const n = Math.max(points.length, 1);
  const slot = PLOT_W / n;
  const max = niceMax(Math.max(0, ...points.map((p) => p.values.reduce((a, b) => a + b, 0))));
  const x = (i: number) => PAD.left + slot * i + slot / 2;
  const h = (v: number) => (v / max) * PLOT_H;
  const hovered = hover === null ? null : points[hover];

  return (
    <div className="flex flex-col gap-2">
      <div className="relative" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={series.map((s) => s.name).join(" y ")}>
          {Array.from({ length: TICKS + 1 }, (_, i) => {
            const y = PAD.top + PLOT_H - (i / TICKS) * PLOT_H;
            return (
              <g key={i}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} stroke="hsl(var(--border))" strokeWidth={1} />
                <text x={PAD.left - 8} y={y + 4} textAnchor="end" fontSize={12} fill="hsl(var(--muted-foreground))">
                  {formatCompactNumber((max * i) / TICKS)}
                </text>
              </g>
            );
          })}
          {points.map((p, i) => {
            const barW = Math.max(2, slot * 0.6);
            let base = PAD.top + PLOT_H;
            return (
              <g key={i} opacity={p.partial ? 0.45 : hover === null || hover === i ? 1 : 0.6}>
                {p.values.map((v, s) => {
                  const height = h(v);
                  base -= height;
                  return <rect key={s} x={x(i) - barW / 2} y={base} width={barW} height={height} fill={series[s]?.color} />;
                })}
                <text x={x(i)} y={H - 12} textAnchor="middle" fontSize={12} fill="hsl(var(--muted-foreground))">
                  {p.label}
                </text>
                <rect x={PAD.left + slot * i} y={PAD.top} width={slot} height={PLOT_H} fill="transparent" onMouseEnter={() => setHover(i)} />
              </g>
            );
          })}
        </svg>
        {hovered && (
          <Tooltip x={x(hover!)}>
            <div className="mb-1 font-semibold text-foreground">
              {hovered.tooltip}
              {hovered.partial ? " (parcial)" : ""}
            </div>
            {series.map((s, i) => (
              <div key={s.name} style={{ color: s.color }}>
                {s.name}: {formatNumber(hovered.values[i] ?? 0)}
              </div>
            ))}
          </Tooltip>
        )}
      </div>
      <Legend items={series.map((s) => ({ label: s.name, color: s.color, kind: "bar" as const }))} />
    </div>
  );
}

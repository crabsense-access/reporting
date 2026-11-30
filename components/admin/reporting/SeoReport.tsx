"use client";

// Reporte mensual de SEO (página "SEO" del informe), con datos de Google Search Console (búsqueda
// web) de la propiedad elegida en el Admin. Datos del mes desde /api/clients/[id]/seo-report (ver
// lib/gsc/seoReport.ts, donde se calculan todos los totales y rankings).
//
// Estructura acordada con Martín (no entra en el Resumen general):
//   1. Resumen del mes: clics, impresiones, CTR y posición media vs. mes anterior.
//   2. Evolución: por día del mes y últimos 13 meses.
//   3. Keywords: marca vs. sin marca (impresiones y clics, evolución, top keywords de cada una).
//   4. Páginas: por tipo de página (home / blog / resto) y las páginas con más impresiones.
//   5. Blog (sólo si el cliente tiene blog configurado).
//   6. Dispositivo y país.
//   7. Oportunidades (las ve también el cliente).
// Sin bloque de Recomendaciones (a pedido de Martín).

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { eachDayOfInterval, format, parseISO } from "date-fns";
import { es } from "date-fns/locale";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { BlockTitle } from "@/components/admin/reporting/BlockTitle";
import { ChartInsightPanel } from "@/components/admin/reporting/ChartInsightPanel";
import { SeoComboChart, SeoStackedBars } from "@/components/admin/reporting/SeoCharts";
import { formatDecimal, formatNumber, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ReportBlockKey } from "@/lib/reporting/blockTitles";
import type { SeoBreakdownRow, SeoRankRow, SeoReport as SeoReportData, SeoTotals } from "@/lib/gsc/seoReport";

const CLICKS_COLOR = "#2563eb"; // blue-600
const IMPRESSIONS_COLOR = "#9333ea"; // purple-600
const BRAND_COLOR = "#f59e0b"; // amber-500
const NON_BRAND_COLOR = "#16a34a"; // green-600
const ACCENT = "hsl(var(--primary))";

// ─────────────────────────────── Formato ───────────────────────────────

const fmtInt = (v: number) => formatNumber(v);
const fmtPct = (v: number) => formatPercent(v);
const fmtPos = (v: number | null | undefined) => (v == null ? "s/d" : formatDecimal(v, 1));
const change = (cur: number, prev: number) => (prev > 0 ? (cur - prev) / prev : null);
const signed = (v: number, text: string) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${text}`;
const fmtChange = (cur: number, prev: number) => {
  const c = change(cur, prev);
  if (c === null) return cur > 0 ? "nuevo" : "s/d";
  return signed(c, formatPercent(Math.abs(c)));
};
const monthLabel = (month: string, withYear = true) => {
  const label = format(parseISO(`${month}-01`), withYear ? "MMM yy" : "MMMM yyyy", { locale: es });
  return label.charAt(0).toUpperCase() + label.slice(1);
};

/** URL → path legible (sin dominio, decodificado). */
function urlPath(url: string): string {
  try {
    const u = new URL(url);
    const path = decodeURIComponent(u.pathname + u.search);
    return path || "/";
  } catch {
    return url;
  }
}

// ─────────────────────────────── Piezas comunes ───────────────────────────────

type DeltaKind = "pct" | "pp" | "pos" | "abs";

/** Variación coloreada. "pos": la posición baja = mejora. "pp": puntos porcentuales (CTR). */
function Delta({ cur, prev, kind, className }: { cur: number | null; prev: number | null | undefined; kind: DeltaKind; className?: string }) {
  if (cur == null || prev == null) return <span className={cn("text-muted-foreground", className)}>s/d</span>;
  let text: string;
  let good: boolean | null;
  if (kind === "pct") {
    const c = change(cur, prev);
    if (c === null) {
      text = cur > 0 ? "nuevo" : "s/d";
      good = cur > 0 ? true : null;
    } else {
      text = Math.abs(c) < 0.0005 ? "sin cambios" : signed(c, formatPercent(Math.abs(c)));
      good = Math.abs(c) < 0.0005 ? null : c > 0;
    }
  } else if (kind === "pp") {
    const d = (cur - prev) * 100;
    text = Math.abs(d) < 0.05 ? "sin cambios" : `${signed(d, formatDecimal(Math.abs(d), 1))} pp`;
    good = Math.abs(d) < 0.05 ? null : d > 0;
  } else if (kind === "pos") {
    const d = cur - prev;
    text = Math.abs(d) < 0.05 ? "sin cambios" : `${d < 0 ? "↑" : "↓"} ${formatDecimal(Math.abs(d), 1)} lugares`;
    good = Math.abs(d) < 0.05 ? null : d < 0;
  } else {
    const d = cur - prev;
    text = d === 0 ? "=" : signed(d, formatNumber(Math.abs(d)));
    good = d === 0 ? null : d > 0;
  }
  return (
    <span
      className={cn(
        "font-medium tabular-nums",
        good === null ? "text-muted-foreground" : good ? "text-emerald-600" : "text-red-600",
        className
      )}
    >
      {text}
    </span>
  );
}

function Block({ block, children, title }: { block: ReportBlockKey; children: ReactNode; title?: string }) {
  return (
    <Card data-report-block>
      <CardHeader className="pb-2">
        <BlockTitle block={block} title={title} />
      </CardHeader>
      <CardContent className="flex flex-col gap-6">{children}</CardContent>
    </Card>
  );
}

function SubTitle({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-base font-bold text-foreground">{children}</span>
      {note && <span className="text-xs text-muted-foreground">{note}</span>}
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

// Origen principal del sitio (protocolo + host con más impresiones). Las propiedades de dominio de
// Search Console (sc-domain:) juntan http/https, www y subdominios: sin marcarlos, la home de cada
// uno se ve como "/" repetida. Las URLs de otro origen llevan una etiqueta (ej. "viajero", "http").
const MainOriginContext = createContext<string | null>(null);

function mainOriginOf(report: SeoReportData): string | null {
  const byOrigin = new Map<string, number>();
  for (const r of report.pages.top) {
    try {
      const origin = new URL(r.key).origin;
      byOrigin.set(origin, (byOrigin.get(origin) ?? 0) + r.impressions);
    } catch {
      /* URL inválida: se ignora */
    }
  }
  return [...byOrigin.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** Etiqueta del origen de una URL cuando no es el principal: subdominio y/o "http". */
function originTag(url: string, mainOrigin: string | null): string | null {
  if (!mainOrigin) return null;
  try {
    const u = new URL(url);
    const main = new URL(mainOrigin);
    if (u.origin === main.origin) return null;
    const parts: string[] = [];
    if (u.protocol !== main.protocol) parts.push(u.protocol.replace(":", ""));
    if (u.host !== main.host) {
      const root = main.host.replace(/^www\./, "");
      parts.push(u.host === root ? "sin www" : u.host.endsWith(`.${root}`) ? u.host.slice(0, -root.length - 1) : u.host);
    }
    return parts.join(" · ") || null;
  } catch {
    return null;
  }
}

function UrlCell({ url }: { url: string }) {
  const tag = originTag(url, useContext(MainOriginContext));
  return (
    <a href={url} target="_blank" rel="noreferrer" title={url} className="flex max-w-[420px] items-center gap-2 text-foreground hover:underline">
      {tag && (
        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground no-underline">{tag}</span>
      )}
      <span className="truncate">{urlPath(url)}</span>
    </a>
  );
}

interface Column<T> {
  header: string;
  align?: "left" | "right";
  render: (row: T) => ReactNode;
  className?: string;
}

function DataTable<T>({ columns, rows, empty = "Sin datos este mes." }: { columns: Column<T>[]; rows: T[]; empty?: string }) {
  if (rows.length === 0) return <Note>{empty}</Note>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-xs text-muted-foreground">
            {columns.map((c) => (
              <th key={c.header} className={cn("whitespace-nowrap px-2 py-2 font-semibold", c.align === "right" ? "text-right" : "text-left")}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-border/60 last:border-0">
              {columns.map((c) => (
                <td
                  key={c.header}
                  className={cn("px-2 py-2 align-top", c.align === "right" ? "whitespace-nowrap text-right tabular-nums" : "text-left", c.className)}
                >
                  {c.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Columnas estándar de un ranking (keyword o página). */
function rankColumns(keyHeader: string, isUrl: boolean): Column<SeoRankRow>[] {
  return [
    { header: keyHeader, render: (r) => (isUrl ? <UrlCell url={r.key} /> : <span className="break-words">{r.key}</span>) },
    { header: "Clics", align: "right", render: (r) => fmtInt(r.clicks) },
    { header: "vs. mes ant.", align: "right", render: (r) => <Delta cur={r.clicks} prev={r.prevClicks} kind="abs" /> },
    { header: "Impresiones", align: "right", render: (r) => fmtInt(r.impressions) },
    { header: "CTR", align: "right", render: (r) => fmtPct(r.ctr) },
    { header: "Posición", align: "right", render: (r) => fmtPos(r.position) },
  ];
}

function Insight({ chart, metrics, report, clientId }: { chart: string; metrics: unknown; report: SeoReportData; clientId: string }) {
  return (
    <ChartInsightPanel
      chart={chart}
      metrics={metrics}
      accentColor={ACCENT}
      variant="card"
      bordered={false}
      monthIsComplete={!report.isCurrentMonth}
      clientId={clientId}
    />
  );
}

const totalsForAi = (t: SeoTotals) => ({
  clics: fmtInt(t.clicks),
  impresiones: fmtInt(t.impressions),
  ctr: fmtPct(t.ctr),
  posicionMedia: fmtPos(t.position),
});
const rankForAi = (rows: SeoRankRow[], isUrl = false) =>
  rows.map((r) => ({
    [isUrl ? "pagina" : "keyword"]: isUrl ? r.key.replace(/^https:\/\//, "") : r.key,
    clics: r.clicks,
    clicsMesAnterior: r.prevClicks,
    impresiones: r.impressions,
    ctr: fmtPct(r.ctr),
    posicion: fmtPos(r.position),
  }));

// ─────────────────────────────── Reporte ───────────────────────────────

export function SeoReport({ clientId, month }: { clientId: string; month: string }) {
  const [report, setReport] = useState<SeoReportData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setReport(null);
    setError(null);
    fetch(`/api/clients/${clientId}/seo-report?month=${month}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "No se pudieron cargar los datos de Search Console.");
        return body as SeoReportData;
      })
      .then((body) => !cancelled && setReport(body))
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [clientId, month]);

  if (error) {
    return (
      <Block block="seoResumen">
        <p className="text-sm text-destructive">{error}</p>
      </Block>
    );
  }
  if (!report) {
    return (
      <Block block="seoResumen">
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="h-28 animate-pulse rounded-lg bg-muted" />
          ))}
        </div>
        <Note>Cargando datos de Search Console…</Note>
      </Block>
    );
  }

  return (
    <MainOriginContext.Provider value={mainOriginOf(report)}>
      <SummaryBlock report={report} />
      <EvolutionBlock report={report} />
      <KeywordsBlock report={report} clientId={clientId} />
      <PagesBlock report={report} clientId={clientId} />
      {report.blog && <BlogBlock report={report} />}
      <DeviceCountryBlock report={report} />
      <OpportunitiesBlock report={report} clientId={clientId} />
    </MainOriginContext.Provider>
  );
}

// ─────────────────────────────── 1. Resumen del mes ───────────────────────────────

function KpiCard({
  label,
  value,
  cur,
  prev,
  kind,
  note,
}: {
  label: string;
  value: string;
  cur: number | null;
  prev: number | null;
  kind: DeltaKind;
  note?: string;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-4">
      <span className="text-sm font-bold text-muted-foreground">{label}</span>
      <span className="text-3xl font-semibold leading-none text-foreground">{value}</span>
      <span className="flex justify-between gap-2 text-xs">
        <span className="text-muted-foreground">vs. mes anterior</span>
        <Delta cur={cur} prev={prev} kind={kind} />
      </span>
      {note && <span className="text-xs text-muted-foreground">{note}</span>}
    </div>
  );
}

// Sin comparación anual, leyenda ni insight de IA (a pedido de Martín): sólo las 4 tarjetas vs. mes anterior.
function SummaryBlock({ report }: { report: SeoReportData }) {
  const { current: c, previous: p } = report.totals;
  return (
    <Block block="seoResumen">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Clics" value={fmtInt(c.clicks)} cur={c.clicks} prev={p.clicks} kind="pct" />
        <KpiCard label="Impresiones" value={fmtInt(c.impressions)} cur={c.impressions} prev={p.impressions} kind="pct" />
        <KpiCard label="CTR" value={fmtPct(c.ctr)} cur={c.ctr} prev={p.ctr} kind="pp" note="Clics / impresiones" />
        <KpiCard
          label="Posición media"
          value={fmtPos(c.position)}
          cur={c.position}
          prev={p.position}
          kind="pos"
          note="Promedio ponderado por impresiones (más bajo es mejor)"
        />
      </div>
    </Block>
  );
}

// ─────────────────────────────── 2. Evolución ───────────────────────────────

function EvolutionBlock({ report }: { report: SeoReportData }) {
  const daily = useMemo(() => {
    const byDate = new Map(report.daily.map((d) => [d.date, d]));
    return eachDayOfInterval({ start: parseISO(report.from), end: parseISO(report.to) }).map((d) => {
      const date = format(d, "yyyy-MM-dd");
      const row = byDate.get(date);
      return {
        label: format(d, "d"),
        tooltip: format(d, "EEEE d 'de' MMMM", { locale: es }),
        bar: row?.clicks ?? 0,
        line: row?.impressions ?? 0,
      };
    });
  }, [report]);
  const monthly = report.monthly.map((m) => ({
    label: monthLabel(m.month),
    tooltip: monthLabel(m.month, false),
    bar: m.clicks,
    line: m.impressions,
    partial: m.partial,
  }));

  return (
    <Block block="seoEvolucion">
      <div className="flex flex-col gap-2">
        <SubTitle>Por día del mes</SubTitle>
        <SeoComboChart points={daily} barName="Clics" lineName="Impresiones" barColor={CLICKS_COLOR} lineColor={IMPRESSIONS_COLOR} labelEvery={daily.length > 20 ? 2 : 1} />
      </div>
      <div className="flex flex-col gap-2">
        <SubTitle note={report.isCurrentMonth ? "El mes en curso se muestra más claro porque todavía está incompleto." : undefined}>
          Últimos 13 meses
        </SubTitle>
        <SeoComboChart points={monthly} barName="Clics" lineName="Impresiones" barColor={CLICKS_COLOR} lineColor={IMPRESSIONS_COLOR} />
      </div>
    </Block>
  );
}

// ─────────────────────────────── 3. Keywords (marca vs. sin marca) ───────────────────────────────
//
// A pedido de Martín, el bloque gira alrededor de la división marca / sin marca (antes era un bloque
// aparte): tabla de impresiones y clics que suma el total del mes (con la fila de búsquedas que
// Google no detalla), evolución mensual con selector Clics / Impresiones y keywords principales en
// dos pestañas. Sin rangos de posición ni "las que más ganaron / perdieron".

const UNDETAILED_COLOR = "#cbd5e1"; // slate-300

interface BrandRow {
  label: string;
  color: string | null;
  impressions: number;
  clicks: number;
  ctr: number | null;
  position: number | null;
  prevClicks: number;
  bold?: boolean;
}

/** Columnas de las keywords del bloque Keywords: ordenadas por impresiones, así que van primero. */
const keywordColumns: Column<SeoRankRow>[] = [
  { header: "Keyword", render: (r) => <span className="break-words">{r.key}</span> },
  { header: "Impresiones", align: "right", render: (r) => fmtInt(r.impressions) },
  { header: "Clics", align: "right", render: (r) => fmtInt(r.clicks) },
  { header: "Clics vs. mes ant.", align: "right", render: (r) => <Delta cur={r.clicks} prev={r.prevClicks} kind="abs" /> },
  { header: "CTR", align: "right", render: (r) => fmtPct(r.ctr) },
  { header: "Posición", align: "right", render: (r) => fmtPos(r.position) },
];

function KeywordsBlock({ report, clientId }: { report: SeoReportData; clientId: string }) {
  const q = report.queries;
  const brand = report.brand;
  const [metric, setMetric] = useState<"clicks" | "impressions">("clicks");
  const [tab, setTab] = useState<"nonBrand" | "brand">("nonBrand");

  const rows = useMemo<BrandRow[] | null>(() => {
    if (!brand) return null;
    const { current: t, previous: tp } = report.totals;
    const b = brand.current.brand;
    const n = brand.current.nonBrand;
    const bp = brand.previous.brand;
    const np = brand.previous.nonBrand;
    return [
      { label: "Marca", color: BRAND_COLOR, impressions: b.impressions, clicks: b.clicks, ctr: b.ctr, position: b.position, prevClicks: bp.clicks },
      { label: "Sin marca", color: NON_BRAND_COLOR, impressions: n.impressions, clicks: n.clicks, ctr: n.ctr, position: n.position, prevClicks: np.clicks },
      {
        label: "No detalladas por Google",
        color: UNDETAILED_COLOR,
        impressions: Math.max(0, t.impressions - b.impressions - n.impressions),
        clicks: Math.max(0, t.clicks - b.clicks - n.clicks),
        ctr: null,
        position: null,
        prevClicks: Math.max(0, tp.clicks - bp.clicks - np.clicks),
      },
      { label: "Total", color: null, impressions: t.impressions, clicks: t.clicks, ctr: t.ctr, position: t.position, prevClicks: tp.clicks, bold: true },
    ];
  }, [brand, report.totals]);

  const total = report.totals.current;
  const share = (v: number, of: number) => (of > 0 ? fmtPct(v / of) : "s/d");

  const monthlyTotals = useMemo(() => new Map(report.monthly.map((m) => [m.month, m])), [report.monthly]);
  const points = (brand?.monthly ?? []).map((m) => {
    const tot = monthlyTotals.get(m.month);
    const [bv, nv, tv] =
      metric === "clicks"
        ? [m.brandClicks, m.nonBrandClicks, tot?.clicks ?? 0]
        : [m.brandImpressions, m.nonBrandImpressions, tot?.impressions ?? 0];
    return {
      label: monthLabel(m.month),
      tooltip: monthLabel(m.month, false),
      values: [bv, nv, Math.max(0, tv - bv - nv)],
      partial: m.partial,
    };
  });

  const metrics = useMemo(() => {
    if (!rows) {
      return { sinRegexDeMarca: true, keywordsConMasImpresiones: rankForAi(q.top.slice(0, 10)) };
    }
    return {
      mesEnCurso: report.isCurrentMonth,
      division: rows.map((r) => ({
        tipo: r.label,
        impresiones: fmtInt(r.impressions),
        porcentajeImpresiones: share(r.impressions, total.impressions),
        clics: fmtInt(r.clicks),
        porcentajeClics: share(r.clicks, total.clicks),
        ctr: r.ctr === null ? null : fmtPct(r.ctr),
        posicion: r.position === null ? null : fmtPos(r.position),
        variacionClicsVsMesAnterior: fmtChange(r.clicks, r.prevClicks),
      })),
      evolucionMensual: (brand?.monthly ?? []).map((m) => ({
        mes: m.month,
        parcial: m.partial,
        clicsMarca: m.brandClicks,
        clicsSinMarca: m.nonBrandClicks,
        impresionesMarca: m.brandImpressions,
        impresionesSinMarca: m.nonBrandImpressions,
      })),
      keywordsSinMarcaConMasImpresiones: rankForAi(q.topNonBrand.slice(0, 8)),
      keywordsMarcaConMasImpresiones: rankForAi(q.topBrand.slice(0, 5)),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, brand, q, report.isCurrentMonth]);

  const toggle = (active: boolean) =>
    cn(
      "rounded-md px-3 py-1 text-sm font-medium transition-colors",
      active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
    );

  return (
    <Block block="seoKeywords">
      {report.brandError && <p className="text-sm text-destructive">{report.brandError}</p>}
      {!brand && !report.brandError && (
        <Note>Para separar las búsquedas de marca y sin marca, cargá el regex de marca en la configuración de Search Console del cliente.</Note>
      )}

      {rows && (
        <div className="flex flex-col gap-2">
          <SubTitle>Impresiones y clics por tipo de búsqueda</SubTitle>
          <DataTable
            rows={rows}
            columns={[
              {
                header: "Tipo de búsqueda",
                render: (r) => (
                  <span className={cn("flex items-center gap-2", r.bold ? "font-bold" : "font-medium")}>
                    {r.color && <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: r.color }} />}
                    {r.label}
                  </span>
                ),
              },
              { header: "Impresiones", align: "right", render: (r) => <span className={cn(r.bold && "font-bold")}>{fmtInt(r.impressions)}</span> },
              { header: "% impr.", align: "right", render: (r) => share(r.impressions, total.impressions) },
              { header: "Clics", align: "right", render: (r) => <span className={cn(r.bold && "font-bold")}>{fmtInt(r.clicks)}</span> },
              { header: "% clics", align: "right", render: (r) => share(r.clicks, total.clicks) },
              { header: "CTR", align: "right", render: (r) => (r.ctr === null ? "—" : fmtPct(r.ctr)) },
              { header: "Posición", align: "right", render: (r) => (r.position === null ? "—" : fmtPos(r.position)) },
              { header: "Clics vs. mes ant.", align: "right", render: (r) => <Delta cur={r.clicks} prev={r.prevClicks} kind="pct" /> },
            ]}
          />
          <Note>
            Marca: búsquedas que incluyen el nombre de la marca. Sin marca: el resto, la demanda nueva que capta el sitio. Google no detalla
            algunas búsquedas por privacidad; esa diferencia aparece como &ldquo;No detalladas por Google&rdquo; para que la tabla sume el total
            del mes.
          </Note>
        </div>
      )}

      {rows && points.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SubTitle>Evolución mensual</SubTitle>
            <div className="flex gap-1 rounded-lg border border-border p-1">
              <button type="button" className={toggle(metric === "clicks")} onClick={() => setMetric("clicks")}>
                Clics
              </button>
              <button type="button" className={toggle(metric === "impressions")} onClick={() => setMetric("impressions")}>
                Impresiones
              </button>
            </div>
          </div>
          <SeoStackedBars
            points={points}
            series={[
              { name: "Marca", color: BRAND_COLOR },
              { name: "Sin marca", color: NON_BRAND_COLOR },
              { name: "No detalladas", color: UNDETAILED_COLOR },
            ]}
          />
        </div>
      )}

      <div className="flex flex-col gap-2">
        {rows ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SubTitle>Keywords con más impresiones</SubTitle>
            <div className="flex gap-1 rounded-lg border border-border p-1">
              <button type="button" className={toggle(tab === "nonBrand")} onClick={() => setTab("nonBrand")}>
                Sin marca
              </button>
              <button type="button" className={toggle(tab === "brand")} onClick={() => setTab("brand")}>
                Marca
              </button>
            </div>
          </div>
        ) : (
          <SubTitle>Keywords con más impresiones</SubTitle>
        )}
        <DataTable
          rows={rows ? (tab === "brand" ? q.topBrand : q.topNonBrand) : q.top}
          columns={keywordColumns}
          empty={tab === "brand" ? "No hubo búsquedas de marca con impresiones este mes." : "Sin datos este mes."}
        />
      </div>

      <Insight chart="seo-keywords" metrics={metrics} report={report} clientId={clientId} />
    </Block>
  );
}

// ─────────────────────────────── 5. Páginas ───────────────────────────────

/** Páginas con más impresiones: las impresiones van primero (a pedido de Martín). */
const pageColumns: Column<SeoRankRow>[] = [
  { header: "Página", render: (r) => <UrlCell url={r.key} /> },
  { header: "Impresiones", align: "right", render: (r) => fmtInt(r.impressions) },
  { header: "Impr. vs. mes ant.", align: "right", render: (r) => <Delta cur={r.impressions} prev={r.prevImpressions} kind="pct" /> },
  { header: "Clics", align: "right", render: (r) => fmtInt(r.clicks) },
  { header: "CTR", align: "right", render: (r) => fmtPct(r.ctr) },
  { header: "Posición", align: "right", render: (r) => fmtPos(r.position) },
];

function PagesBlock({ report, clientId }: { report: SeoReportData; clientId: string }) {
  const pg = report.pages;
  const segmentTotal = pg.segments.reduce((s, x) => s + x.clicks, 0);
  const metrics = useMemo(
    () => ({
      porTipoDePagina: pg.segments.map((s) => ({
        tipo: s.label,
        clics: s.clicks,
        clicsMesAnterior: s.prevClicks,
        variacion: fmtChange(s.clicks, s.prevClicks),
      })),
      paginasConMasImpresiones: rankForAi(pg.top.slice(0, 10), true),
    }),
    [pg]
  );

  return (
    <Block block="seoPaginas">
      <div className="flex flex-col gap-2">
        <SubTitle>Por tipo de página</SubTitle>
        <DataTable
          rows={pg.segments}
          columns={[
            { header: "Tipo de página", render: (s) => <span className="font-medium">{s.label}</span> },
            { header: "Clics", align: "right", render: (s) => fmtInt(s.clicks) },
            { header: "vs. mes ant.", align: "right", render: (s) => <Delta cur={s.clicks} prev={s.prevClicks} kind="pct" /> },
            { header: "% de los clics", align: "right", render: (s) => (segmentTotal > 0 ? fmtPct(s.clicks / segmentTotal) : "s/d") },
            { header: "Impresiones", align: "right", render: (s) => fmtInt(s.impressions) },
          ]}
        />
      </div>
      <div className="flex flex-col gap-2">
        <SubTitle>Páginas con más impresiones</SubTitle>
        <DataTable rows={pg.top} columns={pageColumns} />
      </div>
      <Insight chart="seo-pages" metrics={metrics} report={report} clientId={clientId} />
    </Block>
  );
}

// ─────────────────────────────── 6. Blog ───────────────────────────────

// Las impresiones mandan en este bloque (a pedido de Martín): van primero en las tarjetas y en la
// tabla, y las notas se ordenan por impresiones.
const blogPostColumns: Column<SeoRankRow>[] = [
  { header: "Nota", render: (r) => <UrlCell url={r.key} /> },
  { header: "Impresiones", align: "right", render: (r) => fmtInt(r.impressions) },
  { header: "Impr. vs. mes ant.", align: "right", render: (r) => <Delta cur={r.impressions} prev={r.prevImpressions} kind="pct" /> },
  { header: "Clics", align: "right", render: (r) => fmtInt(r.clicks) },
  { header: "CTR", align: "right", render: (r) => fmtPct(r.ctr) },
  { header: "Posición", align: "right", render: (r) => fmtPos(r.position) },
];

function BlogBlock({ report }: { report: SeoReportData }) {
  const blog = report.blog!;
  // Mismo universo que el blog (impresiones por página), para que el porcentaje sea comparable.
  const siteImpressions = report.pages.segments.reduce((sum, seg) => sum + seg.impressions, 0);
  const share = blog.sameProperty && siteImpressions > 0 ? blog.current.impressions / siteImpressions : null;
  return (
    <Block block="seoBlog">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="flex flex-col gap-1 rounded-lg border border-border p-4">
          <span className="text-sm font-bold text-muted-foreground">Impresiones del blog</span>
          <span className="text-3xl font-semibold text-foreground">{fmtInt(blog.current.impressions)}</span>
          <span className="text-xs">
            <Delta cur={blog.current.impressions} prev={blog.previous.impressions} kind="pct" />{" "}
            <span className="text-muted-foreground">vs. mes anterior</span>
          </span>
        </div>
        <div className="flex flex-col gap-1 rounded-lg border border-border p-4">
          <span className="text-sm font-bold text-muted-foreground">{share === null ? "Posición media del blog" : "Peso en las impresiones del sitio"}</span>
          <span className="text-3xl font-semibold text-foreground">{share === null ? fmtPos(blog.current.position) : fmtPct(share)}</span>
          <span className="text-xs text-muted-foreground">
            {share === null ? "Promedio ponderado por impresiones" : "Impresiones del blog / impresiones de todas las páginas"}
          </span>
        </div>
        <div className="flex flex-col gap-1 rounded-lg border border-border p-4">
          <span className="text-sm font-bold text-muted-foreground">Clics del blog</span>
          <span className="text-3xl font-semibold text-foreground">{fmtInt(blog.current.clicks)}</span>
          <span className="text-xs">
            <Delta cur={blog.current.clicks} prev={blog.previous.clicks} kind="pct" /> <span className="text-muted-foreground">vs. mes anterior</span>
          </span>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <SubTitle>Notas con más impresiones</SubTitle>
        <DataTable rows={blog.topPosts} columns={blogPostColumns} empty="Ninguna nota del blog tuvo impresiones este mes." />
      </div>
    </Block>
  );
}

// ─────────────────────────────── 7. Dispositivo y país ───────────────────────────────

function BreakdownTable({ rows, header, total }: { rows: SeoBreakdownRow[]; header: string; total: number }) {
  return (
    <DataTable
      rows={rows}
      columns={[
        { header, render: (r) => <span className="font-medium">{r.label}</span> },
        { header: "Clics", align: "right", render: (r) => fmtInt(r.clicks) },
        { header: "% clics", align: "right", render: (r) => (total > 0 ? fmtPct(r.clicks / total) : "s/d") },
        { header: "vs. mes ant.", align: "right", render: (r) => <Delta cur={r.clicks} prev={r.prevClicks} kind="pct" /> },
        { header: "CTR", align: "right", render: (r) => fmtPct(r.ctr) },
        { header: "Posición", align: "right", render: (r) => fmtPos(r.position) },
      ]}
    />
  );
}

function DeviceCountryBlock({ report }: { report: SeoReportData }) {
  const total = report.totals.current.clicks;
  return (
    <Block block="seoDispositivoPais">
      <div className="grid gap-6 xl:grid-cols-2">
        <div className="flex flex-col gap-2">
          <SubTitle>Por dispositivo</SubTitle>
          <BreakdownTable rows={report.devices} header="Dispositivo" total={total} />
        </div>
        <div className="flex flex-col gap-2">
          <SubTitle>Países con más clics</SubTitle>
          <BreakdownTable rows={report.countries} header="País" total={total} />
        </div>
      </div>
    </Block>
  );
}

// ─────────────────────────────── 8. Oportunidades ───────────────────────────────

function OpportunitiesBlock({ report, clientId }: { report: SeoReportData; clientId: string }) {
  const opps = report.opportunities;
  const metrics = useMemo(
    () => ({
      criterio:
        "Keywords sin marca, posición media entre 4 y 15, con impresiones relevantes y CTR por debajo del esperable para su posición",
      oportunidades: opps.slice(0, 10).map((o) => ({
        keyword: o.query,
        pagina: o.page ? urlPath(o.page) : null,
        impresiones: o.impressions,
        clics: o.clicks,
        ctr: fmtPct(o.ctr),
        ctrEsperable: fmtPct(o.expectedCtr),
        posicion: fmtPos(o.position),
        clicsPotencialesEnTop3: o.potentialClicks,
      })),
    }),
    [opps]
  );

  return (
    <Block block="seoOportunidades">
      <Note>
        Keywords que no son de marca, que aparecen entre las posiciones 4 y 15, con muchas impresiones y un CTR por debajo de lo esperable para
        su posición. Son las mejoras con más potencial: si el CTR es bajo, conviene trabajar el título y la descripción que muestra Google; si
        la posición es baja, reforzar el contenido de la página.
      </Note>
      <DataTable
        rows={opps}
        empty="Este mes no hay keywords que cumplan los criterios."
        columns={[
          { header: "Keyword", render: (o) => <span className="break-words">{o.query}</span> },
          { header: "Página", render: (o) => (o.page ? <UrlCell url={o.page} /> : <span className="text-muted-foreground">s/d</span>) },
          { header: "Impresiones", align: "right", render: (o) => fmtInt(o.impressions) },
          { header: "Clics", align: "right", render: (o) => fmtInt(o.clicks) },
          {
            header: "CTR (esperable)",
            align: "right",
            render: (o) => (
              <span>
                {fmtPct(o.ctr)} <span className="text-muted-foreground">({fmtPct(o.expectedCtr)})</span>
              </span>
            ),
          },
          { header: "Posición", align: "right", render: (o) => fmtPos(o.position) },
          {
            header: "Clics potenciales",
            align: "right",
            render: (o) => <span className="font-semibold text-emerald-600">+{fmtInt(o.potentialClicks)}</span>,
          },
        ]}
      />
      {opps.length > 0 && (
        <Note>
          Clics potenciales: estimación de los clics extra por mes si la keyword llegara al top 3 (CTR de referencia del 11%). El CTR esperable
          sale de curvas de CTR públicas por posición y es orientativo.
        </Note>
      )}
      {opps.length > 0 && <Insight chart="seo-opportunities" metrics={metrics} report={report} clientId={clientId} />}
    </Block>
  );
}

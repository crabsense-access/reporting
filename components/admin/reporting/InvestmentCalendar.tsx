"use client";

// Calendario de inversión del mes en curso: resumen del mes (inversión vs.
// presupuesto, leads y CPL totales y por tipo de campaña, resumen ejecutivo
// generado con datos ya calculados), los dos gráficos de tendencia diaria
// (InvestmentTrendChart, LeadsByTypeTrendChart), el análisis de campañas
// individuales (CampaignAnalysis: ranking + hallazgo de mejor y peor
// campaña del mes), el análisis de ubicaciones (PlacementAnalysis) y, por
// último, el desglose demográfico por género y edad, filtrable por tipo de
// campaña (AudienceAnalysis — ver esos componentes).
//
// Los leads se distinguen por tipo de campaña — Iniciaron chat, Formulario
// Landing y Formulario Meta —, con su propio desglose de cantidad, % y CPL
// en el resumen del mes (2 gráficos de columnas) y en el análisis de
// campañas (cada tipo se abre en 2 campañas individuales).
//
// DATOS REALES (resumen del mes + las 2 tendencias diarias): se piden acá,
// una sola vez, a /api/clients/[id]/investment-calendar (ver
// lib/reporting/metaInvestmentData.ts para el mapeo de "tipo" a partir de
// los Objetivos configurados en Meta Ads) y se pasan hacia abajo a
// InvestmentTrendChart/LeadsByTypeTrendChart — así no hacen 2 fetches más.
//
// El combo de mes (selectedMonth, junto al título) filtra qué mes se pide: por defecto el mes en
// curso, pero se puede elegir cualquiera de los últimos 12 (incluido el actual) para revisar
// meses anteriores — por ejemplo, para chequear si los Objetivos configurados generaron eventos
// en un mes donde en el actual no se ven. Cada cambio de mes dispara un fetch nuevo a la misma
// ruta con ?month=yyyy-MM (ver resolveMonthStart en esa ruta). El "today" que usan
// InvestmentTrendChart/LeadsByTypeTrendChart para resaltar "el día de hoy" en el eje X sigue
// siendo el día real — no el mes elegido —, así que ese resaltado simplemente no aparece cuando
// se está mirando un mes que no es el actual.
//
// CampaignAnalysis ya usa datos reales (campaignRanking + days[].byAd).
// PlacementAnalysis y AudienceAnalysis TODAVÍA usan datos
// de prueba (ver lib/reporting/mockInvestmentCalendar.ts): sólo reciben los
// totales del mes ya calculados acá (monthLeadsByType/monthSpendByType/
// monthLeads/monthTotal, ya reales), y siguen repartiéndolos con sus
// proporciones mock internas hasta que se conecten en una próxima pasada.

import { useEffect, useMemo, useState } from "react";
import { format, parseISO } from "date-fns";
import { es } from "date-fns/locale";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { BlockTitle } from "@/components/admin/reporting/BlockTitle";
import { cn } from "@/lib/utils";
import { formatCurrency, formatNumber, formatPercent, formatCost } from "@/lib/format";
import { LEAD_TYPE_COLOR, LEAD_TYPES, objectiveColor, type LeadType } from "@/lib/reporting/mockInvestmentCalendar";
import { isPixelCustomEvent, resolveResultLabel } from "@/lib/reporting/metaResultLabels";
import { FIRST_CLIENT_VISIBLE_MONTH, isMonthFromStart, recentMonthOptions } from "@/lib/reporting/reportWindow";
import { AudienceAnalysis } from "@/components/admin/reporting/AudienceAnalysis";
import { VideoRetentionChart } from "@/components/admin/reporting/VideoRetentionChart";
import { RegionAnalysis } from "@/components/admin/reporting/RegionAnalysis";
import { HourlyPerformanceChart } from "@/components/admin/reporting/HourlyPerformanceChart";
import { WeekdayPerformanceChart } from "@/components/admin/reporting/WeekdayPerformanceChart";
import { SheetChart } from "@/components/admin/reporting/SheetChart";
import { RecommendationsPanel } from "@/components/admin/reporting/RecommendationsPanel";
import { CampaignAnalysis } from "@/components/admin/reporting/CampaignAnalysis";
import { PlacementAnalysis } from "@/components/admin/reporting/PlacementAnalysis";
import { InvestmentBlock } from "@/components/admin/reporting/InvestmentBlock";
import { InvestmentTrendChart } from "@/components/admin/reporting/InvestmentTrendChart";
import { ChartInsightPanel } from "@/components/admin/reporting/ChartInsightPanel";
import { EcommercePerformanceTable } from "@/components/admin/reporting/EcommercePerformanceTable";
import { LeadsByTypeTrendChart } from "@/components/admin/reporting/LeadsByTypeTrendChart";

const ZERO_BY_TYPE: Record<LeadType, number> = LEAD_TYPES.reduce(
  (acc, type) => ({ ...acc, [type]: 0 }),
  {} as Record<LeadType, number>
);

interface DailyAdBreakdownEntry {
  campaignId: string;
  spend: number;
  objectiveLeads: number[];
  objectiveSpend: number[];
  /** Ver comentario de DailyRealTotals más abajo — a pedido de Martín, para la tabla de
   *  WeekdayPerformanceChart.tsx (mismo criterio que RegionSegmentTotals). */
  reach: number;
  impressions: number;
  totalClicks: number;
}

export interface DailyRealTotals {
  date: string; // yyyy-MM-dd
  spend: number;
  leadsByType: Record<LeadType, number>;
  spendByType: Record<LeadType, number>;
  objectiveLeads: number[];
  objectiveSpend: number[];
  /** Interacciones (post_engagement) y Clics en el enlace (link_click) de TODAS las filas del día, matcheen o no algún Objetivo — ver lib/reporting/metaInvestmentData.ts. */
  interactions: number;
  clicks: number;
  /** Mismo desglose que objectiveLeads/objectiveSpend, para cuando se selecciona un tipo de Resultado puntual (ver bloque "Performance de Resultados"). */
  objectiveInteractions: number[];
  objectiveClicks: number[];
  /** Compras y facturación del día (toda la cuenta) — bloque Ecommerce. Opcional por cache vieja. */
  purchases?: number;
  purchaseValue?: number;
  /** Alcance/impresiones/clics TOTALES de este día (el campo "clicks" de Meta, distinto del
   *  "clicks" de arriba que son sólo los del enlace/link_click) — no varían por Tipo de Resultado,
   *  sólo por Campaña/Anuncio (ver byAd) — ver lib/reporting/metaInvestmentData.ts. */
  reach: number;
  impressions: number;
  totalClicks: number;
  /** Desglose de este día por anuncio — ver lib/reporting/metaInvestmentData.ts. Usado por los combos de Campaña/Anuncio de los gráficos con filtro. */
  byAd: Record<string, DailyAdBreakdownEntry>;
}

interface DetectedActionType {
  actionType: string;
  count: number;
}

interface AdBreakdownEntry {
  campaignId: string;
  spend: number;
  objectiveLeads: number[];
  objectiveSpend: number[];
}

interface AudienceAdBreakdownEntry extends AdBreakdownEntry {
  /** Ver comentario de AudienceSegmentTotals más abajo — a pedido de Martín, para los recuadros de
   *  AudienceAnalysis.tsx (mismo criterio que RegionSegmentTotals, sin clicks). */
  reach: number;
  impressions: number;
}

interface AudienceSegmentTotals {
  gender: "mujeres" | "hombres";
  ageRange: string;
  objectiveLeads: number[];
  objectiveSpend: number[];
  /** Alcance/impresiones totales del segmento — no varían por Tipo de Resultado, sólo por
   *  Campaña/Anuncio (ver byAd) — ver lib/reporting/metaInvestmentData.ts. */
  reach: number;
  impressions: number;
  byAd: Record<string, AudienceAdBreakdownEntry>;
}

interface RegionAdBreakdownEntry extends AdBreakdownEntry {
  /** Ver comentario de RegionSegmentTotals más abajo — a pedido de Martín, para la tabla de
   *  RegionAnalysis.tsx. Ningún otro segmento tiene estos 3 campos todavía. */
  reach: number;
  impressions: number;
  clicks: number;
}

interface RegionSegmentTotals {
  region: string;
  objectiveLeads: number[];
  objectiveSpend: number[];
  /** Alcance/impresiones/clics totales de la región — no varían por Tipo de Resultado, sólo por
   *  Campaña/Anuncio (ver byAd) — ver lib/reporting/metaInvestmentData.ts. */
  reach: number;
  impressions: number;
  clicks: number;
  byAd: Record<string, RegionAdBreakdownEntry>;
}

interface PlacementSegmentTotals {
  placement: string;
  objectiveLeads: number[];
  objectiveSpend: number[];
  byAd: Record<string, AdBreakdownEntry>;
}

interface HourlyAdBreakdownEntry extends AdBreakdownEntry {
  /** Ver comentario de HourlyTotals más abajo — a pedido de Martín, para la tabla de franjas
   *  horarias de HourlyPerformanceChart.tsx (mismo criterio que RegionSegmentTotals). */
  reach: number;
  impressions: number;
  clicks: number;
}

interface HourlyTotals {
  hour: number;
  spend: number;
  objectiveLeads: number[];
  objectiveSpend: number[];
  /** Alcance/impresiones/clics totales de esta hora — no varían por Tipo de Resultado, sólo por
   *  Campaña/Anuncio (ver byAd) — ver lib/reporting/metaInvestmentData.ts. */
  reach: number;
  impressions: number;
  clicks: number;
  byAd: Record<string, HourlyAdBreakdownEntry>;
}

interface VideoRetentionByAge {
  ageRange: string;
  videoPlays: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
  p100: number;
  byAd: Record<string, { campaignId: string; videoPlays: number; p25: number; p50: number; p75: number; p95: number; p100: number }>;
}

interface InvestmentCalendarResponse {
  /** "excel" = datos de un export subido a mano: no trae ubicaciones, regiones ni horario, así que esos bloques no se muestran. */
  source?: "api" | "excel";
  currency: string;
  /** El cliente está marcado como ecommerce en el Admin (Meta Ads → "Es un ecommerce") — muestra el bloque Ecommerce. */
  isEcommerce?: boolean;
  monthlyBudget: number | null;
  typeLabels: Record<LeadType, string>;
  configuredTypeCount: number;
  objectiveLabels: string[];
  /** action_type real de Meta que matcheó cada Objetivo este mes (mismo índice que objectiveLabels),
   *  o null si no matcheó nada — ver lib/reporting/metaResultLabels.ts. */
  objectiveActionTypes: (string | null)[];
  /** Clave de cada Objetivo (mismo índice que objectiveLabels) — "pixel_custom:<evento>" para un evento personalizado del píxel. Opcional (Excel y cache vieja). */
  objectiveEvents?: string[];
  /** Alcance real y deduplicado del mes a nivel de toda la cuenta — no se puede filtrar por tipo de Resultado (ver fetchMonthlyReach en metaInvestmentData.ts). */
  monthlyReach: number;
  /** Campañas con gasto este mes, ordenadas por gasto descendente — combo de Campaña de los gráficos con filtro. */
  campaigns: { id: string; name: string }[];
  /** Todas las campañas con gasto este mes (aunque no hayan tenido Resultados) + su estado actual en Meta — ranking de CampaignAnalysis. */
  campaignRanking?: { id: string; name: string; status: "activa" | "pausada" | "archivada" | null }[];
  adsets?: { id: string; name: string; campaignId: string }[];
  /** Anuncios con gasto este mes, cada uno con el id de su campaña — combo de Anuncio, en cascada con el de Campaña. */
  ads: { id: string; name: string; campaignId: string; adsetId?: string }[];
  detectedActionTypes: DetectedActionType[];
  days: DailyRealTotals[];
  audienceSegments: AudienceSegmentTotals[];
  regionSegments: RegionSegmentTotals[];
  hourlyTotals: HourlyTotals[];
  videoRetentionByAge: VideoRetentionByAge[];
  placementSegments: PlacementSegmentTotals[];
}

function sumByType(a: Record<LeadType, number>, b: Record<LeadType, number>): Record<LeadType, number> {
  return LEAD_TYPES.reduce((acc, type) => ({ ...acc, [type]: a[type] + b[type] }), {} as Record<LeadType, number>);
}

/** Devuelve el elemento de `items` con mayor `value(item)`, o null si la lista está vacía. */
function pickMax<T>(items: readonly T[], value: (item: T) => number): T | null {
  let best: T | null = null;
  let bestValue = -Infinity;
  for (const item of items) {
    const v = value(item);
    if (v > bestValue) {
      best = item;
      bestValue = v;
    }
  }
  return best;
}

/** Devuelve el elemento de `items` con menor `value(item)`, o null si la lista está vacía. */
function pickMin<T>(items: readonly T[], value: (item: T) => number): T | null {
  return pickMax(items, (item) => -value(item));
}

export function InvestmentCalendar({
  clientId,
  initialMonth,
  showRecommendations = false,
  restrictToClientWindow = true,
  startMonth = FIRST_CLIENT_VISIBLE_MONTH,
  onMonthChange,
}: {
  clientId: string;
  /** Avisa el mes elegido en el combo (yyyy-MM) — lo usa ReportBody para que el reporte de Google Ads muestre el mismo mes. */
  onMonthChange?: (month: string) => void;
  /** Módulo "Recomendaciones" — sólo para admins (a pedido de Martín); la vista del cliente no lo muestra. */
  showRecommendations?: boolean;
  /** Sólo se pueden elegir meses desde startMonth (ver lib/reporting/reportWindow.ts); el resto queda grisado. Default true para todos. */
  restrictToClientWindow?: boolean;
  /** Mes (yyyy-MM) desde el cual se toman los datos de Meta Ads de este cliente (config start_month, elegido en el Admin). */
  startMonth?: string;
  /** Mes a mostrar al abrir (yyyy-MM) — lo usa el listado "Ver informes mensuales" del Admin. Si no está entre los últimos 12 meses, se ignora. */
  initialMonth?: string;
}) {
  const today = useMemo(() => new Date(), []);

  // Últimos 12 meses (incluido el actual), más reciente primero — o más, hasta el mes de inicio de
  // Meta Ads si es más viejo (ver recentMonthOptions). El combo no deja elegir nada más nuevo que el
  // mes en curso (la ruta igual se protege sola, ver resolveMonthStart).
  const monthOptions = useMemo(() => recentMonthOptions(startMonth, today), [startMonth, today]);

  const [selectedMonth, setSelectedMonth] = useState(() =>
    initialMonth &&
    monthOptions.some((opt) => opt.value === initialMonth) &&
    (!restrictToClientWindow || isMonthFromStart(initialMonth, startMonth))
      ? initialMonth
      : monthOptions[0]!.value
  );
  const [data, setData] = useState<InvestmentCalendarResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Tipo de Resultado seleccionado en las scorecards de "Resultados" (clickeando de nuevo la
  // misma se des-selecciona) — maneja qué muestra el bloque "Performance de Resultados" de abajo
  // (ver performanceMetrics). null = sin selección, se muestran los totales de la cuenta.
  const [selectedObjectiveIndex, setSelectedObjectiveIndex] = useState<number | null>(null);

  const selectedMonthDate = useMemo(
    () => monthOptions.find((opt) => opt.value === selectedMonth)?.date ?? monthOptions[0]!.date,
    [monthOptions, selectedMonth]
  );
  const isCurrentMonth = selectedMonth === monthOptions[0]!.value;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(`/api/clients/${clientId}/investment-calendar?month=${selectedMonth}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "No se pudieron cargar los datos de Meta Ads.");
        return body as InvestmentCalendarResponse;
      })
      .then((body) => {
        if (!cancelled) setData(body);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [clientId, selectedMonth]);

  // El tipo de Resultado seleccionado es específico del mes que se está mirando (puede no tener
  // resultados en el mes nuevo) — se limpia la selección cada vez que se cambia de mes.
  useEffect(() => {
    setSelectedObjectiveIndex(null);
  }, [selectedMonth]);

  useEffect(() => {
    onMonthChange?.(selectedMonth);
  }, [onMonthChange, selectedMonth]);

  // Totales del mes por Objetivo, TODOS los que estén cargados (no sólo los primeros 3) — ver
  // comentario en lib/reporting/metaInvestmentData.ts. Alimenta el resumen (Leads/CPL totales,
  // que ahora reflejan cualquier Objetivo nuevo que se sume en el Admin) y los gráficos "Leads por
  // tipo"/"CPL por tipo" más abajo. Sólo se muestran los que tuvieron al menos 1 lead este mes.
  const objectiveMonthTotals = useMemo(() => {
    const days = data?.days ?? [];
    const labels = data?.objectiveLabels ?? [];
    const actionTypes = data?.objectiveActionTypes ?? [];
    return labels.map((label, index) => {
      const leads = days.reduce((sum, d) => sum + (d.objectiveLeads[index] ?? 0), 0);
      const spend = days.reduce((sum, d) => sum + (d.objectiveSpend[index] ?? 0), 0);
      // Nombre real del tipo de Resultado como lo muestra Meta Ads Manager, con el label cargado
      // a mano en el Admin como fallback (ver lib/reporting/metaResultLabels.ts).
      const resolvedLabel = resolveResultLabel(actionTypes[index] ?? null, label);
      return { index, label: resolvedLabel, leads, spend, cpl: leads > 0 ? spend / leads : 0 };
    });
  }, [data]);

  const visibleObjectiveTotals = useMemo(
    () => objectiveMonthTotals.filter((o) => o.leads > 0),
    [objectiveMonthTotals]
  );

  // Tipos de Resultado que son eventos personalizados del píxel (ej. Form_enviado): Meta no
  // informa sus Resultados por hora del día ni por región, así que se ocultan en esos bloques
  // (con una nota) en vez de mostrarlos en 0 — ver findMatchedObjective en metaInvestmentData.ts.
  const breakdownHiddenObjectives = useMemo(() => {
    const events = data?.objectiveEvents ?? [];
    return visibleObjectiveTotals.filter((o) => isPixelCustomEvent(events[o.index]));
  }, [data, visibleObjectiveTotals]);
  const breakdownHiddenIndexes = useMemo(() => breakdownHiddenObjectives.map((o) => o.index), [breakdownHiddenObjectives]);
  const hourlyObjectiveOptions = useMemo(
    () =>
      visibleObjectiveTotals
        .filter((o) => !breakdownHiddenIndexes.includes(o.index))
        .map((o) => ({ index: o.index, label: o.label })),
    [visibleObjectiveTotals, breakdownHiddenIndexes]
  );
  const hourlyHiddenNote =
    breakdownHiddenObjectives.length > 0
      ? `Meta no informa por hora del día los Resultados de eventos personalizados del píxel, así que ${breakdownHiddenObjectives
          .map((o) => `"${o.label}"`)
          .join(", ")} no se incluye${breakdownHiddenObjectives.length > 1 ? "n" : ""} en este bloque (ni en su costo por resultado).`
      : undefined;

  // Por defecto queda seleccionada la PRIMERA scorecard de Resultados cada vez que llegan datos
  // (carga inicial o cambio de mes) — a pedido de Martín, así el Resumen ejecutivo y Performance de
  // Resultados arrancan mostrando un tipo puntual. Siempre hay una scorecard seleccionada: clickear
  // la que ya está seleccionada no la des-selecciona.
  useEffect(() => {
    setSelectedObjectiveIndex(visibleObjectiveTotals[0]?.index ?? null);
  }, [visibleObjectiveTotals]);

  // Datos del Resumen ejecutivo para el tipo de Resultado seleccionado (null = totales de la cuenta).
  const selectedObjectiveSummary = useMemo(() => {
    if (!data || selectedObjectiveIndex === null) return null;
    const o = objectiveMonthTotals.find((t) => t.index === selectedObjectiveIndex);
    if (!o) return null;
    const i = selectedObjectiveIndex;
    const bestResultsDay = pickMax(
      data.days.filter((d) => (d.objectiveLeads[i] ?? 0) > 0),
      (d) => d.objectiveLeads[i] ?? 0
    );
    const bestSpendDay = pickMax(
      data.days.filter((d) => (d.objectiveSpend[i] ?? 0) > 0),
      (d) => d.objectiveSpend[i] ?? 0
    );
    const activeDays = data.days.filter((d) => (d.objectiveLeads[i] ?? 0) > 0).length;
    return { ...o, bestResultsDay, bestSpendDay, activeDays };
  }, [data, selectedObjectiveIndex, objectiveMonthTotals]);

  // Para el combo de Tipo de Resultado de VideoRetentionChart: a diferencia del resto de los
  // gráficos con este combo, el desglose de video (VideoRetentionByAge.byAd) no tiene campos de
  // Objetivo propios — una reproducción de video no "es" de un tipo de Resultado (ver comentario
  // en VideoRetentionChart.tsx). Por eso acá armamos, cruzando con days[].byAd (que sí tiene
  // objectiveLeads por anuncio), qué anuncios generaron al menos 1 Resultado de cada tipo. Elegir
  // un Tipo de Resultado en ese gráfico no filtra "el video de ese tipo" (no existe tal cosa):
  // filtra a los anuncios que generaron Resultados de ese tipo, y muestra el video de esos
  // anuncios.
  const adIdsByObjectiveIndex = useMemo(() => {
    const map = new Map<number, Set<string>>();
    for (const day of data?.days ?? []) {
      for (const [adId, entry] of Object.entries(day.byAd)) {
        entry.objectiveLeads.forEach((leads, index) => {
          if (leads <= 0) return;
          if (!map.has(index)) map.set(index, new Set());
          map.get(index)!.add(adId);
        });
      }
    }
    return map;
  }, [data]);

  const totals = useMemo(() => {
    const days = data?.days ?? [];
    const monthTotal = days.reduce((sum, d) => sum + d.spend, 0);
    const monthLeadsByType = days.reduce((acc, d) => sumByType(acc, d.leadsByType), ZERO_BY_TYPE);
    const monthSpendByType = days.reduce((acc, d) => sumByType(acc, d.spendByType), ZERO_BY_TYPE);
    // Total real de leads del mes: suma TODOS los Objetivos (objectiveMonthTotals), no sólo los
    // primeros 3 (monthLeadsByType es legado, sólo para CampaignAnalysis/AudienceAnalysis más abajo).
    const monthLeads = objectiveMonthTotals.reduce((sum, o) => sum + o.leads, 0);
    return { monthTotal, monthLeads, monthLeadsByType, monthSpendByType };
  }, [data, objectiveMonthTotals]);

  const { monthTotal, monthLeads, monthLeadsByType, monthSpendByType } = totals;

  // Métricas del bloque "Performance de Resultados" (ver el JSX más abajo): sin selección, son el
  // total REAL de toda la cuenta este mes (mismo criterio que monthTotal/monthLeads arriba); con
  // un tipo de Resultado seleccionado, se recalculan sólo con las filas que atribuimos a ESE
  // Objetivo (mismo criterio de atribución que ya usan Leads/Gasto — ver objectiveInteractions/
  // objectiveClicks en metaInvestmentData.ts). El Costo por Resultado reutiliza el CPL que ya
  // calcula objectiveMonthTotals/monthTotal-monthLeads, no lo recalcula de cero.
  const performanceMetrics = useMemo(() => {
    const days = data?.days ?? [];
    if (selectedObjectiveIndex === null) {
      return {
        label: null as string | null,
        interactions: days.reduce((sum, d) => sum + d.interactions, 0),
        clicks: days.reduce((sum, d) => sum + (d.totalClicks ?? 0), 0),
        costPerResult: monthLeads > 0 ? monthTotal / monthLeads : 0,
        hasCostPerResult: monthLeads > 0,
      };
    }
    const selected = objectiveMonthTotals.find((o) => o.index === selectedObjectiveIndex);
    return {
      label: selected?.label ?? null,
      interactions: days.reduce((sum, d) => sum + (d.objectiveInteractions[selectedObjectiveIndex] ?? 0), 0),
      // Clicks = TODOS los clics de la cuenta (campo "clicks" de Meta, mismo número que Ubicación
      // geográfica/Franja horaria). Meta no atribuye ese campo a un tipo de Resultado, así que —
      // igual que Alcance — no varía por tipo.
      clicks: days.reduce((sum, d) => sum + (d.totalClicks ?? 0), 0),
      costPerResult: selected?.cpl ?? 0,
      hasCostPerResult: (selected?.leads ?? 0) > 0,
    };
  }, [data, selectedObjectiveIndex, objectiveMonthTotals, monthTotal, monthLeads]);

  const currency = data?.currency ?? "USD";
  const typeLabels = data?.typeLabels;

  // Resumen ya calculado de TODAS las secciones reales del mes, para el cierre de la página
  // ("Recomendaciones" — ver RecommendationsPanel.tsx). A diferencia del resto de los gráficos,
  // que le pasan a Claude sólo SUS propias métricas, acá se arma un resumen liviano de cada
  // sección (mejor/peor franja, provincia, segmento, etc. — no el detalle completo) para que las
  // recomendaciones puedan cruzar información entre secciones sin que Claude tenga que
  // recalcular nada. CampaignAnalysis/PlacementAnalysis quedan afuera a propósito: todavía usan
  // datos de prueba (ver comentario arriba del archivo), así que mezclarlos acá haría que las
  // recomendaciones citaran campañas o ubicaciones que no son reales.
  const recommendationsMetrics = useMemo(() => {
    if (!data || monthLeads <= 0) return null;

    const porObjetivo = visibleObjectiveTotals.map((o) => ({
      objetivo: o.label,
      contactos: formatNumber(o.leads),
      inversion: formatCurrency(o.spend, currency),
      cpl: o.leads > 0 ? formatCost(o.cpl, currency) : "s/d",
    }));

    // Provincias: se suma spend/leads de TODOS los Objetivos por región — acá no interesa el
    // desglose por tipo de conversión, sólo qué provincia rinde mejor/peor en general (mismos
    // datos que RegionAnalysis.tsx, agregados).
    // Sin los eventos personalizados del píxel (ver breakdownHiddenIndexes): Meta no informa sus
    // Resultados por región ni por hora, y su gasto sin Resultados distorsionaría el costo.
    const shown = (_: number, i: number) => !breakdownHiddenIndexes.includes(i);
    const regionTotals = (data.regionSegments ?? [])
      .map((s) => {
        const leads = s.objectiveLeads.filter(shown).reduce((sum, v) => sum + v, 0);
        const spend = s.objectiveSpend.filter(shown).reduce((sum, v) => sum + v, 0);
        return { region: s.region, leads, spend, cpl: leads > 0 ? spend / leads : null };
      })
      .filter((r) => r.spend > 0 || r.leads > 0);
    const regionsWithCpl = regionTotals.filter((r): r is typeof r & { cpl: number } => r.cpl !== null);
    const mejorProvincia = regionsWithCpl.length > 0 ? [...regionsWithCpl].sort((a, b) => a.cpl - b.cpl)[0]! : null;
    const peorProvincia = regionsWithCpl.length > 0 ? [...regionsWithCpl].sort((a, b) => b.cpl - a.cpl)[0]! : null;
    const mayorInversionProvincia = regionTotals.length > 0 ? [...regionTotals].sort((a, b) => b.spend - a.spend)[0]! : null;

    // Audiencia: se suma spend/leads de TODOS los Objetivos por segmento género+edad (mismos
    // datos que AudienceAnalysis.tsx, agregados).
    const audienceTotals = (data.audienceSegments ?? [])
      .map((s) => {
        const leads = s.objectiveLeads.reduce((sum, v) => sum + v, 0);
        const spend = s.objectiveSpend.reduce((sum, v) => sum + v, 0);
        return { segmento: `${s.gender === "mujeres" ? "Mujeres" : "Hombres"} ${s.ageRange}`, leads, spend, cpl: leads > 0 ? spend / leads : null };
      })
      .filter((s) => s.spend > 0 || s.leads > 0);
    const audienceWithCpl = audienceTotals.filter((s): s is typeof s & { cpl: number } => s.cpl !== null);
    const mejorSegmento = audienceWithCpl.length > 0 ? [...audienceWithCpl].sort((a, b) => a.cpl - b.cpl)[0]! : null;
    const peorSegmento = audienceWithCpl.length > 0 ? [...audienceWithCpl].sort((a, b) => b.cpl - a.cpl)[0]! : null;

    // Horario: mismas 3 franjas fijas que HourlyPerformanceChart.tsx.
    const HOUR_BANDS = [
      { label: "09:00 a 20:00", start: 9, end: 20 },
      { label: "21:00 a 23:00", start: 21, end: 23 },
      { label: "00:00 a 08:00", start: 0, end: 8 },
    ];
    const hourBandTotals = HOUR_BANDS.map((band) => {
      const rows = (data.hourlyTotals ?? []).filter((h) => h.hour >= band.start && h.hour <= band.end);
      const hiddenSpend = rows.reduce(
        (sum, h) => sum + breakdownHiddenIndexes.reduce((s, i) => s + (h.objectiveSpend[i] ?? 0), 0),
        0
      );
      const spend = rows.reduce((sum, h) => sum + h.spend, 0) - hiddenSpend;
      const leads = rows.reduce((sum, h) => sum + h.objectiveLeads.filter(shown).reduce((s, v) => s + v, 0), 0);
      return { franja: band.label, spend, leads, cpl: leads > 0 ? spend / leads : null };
    });
    const hourBandsWithCpl = hourBandTotals.filter((b): b is typeof b & { cpl: number } => b.cpl !== null);
    const mejorHorario = hourBandsWithCpl.length > 0 ? [...hourBandsWithCpl].sort((a, b) => a.cpl - b.cpl)[0]! : null;
    const peorHorario = hourBandsWithCpl.length > 0 ? [...hourBandsWithCpl].sort((a, b) => b.cpl - a.cpl)[0]! : null;

    // Día de la semana: mismas 2 franjas fijas que WeekdayPerformanceChart.tsx (misma forma de
    // parsear la fecha, para no correr de día según el huso horario del navegador).
    const weekdayTotals = { habil: { spend: 0, leads: 0 }, finde: { spend: 0, leads: 0 } };
    for (const day of data.days ?? []) {
      const [year, month, dayOfMonth] = day.date.split("-").map(Number);
      if (!year || !month || !dayOfMonth) continue;
      const weekday = new Date(year, month - 1, dayOfMonth).getDay();
      const leads = day.objectiveLeads.reduce((sum, v) => sum + v, 0);
      const bucket = weekday === 0 || weekday === 6 ? weekdayTotals.finde : weekdayTotals.habil;
      bucket.spend += day.spend;
      bucket.leads += leads;
    }
    const habilCpl = weekdayTotals.habil.leads > 0 ? weekdayTotals.habil.spend / weekdayTotals.habil.leads : null;
    const findeCpl = weekdayTotals.finde.leads > 0 ? weekdayTotals.finde.spend / weekdayTotals.finde.leads : null;

    // Retención de video: % que llega al 25% de la duración, por rango etario.
    const videoTotals = (data.videoRetentionByAge ?? [])
      .filter((v) => v.videoPlays > 0)
      .map((v) => ({ edad: v.ageRange, retencion25: v.p25 / v.videoPlays }));
    const mejorRetencion = videoTotals.length > 0 ? [...videoTotals].sort((a, b) => b.retencion25 - a.retencion25)[0]! : null;
    const peorRetencion = videoTotals.length > 0 ? [...videoTotals].sort((a, b) => a.retencion25 - b.retencion25)[0]! : null;

    return {
      resumenGeneral: {
        inversionTotal: formatCurrency(monthTotal, currency),
        contactosTotales: formatNumber(monthLeads),
        cplPromedio: monthLeads > 0 ? formatCost(monthTotal / monthLeads, currency) : "s/d",
      },
      porObjetivo,
      provincias:
        mayorInversionProvincia || mejorProvincia || peorProvincia
          ? {
              mayorInversion: mayorInversionProvincia
                ? { provincia: mayorInversionProvincia.region, inversion: formatCurrency(mayorInversionProvincia.spend, currency) }
                : null,
              masEficiente: mejorProvincia ? { provincia: mejorProvincia.region, cpl: formatCost(mejorProvincia.cpl, currency) } : null,
              menosEficiente: peorProvincia ? { provincia: peorProvincia.region, cpl: formatCost(peorProvincia.cpl, currency) } : null,
            }
          : null,
      audiencia:
        mejorSegmento || peorSegmento
          ? {
              masEficiente: mejorSegmento ? { segmento: mejorSegmento.segmento, cpl: formatCost(mejorSegmento.cpl, currency) } : null,
              menosEficiente: peorSegmento ? { segmento: peorSegmento.segmento, cpl: formatCost(peorSegmento.cpl, currency) } : null,
            }
          : null,
      horario:
        mejorHorario || peorHorario
          ? {
              mejorFranja: mejorHorario ? { franja: mejorHorario.franja, cpl: formatCost(mejorHorario.cpl, currency) } : null,
              peorFranja: peorHorario ? { franja: peorHorario.franja, cpl: formatCost(peorHorario.cpl, currency) } : null,
            }
          : null,
      diaDeLaSemana:
        habilCpl !== null || findeCpl !== null
          ? {
              costoLunAVier: habilCpl !== null ? formatCost(habilCpl, currency) : "s/d",
              costoSabDom: findeCpl !== null ? formatCost(findeCpl, currency) : "s/d",
            }
          : null,
      retencionVideo:
        mejorRetencion || peorRetencion
          ? {
              mejorRetencion: mejorRetencion ? { edad: mejorRetencion.edad, retencionAl25: formatPercent(mejorRetencion.retencion25) } : null,
              peorRetencion: peorRetencion ? { edad: peorRetencion.edad, retencionAl25: formatPercent(peorRetencion.retencion25) } : null,
            }
          : null,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, monthTotal, monthLeads, currency, visibleObjectiveTotals, breakdownHiddenIndexes]);

  const monthCplByType = useMemo(
    () =>
      LEAD_TYPES.reduce((acc, type) => {
        const leads = monthLeadsByType[type];
        acc[type] = leads > 0 ? monthSpendByType[type] / leads : 0;
        return acc;
      }, {} as Record<LeadType, number>),
    [monthLeadsByType, monthSpendByType]
  );

  const executiveSummary = useMemo(() => {
    if (!data) return "";
    // Con un tipo de Resultado seleccionado, el resumen habla sólo de ese tipo.
    if (selectedObjectiveSummary) {
      const o = selectedObjectiveSummary;
      const dayLabel = (date: string) => format(new Date(`${date}T00:00:00`), "d MMM", { locale: es });
      const sharePct = monthTotal > 0 ? Math.round((o.spend / monthTotal) * 100) : 0;
      const parts: string[] = [];
      parts.push(
        `${isCurrentMonth ? "En lo que va del mes se invirtieron" : "En el mes se invirtieron"} ${formatCurrency(o.spend, currency)} en ${o.label} (${sharePct}% de la inversión total).`
      );
      parts.push(
        `Se generaron ${formatNumber(o.leads)} resultados a un costo por resultado de ${o.leads > 0 && o.spend > 0 ? formatCost(o.cpl, currency) : "s/d"}, con resultados en ${o.activeDays} ${o.activeDays === 1 ? "día" : "días"} del mes.`
      );
      if (o.bestResultsDay) {
        parts.push(
          `El día con más resultados fue el ${dayLabel(o.bestResultsDay.date)} (${formatNumber(o.bestResultsDay.objectiveLeads[o.index] ?? 0)}).`
        );
      }
      if (o.bestSpendDay && o.bestSpendDay.date !== o.bestResultsDay?.date) {
        parts.push(
          `El pico de inversión fue el ${dayLabel(o.bestSpendDay.date)} (${formatCurrency(o.bestSpendDay.objectiveSpend[o.index] ?? 0, currency)}).`
        );
      }
      return parts.join(" ");
    }
    const avgCpl = monthLeads > 0 ? monthTotal / monthLeads : 0;
    const typesWithLeads = LEAD_TYPES.filter((type) => monthLeadsByType[type] > 0);
    const topType = pickMax(typesWithLeads, (type) => monthLeadsByType[type]);
    const cheapestType = pickMin(typesWithLeads, (type) => monthCplByType[type]);
    const priciestType = pickMax(typesWithLeads, (type) => monthCplByType[type]);
    const bestSpendDay = pickMax(data.days, (d) => d.spend);
    const bestLeadsDay = pickMax(
      data.days,
      (d) => LEAD_TYPES.reduce((sum, type) => sum + d.leadsByType[type], 0)
    );

    const sentences: string[] = [];

    // Sin comparar contra el presupuesto asignado (a pedido de Martín): sólo lo invertido.
    sentences.push(
      isCurrentMonth
        ? `En lo que va del mes se invirtieron ${formatCurrency(monthTotal, currency)}.`
        : `En el mes se invirtieron ${formatCurrency(monthTotal, currency)}.`
    );

    sentences.push(
      `Se generaron ${formatNumber(monthLeads)} leads a un CPL promedio de ${avgCpl > 0 ? formatCost(avgCpl, currency) : "s/d"}.`
    );

    if (topType && typeLabels) {
      const topPct = monthLeads > 0 ? Math.round((monthLeadsByType[topType] / monthLeads) * 100) : 0;
      const efficiencyClause =
        cheapestType && priciestType && cheapestType !== priciestType
          ? ` ${typeLabels[cheapestType]} es el canal más eficiente (CPL ${formatCost(monthCplByType[cheapestType], currency)}) y ${typeLabels[priciestType]} el más caro (CPL ${formatCost(monthCplByType[priciestType], currency)}).`
          : "";
      sentences.push(
        `${typeLabels[topType]} lidera en volumen con ${formatNumber(monthLeadsByType[topType])} leads (${topPct}%).${efficiencyClause}`
      );
    }

    if (bestSpendDay) {
      const bestSpendDate = new Date(`${bestSpendDay.date}T00:00:00`);
      const bestLeadsTotal = bestLeadsDay ? LEAD_TYPES.reduce((sum, type) => sum + bestLeadsDay.leadsByType[type], 0) : 0;
      const leadsDayClause =
        bestLeadsDay && bestLeadsDay.date !== bestSpendDay.date
          ? ` El ${format(new Date(`${bestLeadsDay.date}T00:00:00`), "d MMM", { locale: es })} fue el día con más leads (${formatNumber(bestLeadsTotal)}).`
          : "";
      sentences.push(
        `El pico de inversión del mes fue el ${format(bestSpendDate, "d MMM", { locale: es })} (${formatCurrency(bestSpendDay.spend, currency)}).${leadsDayClause}`
      );
    }

    return sentences.join(" ");
  }, [
    data,
    today,
    selectedMonthDate,
    isCurrentMonth,
    monthTotal,
    monthLeads,
    monthLeadsByType,
    monthCplByType,
    currency,
    typeLabels,
    selectedObjectiveSummary,
  ]);

  // Cifras clave del Resumen ejecutivo como chips (mismo estilo que los insights de cada gráfico,
  // ver ChartInsightPanel variant="card") — a pedido de Martín.
  const executiveHighlights = useMemo(() => {
    if (!data) return [] as { label: string; value: string }[];
    if (selectedObjectiveSummary) {
      const o = selectedObjectiveSummary;
      const dayLabel = (date: string) => format(new Date(`${date}T00:00:00`), "d MMM", { locale: es });
      const typeItems: { label: string; value: string }[] = [
        { label: "Inversión", value: formatCurrency(o.spend, currency) },
        { label: "Resultados", value: formatNumber(o.leads) },
        { label: "Costo por resultado", value: o.leads > 0 && o.spend > 0 ? formatCost(o.cpl, currency) : "s/d" },
      ];
      if (o.bestResultsDay) {
        typeItems.push({
          label: `Más resultados (${dayLabel(o.bestResultsDay.date)})`,
          value: formatNumber(o.bestResultsDay.objectiveLeads[o.index] ?? 0),
        });
      }
      if (o.bestSpendDay) {
        typeItems.push({
          label: `Pico de inversión (${dayLabel(o.bestSpendDay.date)})`,
          value: formatCurrency(o.bestSpendDay.objectiveSpend[o.index] ?? 0, currency),
        });
      }
      return typeItems;
    }
    const items: { label: string; value: string }[] = [
      { label: "Inversión del mes", value: formatCurrency(monthTotal, currency) },
      { label: "Resultados", value: formatNumber(monthLeads) },
      {
        label: "Costo por resultado promedio",
        value: monthLeads > 0 ? formatCost(monthTotal / monthLeads, currency) : "s/d",
      },
    ];
    const topObjective = pickMax(visibleObjectiveTotals, (o) => o.leads);
    if (topObjective) items.push({ label: "Más resultados", value: `${topObjective.label} (${formatNumber(topObjective.leads)})` });
    const cheapestObjective = visibleObjectiveTotals.length > 1 ? pickMin(visibleObjectiveTotals, (o) => o.cpl) : null;
    if (cheapestObjective) {
      items.push({
        label: "Más eficiente",
        value: `${cheapestObjective.label} (${formatCost(cheapestObjective.cpl, currency)})`,
      });
    }
    const bestSpendDay = pickMax(data.days, (d) => d.spend);
    if (bestSpendDay) {
      items.push({
        label: `Pico de inversión (${format(new Date(`${bestSpendDay.date}T00:00:00`), "d MMM", { locale: es })})`,
        value: formatCurrency(bestSpendDay.spend, currency),
      });
    }
    return items;
  }, [data, monthTotal, monthLeads, visibleObjectiveTotals, currency, selectedObjectiveSummary]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="text-sm text-muted-foreground">Calendario de inversión</p>
          <select
            value={selectedMonth}
            onChange={(event) => setSelectedMonth(event.target.value)}
            title={restrictToClientWindow ? "Los meses anteriores al mes desde el cual se toman los datos de Meta Ads no están disponibles" : undefined}
            className="h-9 w-fit rounded-md border border-input bg-background px-3 text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            {monthOptions.map((opt) => (
              // Sólo desde el mes de inicio de Meta Ads del cliente; los meses anteriores se
              // listan igual pero grisados.
              <option
                key={opt.value}
                value={opt.value}
                disabled={restrictToClientWindow && !isMonthFromStart(opt.value, startMonth)}
              >
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        {data && data.configuredTypeCount === 0 && (
          <p className="text-xs text-amber-600">
            No se detectaron tipos de Resultado en las campañas de Meta de este mes (por ejemplo, si sólo hay campañas de alcance o impresiones), así que el desglose por tipo queda en cero.
          </p>
        )}
      </div>

      {error ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-destructive">{error}</CardContent>
        </Card>
      ) : loading ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">Cargando datos de Meta Ads…</CardContent>
        </Card>
      ) : (
        <>
          {/* Inversión: bloque aparte, compartido con el reporte de Google Ads (ver InvestmentBlock.tsx).
              Sólo lo invertido, sin comparar contra el presupuesto asignado. */}
          <InvestmentBlock
            month={selectedMonth}
            days={data?.days ?? []}
            total={monthTotal}
            currency={currency}
            isCurrentMonth={isCurrentMonth}
          />

          <Card>
            <CardHeader className="pb-2">
              <BlockTitle block="resultados" />
            </CardHeader>
            <CardContent className="flex flex-col gap-2">

              {/* Una scorecard POR TIPO de Resultado (Objetivo) en vez de las 3 fijas de antes
                  (Leads/CPL/Resultados) — a pedido de Martín. Cada una lleva su valor, el Costo
                  por Resultado de ESE tipo, y su propia tendencia diaria. Sólo entran acá los
                  Objetivos con al menos 1 Resultado este mes (visibleObjectiveTotals), igual que
                  el resto del tablero. En filas de a 4 (ROW_SIZE más abajo); si la última fila
                  queda incompleta (1, 2 o 3 tarjetas), esas tarjetas se reparten el ancho
                  completo por igual en vez de quedar angostas — por eso el grid de cada fila usa
                  su propio gridTemplateColumns según cuántas tarjetas tiene, no uno fijo de 4.
                  Son clickeables: seleccionan/des-seleccionan un tipo (toggle) y ese estado
                  maneja el bloque "Performance de Resultados" de abajo. Espaciado superior más
                  grande que el resto de las secciones (pt-10 en vez de pt-3) a pedido de Martín,
                  para separarla más claramente de la barra de presupuesto de arriba. */}
              <div className="flex flex-col gap-3">
                {visibleObjectiveTotals.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Todavía no hay resultados este mes.</p>
                ) : (
                  <div className="flex flex-col gap-6">
                    {chunk(visibleObjectiveTotals, RESULT_SCORECARD_ROW_SIZE).map((row, rowIndex) => (
                      <div
                        key={rowIndex}
                        className="grid gap-6"
                        style={{ gridTemplateColumns: `repeat(${row.length}, minmax(0, 1fr))` }}
                      >
                        {row.map((o) => {
                          const isSelected = o.index === selectedObjectiveIndex;
                          return (
                            <button
                              key={o.index}
                              type="button"
                              aria-pressed={isSelected}
                              onClick={() => setSelectedObjectiveIndex(o.index)}
                              className={cn(
                                "flex flex-col gap-3 rounded-lg border p-3 text-left transition-colors",
                                isSelected ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border hover:border-primary/40"
                              )}
                            >
                              <div className="flex flex-col gap-0.5">
                                <span className="text-sm font-bold text-muted-foreground">{o.label}</span>
                                {/* Resultados y Costo por resultado lado a lado y del mismo tamaño — a pedido
                                    de Martín, el costo por resultado va destacado (antes era un texto chico). */}
                                <div className="mt-1 flex flex-wrap items-end gap-x-5 gap-y-2">
                                  <div className="flex flex-col">
                                    <span className="text-2xl font-semibold leading-tight text-foreground">{formatNumber(o.leads)}</span>
                                    <span className="text-xs text-muted-foreground">Resultados</span>
                                  </div>
                                  <div className="flex flex-col border-l border-border pl-5">
                                    <span
                                      className="text-2xl font-semibold leading-tight"
                                      style={{ color: o.leads > 0 ? objectiveColor(o.index) : undefined }}
                                    >
                                      {o.leads > 0 ? formatCost(o.cpl, currency) : "s/d"}
                                    </span>
                                    <span className="text-xs text-muted-foreground">Costo por resultado</span>
                                  </div>
                                </div>
                              </div>
                              <DailyTypeBarChart days={data?.days ?? []} objectiveIndex={o.index} color={objectiveColor(o.index)} />
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* "Performance de Resultados": 4 tarjetas fijas (a diferencia de las de arriba, que
                  son una por tipo). Por default muestran el total real de TODA la cuenta este mes
                  (mismo criterio que monthTotal/monthLeads); al seleccionar un tipo de Resultado
                  arriba, Interacciones/Clicks/Costo por Resultado se recalculan para ESE tipo y
                  "Total(es)" se reemplaza por su nombre (ver performanceMetrics). Alcance es la
                  excepción: Meta no permite deduplicar el alcance por tipo de conversión sin
                  perder la cuenta real de personas únicas, así que siempre muestra el total de la
                  cuenta, seleccionés lo que seleccionés (ver fetchMonthlyReach). */}
              <div className="flex flex-col gap-3 pt-6">
                <span className="text-lg font-bold text-foreground">Performance de Resultados</span>
                <div className="grid gap-6" style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}>
                  <div className="flex flex-col gap-0.5 rounded-lg border border-border p-3">
                    <span className="text-sm font-bold text-muted-foreground">Alcance</span>
                    <span className="text-2xl font-semibold text-foreground">{formatNumber(data?.monthlyReach ?? 0)}</span>
                    <span className="text-xs text-muted-foreground">Total de la cuenta (no varía por tipo)</span>
                  </div>
                  <div className="flex flex-col gap-0.5 rounded-lg border border-border p-3">
                    <span className="text-sm font-bold text-muted-foreground">Interacciones {performanceMetrics.label ?? "totales"}</span>
                    <span className="text-2xl font-semibold text-foreground">{formatNumber(performanceMetrics.interactions)}</span>
                  </div>
                  <div className="flex flex-col gap-0.5 rounded-lg border border-border p-3">
                    <span className="text-sm font-bold text-muted-foreground">Clicks totales</span>
                    <span className="text-2xl font-semibold text-foreground">{formatNumber(performanceMetrics.clicks)}</span>
                    <span className="text-xs text-muted-foreground">Todos los clics de la cuenta (no varía por tipo)</span>
                  </div>
                  <div className="flex flex-col gap-0.5 rounded-lg border border-border p-3">
                    <span className="text-sm font-bold text-muted-foreground">Costo por Resultado {performanceMetrics.label ?? "total"}</span>
                    <span className="text-2xl font-semibold text-foreground">
                      {performanceMetrics.hasCostPerResult ? formatCost(performanceMetrics.costPerResult, currency) : "s/d"}
                    </span>
                  </div>
                </div>
              </div>

              {/* pt-8 (en vez de pt-3, como el resto de los separadores de esta card) a pedido de
                  Martín: "espaciado top importante" antes del título. */}
              <div className="flex flex-col gap-2 pt-8">
                <span className="text-lg font-bold text-foreground">
                  Resumen ejecutivo
                  {selectedObjectiveSummary && (
                    <span className="font-normal text-muted-foreground"> · {selectedObjectiveSummary.label}</span>
                  )}
                </span>
                {/* Mismo look que las tarjetas de insight de los gráficos (ChartInsightPanel variant="card"). */}
                <div
                  className="flex flex-col gap-2 rounded-lg border-2 p-4"
                  style={{
                    borderColor: "hsl(var(--primary))",
                    backgroundColor: "color-mix(in oklab, hsl(var(--primary)) 5%, transparent)",
                  }}
                >
                  {executiveHighlights.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {executiveHighlights.map((highlight) => (
                        <span
                          key={highlight.label}
                          className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs"
                          style={{
                            borderColor: "hsl(var(--primary))",
                            backgroundColor: "color-mix(in oklab, hsl(var(--primary)) 10%, transparent)",
                          }}
                        >
                          <span className="text-muted-foreground">{highlight.label}:</span>
                          <span className="font-semibold text-primary">{highlight.value}</span>
                        </span>
                      ))}
                    </div>
                  )}
                  <p className="text-sm leading-relaxed text-foreground">{executiveSummary}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Bloque aparte "Facturación" — sólo clientes marcados como ecommerce en el Admin. */}
          {data?.isEcommerce && (
            <EcommerceBlock
              days={data.days}
              currency={currency}
              monthIsComplete={!isCurrentMonth}
              clientId={clientId}
              month={selectedMonth}
            />
          )}

          {/* Gráfico opcional desde un Google Sheet público (config de Meta Ads en el Admin), justo
              después de "Facturación" a pedido de Martín. No renderiza nada si el cliente no tiene uno. */}
          <SheetChart clientId={clientId} month={selectedMonth} currency={currency} />

          {data && typeLabels && (
            <>
              <InvestmentTrendChart
                days={data.days}
                currency={currency}
                month={selectedMonthDate}
                monthIsComplete={!isCurrentMonth}
                clientId={clientId}
                objectiveOptions={visibleObjectiveTotals.map((o) => ({ index: o.index, label: o.label }))}
                campaigns={data.campaigns}
                adsets={data.adsets ?? []}
                ads={data.ads}
              />
              <LeadsByTypeTrendChart
                days={data.days}
                currency={currency}
                objectiveOptions={visibleObjectiveTotals.map((o) => ({ index: o.index, label: o.label }))}
                month={selectedMonthDate}
                monthIsComplete={!isCurrentMonth}
                clientId={clientId}
                campaigns={data.campaigns}
                adsets={data.adsets ?? []}
                ads={data.ads}
              />
            </>
          )}

          <CampaignAnalysis
            campaigns={data?.campaignRanking ?? []}
            days={data?.days ?? []}
            currency={currency}
            loading={!data}
            monthIsComplete={!isCurrentMonth}
            clientId={clientId}
          />

          {data && data.source !== "excel" && (
            <PlacementAnalysis
              segments={data.placementSegments}
              objectiveOptions={visibleObjectiveTotals.map((o) => ({ index: o.index, label: o.label }))}
              currency={currency}
              campaigns={data.campaigns}
              adsets={data.adsets ?? []}
              ads={data.ads}
              monthIsComplete={!isCurrentMonth}
              clientId={clientId}
            />
          )}

          {data && (
            <AudienceAnalysis
              segments={data.audienceSegments}
              objectiveOptions={visibleObjectiveTotals.map((o) => ({ index: o.index, label: o.label }))}
              currency={currency}
              campaigns={data.campaigns}
              adsets={data.adsets ?? []}
              ads={data.ads}
              monthIsComplete={!isCurrentMonth}
              clientId={clientId}
            />
          )}

          {data && (
            <VideoRetentionChart
              segments={data.videoRetentionByAge}
              objectiveOptions={visibleObjectiveTotals.map((o) => ({ index: o.index, label: o.label }))}
              adIdsByObjectiveIndex={adIdsByObjectiveIndex}
              campaigns={data.campaigns}
              adsets={data.adsets ?? []}
              ads={data.ads}
              monthIsComplete={!isCurrentMonth}
              clientId={clientId}
            />
          )}

          {data && data.source !== "excel" && (
            <RegionAnalysis
              showReach={false}
              segments={data.regionSegments}
              objectiveOptions={visibleObjectiveTotals.map((o) => ({ index: o.index, label: o.label }))}
              currency={currency}
              campaigns={data.campaigns}
              adsets={data.adsets ?? []}
              ads={data.ads}
              monthIsComplete={!isCurrentMonth}
              clientId={clientId}
              showResults={false}
              insightChart="regions-meta"
              emptyText="Todavía no hay inversión este mes."
            />
          )}

          {data && data.source !== "excel" && (
            <HourlyPerformanceChart
              hourlyTotals={data.hourlyTotals}
              currency={currency}
              objectiveOptions={hourlyObjectiveOptions}
              excludedObjectiveIndexes={breakdownHiddenIndexes}
              note={hourlyHiddenNote}
              campaigns={data.campaigns}
              adsets={data.adsets ?? []}
              ads={data.ads}
              monthIsComplete={!isCurrentMonth}
              clientId={clientId}
              // Alcance por hora no es sumable (la misma persona se cuenta en varias horas): sin columna.
              showReach={false}
            />
          )}

          {data && (
            <WeekdayPerformanceChart
              days={data.days}
              currency={currency}
              objectiveOptions={visibleObjectiveTotals.map((o) => ({ index: o.index, label: o.label }))}
              campaigns={data.campaigns}
              adsets={data.adsets ?? []}
              ads={data.ads}
              monthIsComplete={!isCurrentMonth}
              clientId={clientId}
            />
          )}

          {showRecommendations && recommendationsMetrics && (
            <RecommendationsPanel metrics={recommendationsMetrics} monthIsComplete={!isCurrentMonth} clientId={clientId} />
          )}
        </>
      )}
    </div>
  );
}

/** Cuántas scorecards de Resultado entran por fila (ver el grid más arriba). */
const RESULT_SCORECARD_ROW_SIZE = 4;

/** Parte `items` en grupos de a lo sumo `size`, en orden. El último grupo puede quedar incompleto. */
function chunk<T>(items: T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    groups.push(items.slice(i, i + size));
  }
  return groups;
}

/**
 * Mini gráfico de barras diario de UN solo Objetivo (un color, sin apilar) — la tendencia diaria
 * dentro de la scorecard de ese tipo de Resultado (ver el grid más arriba). Sin ejes ni leyenda
 * propia: el color y el nombre del tipo ya están en el encabezado de la misma tarjeta: acá
 * alcanza con el tooltip al pasar el mouse para leer el valor de un día puntual.
 */
function DailyTypeBarChart({
  days,
  objectiveIndex = 0,
  color,
  getValue,
  formatValue = formatNumber,
  title = "Resultados por día",
}: {
  days: DailyRealTotals[];
  objectiveIndex?: number;
  color: string;
  /** Valor de cada día (default: resultados del Objetivo objectiveIndex) — el bloque Ecommerce lo usa para facturación/ticket/ROAS. */
  getValue?: (day: DailyRealTotals) => number;
  formatValue?: (value: number) => string;
  title?: string;
}) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  if (days.length === 0) return null;

  const values = days.map((d) => (getValue ? getValue(d) : (d.objectiveLeads[objectiveIndex] ?? 0)));
  const max = Math.max(...values, 1);
  const hovered = hoverIndex !== null ? days[hoverIndex] : null;
  const hoveredValue = hoverIndex !== null ? (values[hoverIndex] ?? 0) : 0;
  // Evita que el tooltip se corte contra el borde derecho de la tarjeta cuando se pasa el mouse
  // por los últimos días del mes.
  const tooltipFromRightEdge = hoverIndex !== null && hoverIndex > days.length * 0.7;

  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-3">
      <span className="text-xs text-muted-foreground">{title}</span>
      <div className="relative">
        {hovered && (
          <div
            className={cn(
              "pointer-events-none absolute bottom-full z-10 mb-1.5 flex items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-background px-2 py-1.5 text-[11px] shadow-md",
              tooltipFromRightEdge ? "-translate-x-full" : ""
            )}
            style={{ left: `${(hoverIndex! / Math.max(days.length - 1, 1)) * 100}%` }}
          >
            <span className="font-semibold text-foreground">{format(parseISO(hovered.date), "d MMM", { locale: es })}</span>
            <span className="text-muted-foreground">·</span>
            <span className="font-medium text-foreground">{formatValue(hoveredValue)}</span>
          </div>
        )}
        <div className="flex h-12 items-end gap-px">
          {days.map((day, i) => {
            const value = values[i] ?? 0;
            const heightPct = value > 0 ? Math.max(6, (value / max) * 100) : 2;
            return (
              <div
                key={day.date}
                className="flex h-full flex-1 items-end"
                onMouseEnter={() => setHoverIndex(i)}
                onMouseLeave={() => setHoverIndex(null)}
              >
                <div
                  className={cn("w-full rounded-t-[2px]", value <= 0 && "bg-muted")}
                  style={value > 0 ? { height: `${heightPct}%`, backgroundColor: color } : { height: `${heightPct}%` }}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}


const ECOMMERCE_COLORS = { revenue: "#16a34a", ticket: "#0ea5e9", roas: "#f59e0b" };

/**
 * Bloque "Facturación" (card aparte, sólo clientes marcados como ecommerce en el Admin):
 * Facturación, Ticket promedio y ROAS del mes, con su evolución diaria, más el insight de IA
 * debajo (mismo formato que "Inversión y rendimiento por día"). Datos de toda la cuenta a partir
 * de las compras que reporta Meta (ver findPurchaseTotals en lib/reporting/metaInvestmentData.ts):
 *   - Facturación = valor de conversión de compras.
 *   - Ticket promedio = facturación / cantidad de compras.
 *   - ROAS = facturación / inversión total del mes.
 */
function EcommerceBlock({
  days,
  currency,
  monthIsComplete,
  clientId,
  month,
}: {
  days: DailyRealTotals[];
  currency: string;
  monthIsComplete: boolean;
  clientId: string;
  /** yyyy-MM — para la tabla de Performance por campaña/grupo/anuncio. */
  month: string;
}) {
  const revenue = days.reduce((sum, d) => sum + (d.purchaseValue ?? 0), 0);
  const purchases = days.reduce((sum, d) => sum + (d.purchases ?? 0), 0);
  const spend = days.reduce((sum, d) => sum + d.spend, 0);
  const ticket = purchases > 0 ? revenue / purchases : null;
  const roas = spend > 0 ? revenue / spend : null;
  const formatRoas = (value: number) => `${value.toLocaleString("es-AR", { maximumFractionDigits: 2 })}x`;
  const hasData = purchases > 0 || revenue > 0;

  // Métricas que recibe Claude para el insight (ver "billing" en app/api/reporting/chart-insights/route.ts).
  const insightMetrics = useMemo(() => {
    if (!hasData) return null;
    const withRevenue = days.filter((d) => (d.purchaseValue ?? 0) > 0);
    const dayLabel = (d: DailyRealTotals) => format(parseISO(d.date), "d MMM", { locale: es });
    const bestRevenueDay = pickMax(withRevenue, (d) => d.purchaseValue ?? 0);
    const bestRoasDay = pickMax(withRevenue.filter((d) => d.spend > 0), (d) => (d.purchaseValue ?? 0) / d.spend);
    const worstRoasDay = pickMin(withRevenue.filter((d) => d.spend > 0), (d) => (d.purchaseValue ?? 0) / d.spend);
    return {
      moneda: currency,
      mesCompleto: monthIsComplete,
      facturacion: formatCurrency(Math.round(revenue), currency),
      compras: purchases,
      ticketPromedio: ticket !== null ? formatCurrency(Math.round(ticket), currency) : "s/d",
      inversion: formatCurrency(Math.round(spend), currency),
      roas: roas !== null ? formatRoas(roas) : "s/d",
      diasConVentas: withRevenue.length,
      mejorDiaFacturacion: bestRevenueDay
        ? { fecha: dayLabel(bestRevenueDay), facturacion: formatCurrency(Math.round(bestRevenueDay.purchaseValue ?? 0), currency) }
        : null,
      mejorDiaRoas: bestRoasDay
        ? { fecha: dayLabel(bestRoasDay), roas: formatRoas((bestRoasDay.purchaseValue ?? 0) / bestRoasDay.spend) }
        : null,
      peorDiaRoas: worstRoasDay
        ? { fecha: dayLabel(worstRoasDay), roas: formatRoas((worstRoasDay.purchaseValue ?? 0) / worstRoasDay.spend) }
        : null,
      porDia: days.map((d) => ({
        fecha: d.date,
        inversion: Math.round(d.spend),
        compras: d.purchases ?? 0,
        facturacion: Math.round(d.purchaseValue ?? 0),
      })),
    };
  }, [days, currency, monthIsComplete, hasData, revenue, purchases, ticket, spend, roas]);

  const cards = [
    {
      key: "revenue",
      label: "Facturación",
      value: formatCurrency(Math.round(revenue), currency),
      detail: `${formatNumber(purchases)} compras`,
      color: ECOMMERCE_COLORS.revenue,
      getValue: (d: DailyRealTotals) => d.purchaseValue ?? 0,
      formatValue: (v: number) => formatCurrency(Math.round(v), currency),
      title: "Facturación por día",
    },
    {
      key: "ticket",
      label: "Ticket promedio",
      value: ticket !== null ? formatCurrency(Math.round(ticket), currency) : "s/d",
      detail: "Facturación / compras",
      color: ECOMMERCE_COLORS.ticket,
      getValue: (d: DailyRealTotals) => ((d.purchases ?? 0) > 0 ? (d.purchaseValue ?? 0) / (d.purchases ?? 1) : 0),
      formatValue: (v: number) => formatCurrency(Math.round(v), currency),
      title: "Ticket promedio por día",
    },
    {
      key: "roas",
      label: "ROAS",
      value: roas !== null ? formatRoas(roas) : "s/d",
      detail: "Facturación / inversión",
      color: ECOMMERCE_COLORS.roas,
      getValue: (d: DailyRealTotals) => (d.spend > 0 ? (d.purchaseValue ?? 0) / d.spend : 0),
      formatValue: formatRoas,
      title: "ROAS por día",
    },
  ];

  return (
    <Card>
      <CardHeader className="pb-2">
        <BlockTitle block="facturacion" />
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {!hasData ? (
          <p className="text-xs text-muted-foreground">Meta no reportó compras este mes.</p>
        ) : (
          <>
            <div className="grid gap-6" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
              {cards.map((card) => (
                <div key={card.key} className="flex flex-col gap-3 rounded-lg border border-border p-3">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-sm font-bold text-muted-foreground">{card.label}</span>
                    <span className="mt-1 text-2xl font-semibold leading-tight" style={{ color: card.color }}>
                      {card.value}
                    </span>
                    <span className="text-xs text-muted-foreground">{card.detail}</span>
                  </div>
                  <DailyTypeBarChart
                    days={days}
                    color={card.color}
                    getValue={card.getValue}
                    formatValue={card.formatValue}
                    title={card.title}
                  />
                </div>
              ))}
            </div>
            {insightMetrics && (
              <div className="pt-3">
                {/* Sin línea divisoria entre las scorecards y el insight (a pedido de Martín). */}
                <ChartInsightPanel
                chart="billing"
                metrics={insightMetrics}
                accentColor="hsl(var(--primary))"
                variant="card"
                bordered={false}
                monthIsComplete={monthIsComplete}
                clientId={clientId}
                />
              </div>
            )}
          </>
        )}
        {/* Tabla "Performance por ..." — debajo del insight, dentro del mismo bloque. */}
        <EcommercePerformanceTable clientId={clientId} month={month} currency={currency} monthIsComplete={monthIsComplete} />
      </CardContent>
    </Card>
  );
}

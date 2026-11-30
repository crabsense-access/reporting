import { addDays, differenceInCalendarDays, endOfMonth, format, parseISO, startOfMonth, subMonths, subYears } from "date-fns";
import type { searchconsole_v1 } from "googleapis";

import { getGSCClient } from "@/lib/gsc/client";
import type { GSCConfig } from "@/lib/types";

// Datos del reporte mensual de SEO (página "SEO" del informe, ver components/admin/reporting/SeoReport.tsx).
// Todo sale de la API de Search Console (búsqueda web) y se agrega acá, en el servidor: al front sólo
// viajan los totales, rankings y tablas ya calculados (las filas crudas por keyword pueden ser miles).
//
// Períodos de comparación:
//   - Mes anterior: mismos días del mes anterior (mes cerrado → mes anterior completo; mes en curso →
//     del 1 al mismo día del mes anterior), para comparar cosas comparables.
//   - Año anterior: mismos días del mismo mes del año anterior (Search Console guarda 16 meses).

export interface SeoTotals {
  clicks: number;
  impressions: number;
  /** clicks / impressions (0..1). */
  ctr: number;
  /** Posición media ponderada por impresiones (null si no hubo impresiones). */
  position: number | null;
}

export interface SeoRankRow {
  /** Keyword, URL de la página, etc. */
  key: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
  prevClicks: number;
  prevImpressions: number;
  prevPosition: number | null;
}

export interface SeoSegment {
  key: "home" | "blog-portada" | "blog-notas" | "resto";
  label: string;
  clicks: number;
  impressions: number;
  prevClicks: number;
}

export interface SeoBreakdownRow {
  key: string;
  label: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
  prevClicks: number;
}

export interface SeoOpportunity {
  query: string;
  page: string | null;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  /** CTR esperable para esa posición (referencia de mercado). */
  expectedCtr: number;
  /** Clics extra estimados si la keyword llegara al top 3. */
  potentialClicks: number;
}

export interface SeoMonthlyPoint {
  month: string; // yyyy-MM
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
  /** true para el mes en curso (datos parciales). */
  partial: boolean;
}

export interface SeoReport {
  siteUrl: string;
  from: string;
  to: string;
  isCurrentMonth: boolean;
  periods: Record<"current" | "previous" | "lastYear", { from: string; to: string }>;
  totals: { current: SeoTotals; previous: SeoTotals; lastYear: SeoTotals | null };
  daily: Array<SeoTotals & { date: string }>;
  monthly: SeoMonthlyPoint[];
  /** null si el cliente no tiene regex de marca cargado. */
  brand: {
    current: { brand: SeoTotals; nonBrand: SeoTotals };
    previous: { brand: SeoTotals; nonBrand: SeoTotals };
    monthly: Array<{
      month: string;
      brandClicks: number;
      nonBrandClicks: number;
      brandImpressions: number;
      nonBrandImpressions: number;
      partial: boolean;
    }>;
  } | null;
  brandError: string | null;
  queries: {
    count: { current: number; previous: number };
    /** Keywords con más impresiones (todas). */
    top: SeoRankRow[];
    /** Keywords con más impresiones que matchean el regex de marca (vacío si no hay regex). */
    topBrand: SeoRankRow[];
    /** Keywords con más impresiones que NO matchean el regex de marca (vacío si no hay regex). */
    topNonBrand: SeoRankRow[];
    /** Parte de los clics del mes que Search Console no asigna a ninguna keyword (búsquedas anonimizadas). */
    anonymizedClicksShare: number;
  };
  pages: {
    top: SeoRankRow[];
    segments: SeoSegment[];
  };
  /** null si el cliente no tiene blog configurado. */
  blog: {
    siteUrl: string;
    sameProperty: boolean;
    current: SeoTotals;
    previous: SeoTotals;
    topPosts: SeoRankRow[];
  } | null;
  devices: SeoBreakdownRow[];
  countries: SeoBreakdownRow[];
  opportunities: SeoOpportunity[];
}

type Row = searchconsole_v1.Schema$ApiDataRow;
type FilterGroup = searchconsole_v1.Schema$ApiDimensionFilterGroup;

const ROW_LIMIT = 25000;
/** Keywords y páginas: las 15 con más impresiones, de mayor a menor. */
const KEYWORD_ROWS = 15;

// CTR orgánico de referencia por posición (curvas públicas de CTR, redondeadas). Se usa para marcar
// keywords con un CTR por debajo de lo esperable para su posición y estimar clics potenciales.
const EXPECTED_CTR: Record<number, number> = {
  1: 0.28, 2: 0.15, 3: 0.11, 4: 0.08, 5: 0.06, 6: 0.05, 7: 0.04, 8: 0.03, 9: 0.03, 10: 0.025,
};
const TOP3_CTR = 0.11;

function expectedCtr(position: number): number {
  const p = Math.max(1, Math.round(position));
  return EXPECTED_CTR[p] ?? (p <= 15 ? 0.015 : 0.01);
}

// ─────────────────────────────── API ───────────────────────────────

async function runQuery(
  siteUrl: string,
  startDate: string,
  endDate: string,
  dimensions: string[],
  { filters, dataState, rowLimit = ROW_LIMIT }: { filters?: FilterGroup[]; dataState: "all" | "final"; rowLimit?: number }
): Promise<Row[]> {
  const { data } = await getGSCClient().searchanalytics.query({
    siteUrl,
    requestBody: {
      startDate,
      endDate,
      dimensions,
      type: "web",
      dataState,
      rowLimit,
      ...(filters ? { dimensionFilterGroups: filters } : {}),
    },
  });
  return data.rows ?? [];
}

function toTotals(rows: Row[]): SeoTotals {
  let clicks = 0;
  let impressions = 0;
  let weightedPosition = 0;
  for (const r of rows) {
    clicks += r.clicks ?? 0;
    impressions += r.impressions ?? 0;
    weightedPosition += (r.position ?? 0) * (r.impressions ?? 0);
  }
  return {
    clicks,
    impressions,
    ctr: impressions > 0 ? clicks / impressions : 0,
    position: impressions > 0 ? weightedPosition / impressions : null,
  };
}

function queryFilter(operator: "includingRegex" | "excludingRegex", expression: string): FilterGroup[] {
  return [{ filters: [{ dimension: "query", operator, expression }] }];
}

// ─────────────────────────────── Helpers ───────────────────────────────

function keyed(rows: Row[]): Map<string, Row> {
  return new Map(rows.map((r) => [r.keys?.[0] ?? "", r]));
}

function rankRows(current: Row[], previous: Row[]): SeoRankRow[] {
  const prev = keyed(previous);
  const out: SeoRankRow[] = current.map((r) => {
    const key = r.keys?.[0] ?? "";
    const p = prev.get(key);
    return {
      key,
      clicks: r.clicks ?? 0,
      impressions: r.impressions ?? 0,
      ctr: r.ctr ?? 0,
      position: r.position ?? null,
      prevClicks: p?.clicks ?? 0,
      prevImpressions: p?.impressions ?? 0,
      prevPosition: p?.position ?? null,
    };
  });
  // Las que tenían clics el mes anterior y ya no aparecen (para la lista de "las que más perdieron").
  const currentKeys = new Set(out.map((r) => r.key));
  for (const [key, p] of prev) {
    if (!currentKeys.has(key) && (p.clicks ?? 0) > 0) {
      out.push({
        key,
        clicks: 0,
        impressions: 0,
        ctr: 0,
        position: null,
        prevClicks: p.clicks ?? 0,
        prevImpressions: p.impressions ?? 0,
        prevPosition: p.position ?? null,
      });
    }
  }
  return out;
}

/** Las N con más impresiones, de mayor a menor (desempate por clics). */
function byImpressions(rows: SeoRankRow[], limit: number): SeoRankRow[] {
  return rows
    .filter((r) => r.impressions > 0)
    .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks)
    .slice(0, limit);
}

function compileRegex(pattern: string | null | undefined, flags = ""): RegExp | null {
  const value = pattern?.trim();
  if (!value) return null;
  try {
    return new RegExp(value, flags);
  } catch {
    return null;
  }
}

/** Los regex de página del Admin a veces son sobre la URL completa y a veces sobre el path: se prueban los dos. */
function matchesPage(re: RegExp | null, url: string): boolean {
  if (!re) return false;
  if (re.test(url)) return true;
  try {
    const u = new URL(url);
    return re.test(u.pathname) || re.test(u.pathname + u.search);
  } catch {
    return false;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Sin home_page_regex: la URL raíz del dominio de la propiedad. */
function fallbackHomeRegex(siteUrl: string): RegExp {
  const domain = siteUrl.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
  return new RegExp(`^https?://(www\\.)?${escapeRegExp(domain)}/?$`, "i");
}

function sumRows(rows: Row[], predicate: (url: string) => boolean) {
  let clicks = 0;
  let impressions = 0;
  for (const r of rows) {
    if (predicate(r.keys?.[0] ?? "")) {
      clicks += r.clicks ?? 0;
      impressions += r.impressions ?? 0;
    }
  }
  return { clicks, impressions };
}

function monthlyFromDaily(rows: Row[], partialMonth: string | null): SeoMonthlyPoint[] {
  const by = new Map<string, Row[]>();
  for (const r of rows) {
    const month = (r.keys?.[0] ?? "").slice(0, 7);
    if (!month) continue;
    by.set(month, [...(by.get(month) ?? []), r]);
  }
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, list]) => ({ month, ...toTotals(list), partial: month === partialMonth }));
}

const DEVICE_LABELS: Record<string, string> = { MOBILE: "Celular", DESKTOP: "Computadora", TABLET: "Tablet" };

// Search Console devuelve países en ISO 3166-1 alfa-3 (minúscula); Intl.DisplayNames necesita alfa-2.
const ISO3_TO_ISO2: Record<string, string> = {
  arg: "AR", bol: "BO", bra: "BR", chl: "CL", col: "CO", cri: "CR", cub: "CU", dom: "DO", ecu: "EC", slv: "SV",
  gtm: "GT", hnd: "HN", mex: "MX", nic: "NI", pan: "PA", pry: "PY", per: "PE", pri: "PR", ury: "UY", ven: "VE",
  usa: "US", can: "CA", esp: "ES", prt: "PT", fra: "FR", ita: "IT", deu: "DE", gbr: "GB", irl: "IE", nld: "NL",
  bel: "BE", che: "CH", aut: "AT", swe: "SE", nor: "NO", dnk: "DK", fin: "FI", pol: "PL", cze: "CZ", rou: "RO",
  grc: "GR", tur: "TR", rus: "RU", ukr: "UA", isr: "IL", are: "AE", sau: "SA", ind: "IN", chn: "CN", jpn: "JP",
  kor: "KR", sgp: "SG", phl: "PH", idn: "ID", tha: "TH", vnm: "VN", mys: "MY", aus: "AU", nzl: "NZ", zaf: "ZA",
  egy: "EG", nga: "NG", mar: "MA", pak: "PK", bgd: "BD", hkg: "HK", twn: "TW", hun: "HU", hrv: "HR", srb: "RS",
};

function countryName(code: string): string {
  const iso2 = ISO3_TO_ISO2[code.toLowerCase()];
  if (iso2) {
    try {
      return new Intl.DisplayNames(["es"], { type: "region" }).of(iso2) ?? code.toUpperCase();
    } catch {
      /* cae al código */
    }
  }
  return code === "zzz" ? "Desconocido" : code.toUpperCase();
}

function breakdown(current: Row[], previous: Row[], label: (key: string) => string, limit: number): SeoBreakdownRow[] {
  const prev = keyed(previous);
  return current
    .map((r) => {
      const key = r.keys?.[0] ?? "";
      return {
        key,
        label: label(key),
        clicks: r.clicks ?? 0,
        impressions: r.impressions ?? 0,
        ctr: r.ctr ?? 0,
        position: r.position ?? null,
        prevClicks: prev.get(key)?.clicks ?? 0,
      };
    })
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
    .slice(0, limit);
}

// ─────────────────────────────── Períodos ───────────────────────────────

export function seoPeriods(monthStart: Date, to: Date) {
  const days = differenceInCalendarDays(to, monthStart) + 1;
  const sameDays = (start: Date) => {
    const end = addDays(start, days - 1);
    const cap = endOfMonth(start);
    return { from: format(start, "yyyy-MM-dd"), to: format(end > cap ? cap : end, "yyyy-MM-dd") };
  };
  return {
    current: { from: format(monthStart, "yyyy-MM-dd"), to: format(to, "yyyy-MM-dd") },
    previous: sameDays(startOfMonth(subMonths(monthStart, 1))),
    lastYear: sameDays(startOfMonth(subYears(monthStart, 1))),
  };
}

// ─────────────────────────────── Reporte ───────────────────────────────

export async function fetchSeoMonthlyReport(
  config: GSCConfig,
  from: string,
  to: string,
  isCurrentMonth: boolean
): Promise<SeoReport> {
  const siteUrl = config.site_url;
  const monthStart = parseISO(from);
  const periods = seoPeriods(monthStart, parseISO(to));
  const { current: cur, previous: prev, lastYear: ly } = periods;
  // Datos frescos (aún no finales) sólo mientras el período está abierto o recién cerrado.
  const recent = differenceInCalendarDays(new Date(), parseISO(to)) < 4;
  const dataState = recent ? ("all" as const) : ("final" as const);
  const trendFrom = format(startOfMonth(subMonths(monthStart, 12)), "yyyy-MM-dd");
  const monthKey = from.slice(0, 7);

  const q = (start: string, end: string, dims: string[], filters?: FilterGroup[]) =>
    runQuery(siteUrl, start, end, dims, { filters, dataState });

  const [
    totalCur,
    totalPrev,
    totalLy,
    daily,
    trend,
    queriesCur,
    queriesPrev,
    pagesCur,
    pagesPrev,
    queryPages,
    devicesCur,
    devicesPrev,
    countriesCur,
    countriesPrev,
  ] = await Promise.all([
    q(cur.from, cur.to, []),
    q(prev.from, prev.to, []),
    q(ly.from, ly.to, []).catch(() => [] as Row[]),
    q(cur.from, cur.to, ["date"]),
    q(trendFrom, cur.to, ["date"]),
    q(cur.from, cur.to, ["query"]),
    q(prev.from, prev.to, ["query"]),
    q(cur.from, cur.to, ["page"]),
    q(prev.from, prev.to, ["page"]),
    q(cur.from, cur.to, ["query", "page"]),
    q(cur.from, cur.to, ["device"]),
    q(prev.from, prev.to, ["device"]),
    q(cur.from, cur.to, ["country"]),
    q(prev.from, prev.to, ["country"]),
  ]);

  const totals = {
    current: toTotals(totalCur),
    previous: toTotals(totalPrev),
    lastYear: (() => {
      const t = toTotals(totalLy);
      return t.impressions > 0 ? t : null;
    })(),
  };

  // ── Marca vs. no marca: filtros de la API (RE2, sin distinguir mayúsculas) sobre la keyword.
  const brandRegex = config.brand_regex?.trim() || null;
  let brand: SeoReport["brand"] = null;
  let brandError: string | null = null;
  if (brandRegex) {
    const expr = `(?i)${brandRegex}`;
    try {
      const [bCur, nCur, bPrev, nPrev, bTrend, nTrend] = await Promise.all([
        q(cur.from, cur.to, [], queryFilter("includingRegex", expr)),
        q(cur.from, cur.to, [], queryFilter("excludingRegex", expr)),
        q(prev.from, prev.to, [], queryFilter("includingRegex", expr)),
        q(prev.from, prev.to, [], queryFilter("excludingRegex", expr)),
        q(trendFrom, cur.to, ["date"], queryFilter("includingRegex", expr)),
        q(trendFrom, cur.to, ["date"], queryFilter("excludingRegex", expr)),
      ]);
      const bm = new Map(monthlyFromDaily(bTrend, null).map((m) => [m.month, m]));
      const nm = new Map(monthlyFromDaily(nTrend, null).map((m) => [m.month, m]));
      const months = [...new Set([...bm.keys(), ...nm.keys()])].sort();
      brand = {
        current: { brand: toTotals(bCur), nonBrand: toTotals(nCur) },
        previous: { brand: toTotals(bPrev), nonBrand: toTotals(nPrev) },
        monthly: months.map((month) => ({
          month,
          brandClicks: bm.get(month)?.clicks ?? 0,
          nonBrandClicks: nm.get(month)?.clicks ?? 0,
          brandImpressions: bm.get(month)?.impressions ?? 0,
          nonBrandImpressions: nm.get(month)?.impressions ?? 0,
          partial: isCurrentMonth && month === monthKey,
        })),
      };
    } catch (error) {
      console.error("[seo-report] Error en marca vs. no marca:", error);
      brandError = "No se pudo aplicar el regex de marca en Search Console (revisá que sea compatible con RE2).";
    }
  }

  // ── Keywords
  const queryRows = rankRows(queriesCur, queriesPrev);
  const brandReForSplit = compileRegex(brandRegex, "i");
  // Las keywords del bloque Keywords se ordenan por impresiones (a pedido de Martín), no por clics.
  const topByImpressions = byImpressions(queryRows, KEYWORD_ROWS);
  const topBrand = brandReForSplit ? byImpressions(queryRows.filter((r) => brandReForSplit.test(r.key)), KEYWORD_ROWS) : [];
  const topNonBrand = brandReForSplit ? byImpressions(queryRows.filter((r) => !brandReForSplit.test(r.key)), KEYWORD_ROWS) : [];
  const identifiedClicks = queriesCur.reduce((s, r) => s + (r.clicks ?? 0), 0);

  // ── Páginas y segmentos
  const pageRows = rankRows(pagesCur, pagesPrev);
  const homeRe = compileRegex(config.home_page_regex, "i") ?? fallbackHomeRegex(siteUrl);
  const blogSame = config.blog ? config.blog.same_property || !config.blog.site_url : true;
  const blogHomeRe = config.blog ? compileRegex(config.blog.home_regex, "i") : null;
  const blogPostsRe = config.blog ? compileRegex(config.blog.posts_regex, "i") : null;
  const segmentOf = (url: string): SeoSegment["key"] => {
    if (matchesPage(homeRe, url)) return "home";
    if (config.blog && blogSame && matchesPage(blogHomeRe, url)) return "blog-portada";
    if (config.blog && blogSame && matchesPage(blogPostsRe, url)) return "blog-notas";
    return "resto";
  };
  const SEGMENT_LABELS: Record<SeoSegment["key"], string> = {
    home: "Home",
    "blog-portada": "Blog · Portada",
    "blog-notas": "Blog · Notas",
    resto: "Resto del sitio",
  };
  const segmentKeys: SeoSegment["key"][] = config.blog && blogSame ? ["home", "blog-portada", "blog-notas", "resto"] : ["home", "resto"];
  const segments = segmentKeys.map((key) => {
    const c = sumRows(pagesCur, (u) => segmentOf(u) === key);
    const p = sumRows(pagesPrev, (u) => segmentOf(u) === key);
    return { key, label: SEGMENT_LABELS[key], clicks: c.clicks, impressions: c.impressions, prevClicks: p.clicks };
  });

  // ── Blog (misma propiedad: filtra las páginas ya traídas; otra propiedad: la consulta aparte)
  let blog: SeoReport["blog"] = null;
  if (config.blog) {
    const blogSite = blogSame ? siteUrl : config.blog.site_url!;
    const isBlog = (u: string) => matchesPage(blogHomeRe, u) || matchesPage(blogPostsRe, u);
    const [bCur, bPrev] = blogSame
      ? [pagesCur, pagesPrev]
      : await Promise.all([
          runQuery(blogSite, cur.from, cur.to, ["page"], { dataState }),
          runQuery(blogSite, prev.from, prev.to, ["page"], { dataState }),
        ]);
    const blogCur = blogSame ? bCur.filter((r) => isBlog(r.keys?.[0] ?? "")) : bCur;
    const blogPrev = blogSame ? bPrev.filter((r) => isBlog(r.keys?.[0] ?? "")) : bPrev;
    const posts = rankRows(
      blogCur.filter((r) => matchesPage(blogPostsRe, r.keys?.[0] ?? "")),
      blogPrev.filter((r) => matchesPage(blogPostsRe, r.keys?.[0] ?? ""))
    );
    blog = {
      siteUrl: blogSite,
      sameProperty: blogSame,
      current: toTotals(blogCur),
      previous: toTotals(blogPrev),
      // Notas del blog ordenadas por impresiones (a pedido de Martín).
      topPosts: byImpressions(posts, 10),
    };
  }

  // ── Oportunidades: keywords no de marca en posiciones 4–15 con muchas impresiones y CTR por debajo
  // de lo esperable para su posición. Se estima cuántos clics más traerían en el top 3.
  const brandRe = compileRegex(brandRegex, "i");
  const mainPage = new Map<string, { page: string; impressions: number }>();
  for (const r of queryPages) {
    const [query, page] = [r.keys?.[0] ?? "", r.keys?.[1] ?? ""];
    const best = mainPage.get(query);
    if (!best || (r.impressions ?? 0) > best.impressions) mainPage.set(query, { page, impressions: r.impressions ?? 0 });
  }
  const candidates = (minImpressions: number) =>
    queriesCur
      .filter((r) => {
        const query = r.keys?.[0] ?? "";
        const position = r.position ?? 0;
        return (
          (r.impressions ?? 0) >= minImpressions &&
          position >= 3.5 &&
          position <= 15.5 &&
          (r.ctr ?? 0) < expectedCtr(position) &&
          !(brandRe && brandRe.test(query))
        );
      })
      .map((r) => {
        const query = r.keys?.[0] ?? "";
        const impressions = r.impressions ?? 0;
        const clicks = r.clicks ?? 0;
        return {
          query,
          page: mainPage.get(query)?.page ?? null,
          clicks,
          impressions,
          ctr: r.ctr ?? 0,
          position: r.position ?? 0,
          expectedCtr: expectedCtr(r.position ?? 0),
          potentialClicks: Math.max(0, Math.round(impressions * TOP3_CTR - clicks)),
        };
      })
      .sort((a, b) => b.potentialClicks - a.potentialClicks);
  let opportunities = candidates(100);
  if (opportunities.length < 5) opportunities = candidates(30);

  return {
    siteUrl,
    from,
    to,
    isCurrentMonth,
    periods,
    totals,
    daily: daily
      .map((r) => ({ date: r.keys?.[0] ?? "", ...toTotals([r]) }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    monthly: monthlyFromDaily(trend, isCurrentMonth ? monthKey : null),
    brand,
    brandError,
    queries: {
      count: { current: queriesCur.length, previous: queriesPrev.length },
      top: topByImpressions,
      topBrand,
      topNonBrand,
      anonymizedClicksShare: totals.current.clicks > 0 ? Math.max(0, 1 - identifiedClicks / totals.current.clicks) : 0,
    },
    // Páginas ordenadas por impresiones (a pedido de Martín).
    pages: { top: byImpressions(pageRows, KEYWORD_ROWS), segments },
    blog,
    devices: breakdown(devicesCur, devicesPrev, (k) => DEVICE_LABELS[k] ?? k, 5),
    countries: breakdown(countriesCur, countriesPrev, countryName, 10),
    opportunities: opportunities.slice(0, 15),
  };
}

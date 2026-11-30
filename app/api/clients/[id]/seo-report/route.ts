import { NextResponse } from "next/server";
import { endOfMonth, format, startOfMonth } from "date-fns";

import { createClient } from "@/lib/supabase/server";
import { canAccessClient } from "@/lib/auth/roles";
import { withCache, THREE_HOURS_SECONDS } from "@/lib/cache/withCache";
import { isMonthFromStart, resolveStartMonth } from "@/lib/reporting/reportWindow";
import { fetchSeoMonthlyReport } from "@/lib/gsc/seoReport";
import type { GSCConfig } from "@/lib/types";

// GET /api/clients/[id]/seo-report?month=yyyy-MM
//
// Datos del mes para la página "SEO" del informe (ver components/admin/reporting/SeoReport.tsx),
// desde Search Console con la propiedad elegida en el Admin. Mismo patrón de auth, "hoy en Buenos
// Aires" y cache que google-ads-summary: mes en curso 3 h fijas; mes cerrado, la heurística de
// withCache por antigüedad de `to` (30 min los primeros días después del cierre, 24 h después).
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: clientId } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email || !(await canAccessClient(supabase, user.email, clientId))) {
    return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  }

  const { data: source } = await supabase
    .from("data_sources")
    .select("config")
    .eq("client_id", clientId)
    .eq("source_type", "search_console")
    .maybeSingle();
  const config = source?.config as (GSCConfig & { start_month?: string }) | undefined;
  if (!config?.site_url) {
    return NextResponse.json({ error: "Search Console no está configurado para este cliente." }, { status: 404 });
  }

  const today = todayInBuenosAires();
  const match = new URL(request.url).searchParams.get("month")?.match(/^(\d{4})-(\d{2})$/);
  const monthStart = match ? new Date(Number(match[1]), Number(match[2]) - 1, 1) : startOfMonth(today);
  const monthKey = format(monthStart, "yyyy-MM");
  if (monthStart > today || !isMonthFromStart(monthKey, resolveStartMonth(config))) {
    return NextResponse.json({ error: "Este mes todavía no está disponible." }, { status: 403 });
  }
  const isCurrentMonth = monthKey === format(today, "yyyy-MM");
  const from = format(monthStart, "yyyy-MM-dd");
  const to = format(isCurrentMonth ? today : endOfMonth(monthStart), "yyyy-MM-dd");

  try {
    const report = await withCache(
      {
        clientId,
        source: "search_console",
        query: "seoMonthlyReport:v7",
        params: {
          siteUrl: config.site_url,
          blog: config.blog ?? null,
          brandRegex: config.brand_regex ?? null,
          homePageRegex: config.home_page_regex ?? null,
          from,
          to,
        },
        ...(isCurrentMonth ? { ttlSeconds: THREE_HOURS_SECONDS } : {}),
      },
      () => fetchSeoMonthlyReport(config, from, to, isCurrentMonth)
    );
    return NextResponse.json(report);
  } catch (error) {
    console.error("[seo-report] Error:", error);
    const raw = error instanceof Error ? error.message : String(error);
    if (/permission|forbidden|not.*verified|403/i.test(raw)) {
      return NextResponse.json(
        {
          error:
            `No hay acceso a la propiedad ${config.site_url} de Search Console. El cliente tiene que agregar a ` +
            `access@crabsense.com como usuario de la propiedad.`,
        },
        { status: 403 }
      );
    }
    return NextResponse.json({ error: raw.slice(0, 300) || "No se pudieron cargar los datos de Search Console." }, { status: 502 });
  }
}

function todayInBuenosAires(): Date {
  const isoDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  return new Date(`${isoDate}T00:00:00`);
}

import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { Card, CardContent } from "@/components/ui/card";
import { getClientLogoUrl } from "@/lib/reporting/clientLogo";
import { ReportBody } from "@/components/admin/reporting/ReportBody";
import { resolveStartMonth } from "@/lib/reporting/reportWindow";
import { latestMetaExcelMonth } from "@/lib/reporting/metaExcelStore";
import type { MetaAdsConfig } from "@/lib/types";
import { ReportWithSidebar, type ReportPlatform } from "@/components/admin/reporting/ReportSidebar";

// Armado común de las páginas de reporte (Server Component): una página por hoja (Resumen general /
// Meta Ads / Google Ads / SEO), con el mismo encabezado (logo + título) y el menú lateral, que linkea
// entre ellas. Rutas: admin (/admin/clients/[id]/reporting/{resumen,calendario,google-ads}) y vista
// del cliente (/[clientSlug]/reporting = Resumen general, /meta-ads, /google-ads).

export async function ReportPage({
  clientId,
  clientName,
  platform,
  hrefs,
  month,
  showRecommendations,
  title,
  backButton,
  emptyState,
}: {
  clientId: string;
  clientName: string;
  platform: ReportPlatform;
  hrefs: Record<ReportPlatform, string>;
  month?: string;
  showRecommendations: boolean;
  /** Título grande del encabezado (nombre del cliente en el admin, "Calendario de inversión" en la vista del cliente). */
  title: string;
  backButton?: ReactNode;
  /** Qué mostrar si el cliente no tiene NINGUNA plataforma configurada. */
  emptyState: ReactNode;
}) {
  const supabase = await createClient();
  const { data: sources } = await supabase
    .from("data_sources")
    .select("source_type, config")
    .eq("client_id", clientId)
    .in("source_type", ["meta_ads", "google_ads", "search_console"]);
  const platforms = (["meta_ads", "google_ads"] as const).filter((p) => sources?.some((s) => s.source_type === p));
  // SEO: página propia con los datos de Search Console (no entra en el Resumen general).
  const scConfig = sources?.find((s) => s.source_type === "search_console")?.config as
    | { site_url?: string; start_month?: string }
    | undefined;
  const hasSeo = Boolean(scConfig?.site_url);
  // Mes desde el cual se toman los datos de cada fuente (elegido en el Admin). Sólo viaja el mes al
  // cliente, nunca la config completa (tiene el token de Meta).
  const startMonths = {
    meta_ads: resolveStartMonth(sources?.find((s) => s.source_type === "meta_ads")?.config as { start_month?: string } | undefined),
    google_ads: resolveStartMonth(sources?.find((s) => s.source_type === "google_ads")?.config as { start_month?: string } | undefined),
    seo: resolveStartMonth(scConfig),
  };

  // Meta Ads en modo Excel (sin Ad Account ID, ver lib/reporting/metaExcelImport.ts): sin ?month,
  // el reporte abre en el último mes cargado — el mes en curso casi nunca tiene export todavía.
  const metaConfig = sources?.find((s) => s.source_type === "meta_ads")?.config as MetaAdsConfig | undefined;
  const initialMonth = month ?? (metaConfig && !metaConfig.ad_account_id ? ((await latestMetaExcelMonth(clientId)) ?? undefined) : undefined);

  // Si la página pedida no está disponible para el cliente, se va al Resumen general (o a SEO si
  // el cliente sólo tiene Search Console).
  const available =
    platform === "summary" ? platforms.length > 0 : platform === "seo" ? hasSeo : platforms.includes(platform);
  if (!available && (platforms.length > 0 || hasSeo)) {
    const target = platforms.length > 0 ? hrefs.summary : hrefs.seo;
    redirect(month ? `${target}?month=${month}` : target);
  }

  const logoUrl = await getClientLogoUrl(clientId);
  const header = (
    <div className="flex items-center gap-4">
      {backButton}
      {logoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logoUrl} alt={`Logo de ${clientName}`} className="h-14 max-w-[180px] object-contain" />
      )}
      <div>
        <p className="text-sm text-muted-foreground">Reporting</p>
        <h1 className="text-2xl font-semibold text-foreground">{title}</h1>
      </div>
    </div>
  );

  if (platforms.length === 0 && !hasSeo) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">{emptyState}</CardContent>
        </Card>
      </div>
    );
  }

  return (
    <ReportWithSidebar platforms={platforms} hasSeo={hasSeo} current={platform} hrefs={hrefs} header={header}>
      <ReportBody
        clientId={clientId}
        platform={platform}
        initialMonth={initialMonth}
        showRecommendations={showRecommendations}
        platforms={platforms}
        startMonths={startMonths}
        hrefs={hrefs}
      />
    </ReportWithSidebar>
  );
}

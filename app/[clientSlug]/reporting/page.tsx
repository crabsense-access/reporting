import { resolveClientAccess } from "@/lib/auth/resolveClientAccess";
import { ReportPage } from "@/components/admin/reporting/ReportPage";

// Resumen general del informe para los usuarios del cliente (client_users): portada del informe, a
// donde los manda /auth/callback después del login (ver lib/auth/roles.ts). Consolida Meta Ads y
// Google Ads (ver SummaryReport.tsx); desde el menú se pasa al reporte de cada plataforma.
export default async function ClientSummaryReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ clientSlug: string }>;
  searchParams: Promise<{ month?: string }>;
}) {
  const { clientSlug } = await params;
  const { month } = await searchParams;
  const { client, isAdminViewing } = await resolveClientAccess(clientSlug);

  return (
    <ReportPage
      clientId={client.id}
      clientName={client.name}
      platform="summary"
      hrefs={{
        summary: `/${clientSlug}/reporting`,
        meta_ads: `/${clientSlug}/reporting/meta-ads`,
        google_ads: `/${clientSlug}/reporting/google-ads`,
        seo: `/${clientSlug}/reporting/seo`,
      }}
      month={month}
      showRecommendations={isAdminViewing}
      title="Resumen general"
      emptyState={
        <p className="text-sm text-muted-foreground">
          Todavía no hay datos disponibles para este reporte. Tu agencia te va a avisar cuando esté listo.
        </p>
      }
    />
  );
}

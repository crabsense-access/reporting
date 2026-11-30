import { getGSCOAuthClient } from "@/lib/gsc/client";
import { formatSearchConsoleSite } from "@/lib/gsc/config";

export interface SearchConsoleSiteOption {
  /** Site URL tal cual la devuelve Search Console (sc-domain:ejemplo.com o https://www.ejemplo.com/). */
  siteUrl: string;
  /** siteOwner / siteFullUser / siteRestrictedUser / siteUnverifiedUser. */
  permissionLevel: string;
  /** false si access@crabsense.com no tiene permisos verificados (no se pueden leer datos). */
  available: boolean;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
let cache: { at: number; sites: SearchConsoleSiteOption[] } | null = null;

/** Propiedades de Search Console a las que tiene acceso access@crabsense.com, para el combo del Admin. */
export async function listAccessibleSearchConsoleSites(
  { force = false }: { force?: boolean } = {}
): Promise<SearchConsoleSiteOption[]> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.sites;

  const { data } = await getGSCOAuthClient().sites.list();
  const sites = (data.siteEntry ?? [])
    .filter((entry): entry is { siteUrl: string; permissionLevel?: string | null } => Boolean(entry.siteUrl))
    .map((entry) => {
      const permissionLevel = entry.permissionLevel ?? "";
      return { siteUrl: entry.siteUrl, permissionLevel, available: permissionLevel !== "siteUnverifiedUser" };
    })
    .sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      return formatSearchConsoleSite(a.siteUrl).localeCompare(formatSearchConsoleSite(b.siteUrl), "es", { sensitivity: "base" });
    });

  cache = { at: Date.now(), sites };
  return sites;
}

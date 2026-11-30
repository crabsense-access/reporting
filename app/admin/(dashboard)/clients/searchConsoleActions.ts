"use server";

import { createClient } from "@/lib/supabase/server";
import { isAdminEmail } from "@/lib/auth/roles";
import { listAccessibleSearchConsoleSites, type SearchConsoleSiteOption } from "@/lib/gsc/sites";

/** Lista para el combo de Search Console del Admin las propiedades a las que tiene acceso access@crabsense.com. */
export async function listSearchConsoleSitesAction(
  force = false
): Promise<{ data: SearchConsoleSiteOption[]; error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email || !(await isAdminEmail(supabase, user.email))) {
    return { data: [], error: "No autorizado." };
  }

  try {
    return { data: await listAccessibleSearchConsoleSites({ force }), error: null };
  } catch (error) {
    console.error("[search-console-sites] Error:", error);
    const raw = error instanceof Error ? error.message : String(error);
    const message = /insufficient|scope|unauthorized_client|invalid_grant/i.test(raw)
      ? "el token de access@crabsense.com no tiene permiso de Search Console. Generá GSC_REFRESH_TOKEN con scripts/get-gsc-refresh-token.mjs y cargalo en las variables de entorno."
      : raw.slice(0, 300);
    return { data: [], error: `No se pudieron cargar las propiedades de Search Console: ${message}` };
  }
}

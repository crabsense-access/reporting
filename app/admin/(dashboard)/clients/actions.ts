"use server";

import { revalidatePath, revalidateTag } from "next/cache";

import { createClient } from "@/lib/supabase/server";
import { slugify } from "@/lib/utils";
import { fetchSheetChartData, SheetChartError } from "@/lib/reporting/googleSheetChart";
import { removeClientLogo, uploadClientLogo } from "@/lib/reporting/clientLogo";
import { isAdminEmail, normalizeEmail } from "@/lib/auth/roles";
import { clearStoredInsights } from "@/lib/reports/insightStore";
import type { Client, GA4Config, GoogleAdsConfig, GSCConfig, MetaAdsConfig } from "@/lib/types";

interface ActionResult<T = null> {
  data: T;
  error: string | null;
}

interface CreateClientInput {
  name: string;
  ga4: GA4Config | null;
  searchConsole: GSCConfig | null;
  googleAds: GoogleAdsConfig | null;
  metaAds: MetaAdsConfig | null;
  userEmails: string[];
}

export async function createClientAction(
  input: CreateClientInput
): Promise<ActionResult<Client | null>> {
  const supabase = await createClient();

  const baseSlug = slugify(input.name) || "cliente";
  let slug = baseSlug;
  let attempt = 1;
  for (;;) {
    const { data: existing } = await supabase
      .from("clients")
      .select("id")
      .eq("slug", slug)
      .maybeSingle();
    if (!existing) break;
    attempt += 1;
    slug = `${baseSlug}-${attempt}`;
  }

  const { data: client, error: clientError } = await supabase
    .from("clients")
    .insert({ name: input.name, slug })
    .select()
    .single();

  if (clientError || !client) {
    return { data: null, error: clientError?.message ?? "No se pudo crear el cliente" };
  }

  if (input.ga4) {
    const { error: dataSourceError } = await supabase.from("data_sources").insert({
      client_id: client.id,
      source_type: "ga4",
      connection_type: "service_account",
      config: input.ga4,
    });

    if (dataSourceError) {
      return { data: null, error: dataSourceError.message };
    }
  }

  if (input.searchConsole) {
    const { error: gscError } = await supabase.from("data_sources").insert({
      client_id: client.id,
      source_type: "search_console",
      connection_type: "service_account",
      config: input.searchConsole,
    });

    if (gscError) {
      return { data: null, error: gscError.message };
    }
  }

  if (input.googleAds) {
    const { error: googleAdsError } = await supabase.from("data_sources").insert({
      client_id: client.id,
      source_type: "google_ads",
      connection_type: "oauth_agency",
      config: input.googleAds,
    });

    if (googleAdsError) {
      return { data: null, error: googleAdsError.message };
    }
  }

  if (input.metaAds) {
    const { error: metaAdsError } = await supabase.from("data_sources").insert({
      client_id: client.id,
      source_type: "meta_ads",
      connection_type: "oauth_agency",
      config: input.metaAds,
    });

    if (metaAdsError) {
      return { data: null, error: metaAdsError.message };
    }
  }

  const emails = [...new Set(input.userEmails.map(normalizeEmail).filter(Boolean))];
  if (emails.length > 0) {
    const { error: usersError } = await supabase
      .from("client_users")
      .insert(emails.map((email) => ({ client_id: client.id, email })));
    if (usersError) {
      return { data: null, error: usersError.message };
    }
  }

  revalidatePath("/admin/clients");
  return { data: client, error: null };
}

export async function updateClientNameAction(
  clientId: string,
  name: string
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.from("clients").update({ name }).eq("id", clientId);
  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath("/admin/clients");
  return { data: null, error: error?.message ?? null };
}

export async function saveGA4ConfigAction(
  clientId: string,
  dataSourceId: string | null,
  config: GA4Config | null
): Promise<ActionResult> {
  const supabase = await createClient();

  if (!config) {
    if (dataSourceId) {
      const { error } = await supabase.from("data_sources").delete().eq("id", dataSourceId);
      revalidatePath(`/admin/clients/${clientId}`);
      revalidatePath("/admin/clients");
      return { data: null, error: error?.message ?? null };
    }
    return { data: null, error: null };
  }

  const { error } = dataSourceId
    ? await supabase.from("data_sources").update({ config }).eq("id", dataSourceId)
    : await supabase.from("data_sources").insert({
        client_id: clientId,
        source_type: "ga4",
        connection_type: "service_account",
        config,
      });

  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath("/admin/clients");
  return { data: null, error: error?.message ?? null };
}

export async function addClientUserAction(
  clientId: string,
  email: string
): Promise<ActionResult> {
  const normalized = normalizeEmail(email);
  if (!normalized.includes("@")) {
    return { data: null, error: "Ingresá un email válido." };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("client_users")
    .insert({ client_id: clientId, email: normalized });
  revalidatePath(`/admin/clients/${clientId}`);
  if (error?.code === "23505") {
    return { data: null, error: "Ese email ya tiene acceso a este cliente." };
  }
  return { data: null, error: error?.message ?? null };
}

export async function removeClientUserAction(
  id: string,
  clientId: string
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.from("client_users").delete().eq("id", id);
  revalidatePath(`/admin/clients/${clientId}`);
  return { data: null, error: error?.message ?? null };
}

// Crea, actualiza o borra el data_source de Search Console de un cliente
// según corresponda: config === null borra el registro (toggle apagado);
// si no, hace upsert según haya o no un dataSourceId existente.
export async function saveSearchConsoleConfigAction(
  clientId: string,
  dataSourceId: string | null,
  config: GSCConfig | null
): Promise<ActionResult> {
  const supabase = await createClient();

  if (!config) {
    if (dataSourceId) {
      const { error } = await supabase.from("data_sources").delete().eq("id", dataSourceId);
      revalidatePath(`/admin/clients/${clientId}`);
      revalidatePath("/admin/clients");
      return { data: null, error: error?.message ?? null };
    }
    return { data: null, error: null };
  }

  const { error } = dataSourceId
    ? await supabase.from("data_sources").update({ config }).eq("id", dataSourceId)
    : await supabase.from("data_sources").insert({
        client_id: clientId,
        source_type: "search_console",
        connection_type: "service_account",
        config,
      });

  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath("/admin/clients");
  return { data: null, error: error?.message ?? null };
}

export async function saveGoogleAdsConfigAction(
  clientId: string,
  dataSourceId: string | null,
  config: GoogleAdsConfig | null
): Promise<ActionResult> {
  const supabase = await createClient();

  if (!config) {
    if (dataSourceId) {
      const { error } = await supabase.from("data_sources").delete().eq("id", dataSourceId);
      revalidatePath(`/admin/clients/${clientId}`);
      revalidatePath("/admin/clients");
      return { data: null, error: error?.message ?? null };
    }
    return { data: null, error: null };
  }

  const { error } = dataSourceId
    ? await supabase.from("data_sources").update({ config }).eq("id", dataSourceId)
    : await supabase.from("data_sources").insert({
        client_id: clientId,
        source_type: "google_ads",
        connection_type: "oauth_agency",
        config,
      });

  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath("/admin/clients");
  return { data: null, error: error?.message ?? null };
}

// El campo system_user_token nunca viaja desde el server al cliente en
// initialConfig (ver page.tsx, que lo redacta antes de pasarlo al form), así
// que el form no puede simplemente reenviar el config completo: distingue
// "no toqué el token" (tokenUpdate === null, se preserva el que ya había en
// la fila) de "borralo" ({ clear: true }) y "guardá este nuevo" ({ value }).
export async function saveMetaAdsConfigAction(
  clientId: string,
  dataSourceId: string | null,
  config: Omit<MetaAdsConfig, "system_user_token"> | null,
  tokenUpdate: { value: string } | { clear: true } | null = null
): Promise<ActionResult> {
  const supabase = await createClient();

  if (!config) {
    if (dataSourceId) {
      const { error } = await supabase.from("data_sources").delete().eq("id", dataSourceId);
      revalidatePath(`/admin/clients/${clientId}`);
      revalidatePath("/admin/clients");
      return { data: null, error: error?.message ?? null };
    }
    return { data: null, error: null };
  }

  let systemUserToken: string | undefined;
  if (tokenUpdate && "value" in tokenUpdate) {
    systemUserToken = tokenUpdate.value;
  } else if (tokenUpdate && "clear" in tokenUpdate) {
    systemUserToken = undefined;
  } else if (dataSourceId) {
    const { data: existing } = await supabase
      .from("data_sources")
      .select("config")
      .eq("id", dataSourceId)
      .single();
    systemUserToken = (existing?.config as MetaAdsConfig | null)?.system_user_token;
  }

  const fullConfig: MetaAdsConfig = {
    ...config,
    ...(systemUserToken ? { system_user_token: systemUserToken } : {}),
  };
  // oauth_client: el cliente tiene su propio System User token guardado acá.
  // oauth_agency: no hay token propio, se sigue usando el token de agencia
  // compartido (env var) como fallback — ver fetchMetaGraphApi.
  const connectionType = systemUserToken ? "oauth_client" : "oauth_agency";

  const { error } = dataSourceId
    ? await supabase
        .from("data_sources")
        .update({ config: fullConfig, connection_type: connectionType })
        .eq("id", dataSourceId)
    : await supabase.from("data_sources").insert({
        client_id: clientId,
        source_type: "meta_ads",
        connection_type: connectionType,
        config: fullConfig,
      });

  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath("/admin/clients");
  return { data: null, error: error?.message ?? null };
}

/**
 * Botón "Copiar" del token de Meta Ads: devuelve el System User token guardado para que el admin
 * lo pueda copiar al portapapeles. Sólo admins (el token nunca se manda al browser en initialConfig).
 */
export async function getMetaAdsTokenAction(dataSourceId: string): Promise<ActionResult<string | null>> {
  const authError = await assertAdmin();
  if (authError) return { data: null, error: authError };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("data_sources")
    .select("config")
    .eq("id", dataSourceId)
    .eq("source_type", "meta_ads")
    .single();
  if (error) return { data: null, error: error.message };

  const token = (data?.config as MetaAdsConfig | null)?.system_user_token ?? null;
  if (!token) return { data: null, error: "No hay token guardado para este cliente." };
  return { data: token, error: null };
}

/**
 * "Probar Sheet" del acordeón de Meta Ads: baja el Google Sheet y devuelve un resumen de cómo se
 * va a interpretar (sin guardar nada), para que el admin confirme antes de guardar.
 */
export async function previewSheetChartAction(
  url: string
): Promise<ActionResult<{ rows: number; series: string[]; kind: "line" | "bar"; xLabel: string } | null>> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { data: null, error: "No autorizado." };

  try {
    const chart = await fetchSheetChartData(url);
    return {
      data: { rows: chart.labels.length, series: chart.series.map((s) => s.name), kind: chart.kind, xLabel: chart.xLabel },
      error: null,
    };
  } catch (error) {
    return {
      data: null,
      error: error instanceof SheetChartError ? error.message : "No se pudo leer el Google Sheet.",
    };
  }
}

/** Sólo admins pueden cambiar el logo (el upload usa la service role key, que saltea RLS). */
async function assertAdmin(): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email || !(await isAdminEmail(supabase, user.email))) return "No autorizado.";
  return null;
}

export async function uploadClientLogoAction(clientId: string, formData: FormData): Promise<ActionResult<string | null>> {
  const authError = await assertAdmin();
  if (authError) return { data: null, error: authError };
  const file = formData.get("logo");
  if (!(file instanceof File) || file.size === 0) return { data: null, error: "Elegí un archivo." };
  try {
    const url = await uploadClientLogo(clientId, file);
    revalidatePath(`/admin/clients/${clientId}`, "layout");
    revalidatePath("/", "layout");
    return { data: url, error: null };
  } catch (error) {
    return { data: null, error: error instanceof Error ? error.message : "No se pudo subir el logo." };
  }
}

export async function removeClientLogoAction(clientId: string): Promise<ActionResult> {
  const authError = await assertAdmin();
  if (authError) return { data: null, error: authError };
  try {
    await removeClientLogo(clientId);
    revalidatePath(`/admin/clients/${clientId}`, "layout");
    revalidatePath("/", "layout");
    return { data: null, error: null };
  } catch (error) {
    return { data: null, error: error instanceof Error ? error.message : "No se pudo quitar el logo." };
  }
}

/**
 * Botón "Regenerar insights de IA" del detalle del cliente: borra los insights guardados para
 * siempre (tabla chart_insight_cache, ver lib/reports/insightStore.ts) y vacía el cache de Next
 * del cliente (tag `client:${id}`, ver lib/cache/withCache.ts), así la próxima vez que se abra
 * el informe Claude los vuelve a generar. Sólo admins.
 */
export async function clearClientInsightsAction(clientId: string): Promise<ActionResult<number>> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email || !(await isAdminEmail(supabase, user.email))) {
    return { data: 0, error: "No autorizado." };
  }
  try {
    const deleted = await clearStoredInsights(clientId);
    revalidateTag(`client:${clientId}`);
    return { data: deleted, error: null };
  } catch (error) {
    return { data: 0, error: error instanceof Error ? error.message : "No se pudieron borrar los insights." };
  }
}

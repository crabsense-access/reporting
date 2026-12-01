import { createHash } from "crypto";

import { createAdminClient } from "@/lib/supabase/admin";
import { stableStringify } from "@/lib/cache/withCache";

// Cache PERSISTENTE (tabla chart_insight_cache, ver supabase/migrations/0006_chart_insight_cache.sql)
// para los insights de IA de meses cerrados: se generan una sola vez y se reutilizan para siempre.
// Cualquier error de la base (ej. la migración todavía no se corrió) NO rompe el insight: se loguea
// y la ruta sigue con el cache de withCache como antes.

const TABLE = "chart_insight_cache";

export function metricsHash(metrics: unknown): string {
  return createHash("sha256").update(stableStringify(metrics)).digest("hex");
}

export async function getStoredInsight(clientKey: string, chart: string, hash: string): Promise<unknown | null> {
  try {
    const { data, error } = await createAdminClient()
      .from(TABLE)
      .select("response")
      .eq("client_key", clientKey)
      .eq("chart", chart)
      .eq("metrics_hash", hash)
      .maybeSingle();
    if (error) {
      console.error(`[insightStore] lectura falló: ${error.message}`);
      return null;
    }
    return data?.response ?? null;
  } catch (error) {
    console.error("[insightStore] lectura falló:", error);
    return null;
  }
}

export async function storeInsight(clientKey: string, chart: string, hash: string, response: unknown): Promise<void> {
  try {
    const { error } = await createAdminClient()
      .from(TABLE)
      .upsert({ client_key: clientKey, chart, metrics_hash: hash, response }, { onConflict: "client_key,chart,metrics_hash" });
    if (error) console.error(`[insightStore] escritura falló: ${error.message}`);
  } catch (error) {
    console.error("[insightStore] escritura falló:", error);
  }
}

/** Borra todos los insights guardados de un cliente (botón "Regenerar insights de IA" del Admin). */
export async function clearStoredInsights(clientId: string): Promise<number> {
  const { data, error } = await createAdminClient().from(TABLE).delete().eq("client_key", clientId).select("id");
  if (error) throw new Error(error.message);
  return data?.length ?? 0;
}

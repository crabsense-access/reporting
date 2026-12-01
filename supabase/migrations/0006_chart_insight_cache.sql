-- ============================================================================
-- Cache persistente de insights de IA (diciembre 2026)
--
-- Los insights de Claude de un MES CERRADO se guardan acá una sola vez y se
-- reutilizan para siempre (no vencen, no dependen del Data Cache de Vercel ni
-- de los deploys). El mes en curso sigue con el cache de 3 h de withCache.
--
-- Clave: cliente + gráfico + hash SHA-256 de las métricas que se le mandan a
-- Claude. Si cambian los números o el formato de las métricas, cambia el hash
-- y se genera un insight nuevo.
--
-- Sólo la usa el servidor con la service role key (RLS activado y sin
-- policies = nadie más puede leer ni escribir).
--
-- Se aplica una sola vez desde el SQL Editor de Supabase. Es idempotente.
-- ============================================================================

create table if not exists chart_insight_cache (
  id uuid primary key default gen_random_uuid(),
  client_key text not null,
  chart text not null,
  metrics_hash text not null,
  response jsonb not null,
  created_at timestamptz not null default now(),
  unique (client_key, chart, metrics_hash)
);

create index if not exists chart_insight_cache_client_key_idx on chart_insight_cache (client_key);

alter table chart_insight_cache enable row level security;

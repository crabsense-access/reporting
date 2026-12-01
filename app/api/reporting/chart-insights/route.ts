import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { canAccessClient, isAdminEmail, isAdminOrClientUser } from "@/lib/auth/roles";
import { withCache, LONG_TTL_SECONDS, THREE_HOURS_SECONDS } from "@/lib/cache/withCache";
import { getStoredInsight, metricsHash, storeInsight } from "@/lib/reports/insightStore";
import { generateCampaignHighlights, generateChartInsight, generateChartInsightsByType, generateRecommendations } from "@/lib/reports/chartInsights";
import { isAnthropicPaused } from "@/lib/anthropic/client";
import {
  AUDIENCE_FALLBACKS,
  CAMPAIGN_HIGHLIGHTS_FALLBACK,
  INVESTMENT_TREND_FALLBACK,
  LEADS_BY_TYPE_FALLBACK,
  PLACEMENTS_FALLBACK,
  REGIONS_FALLBACKS,
  HOURLY_PERFORMANCE_FALLBACK,
  WEEKDAY_PERFORMANCE_FALLBACK,
  VIDEO_RETENTION_FALLBACK,
  RECOMMENDATIONS_FALLBACK,
} from "@/lib/reports/chartInsightFallbacks";

// POST /api/reporting/chart-insights
//
// Genera con Claude la leyenda de "hallazgos principales" (titular + texto +
// cifras destacadas) para un gráfico del calendario de inversión, a partir
// de las métricas que ya calculó el cliente — ver lib/reports/chartInsights.ts.
// No está anidada bajo /api/clients/[id] porque hoy trabaja sobre datos de
// prueba, iguales para cualquier cliente; el día que el calendario use datos
// reales de Meta Ads, esta ruta puede empezar a recibir clientId sin que el
// contrato con el front cambie.
//
// No pasa por el middleware (que solo protege /admin/*), así que re-chequea
// admin acá mismo — mismo patrón que app/api/clients/[id]/reporting-metrics.
//
// Cache: el body puede traer monthIsComplete (true cuando el mes consultado en el Calendario ya
// terminó — ver isCurrentMonth en InvestmentCalendar.tsx). SIEMPRE se cachea (ver
// lib/cache/withCache.ts, mismo mecanismo que ya usan GA4/Search Console/Meta Ads), pero con dos
// TTL distintos: un mes cerrado no le va a cambiar el texto a Claude nunca más, así que se cachea
// con el TTL largo normal de withCache (LONG_TTL_SECONDS); un mes en curso sí puede cambiar
// durante el día a medida que entran nuevos leads — antes esas respuestas NUNCA se cacheaban (se
// le pedía a Claude en cada carga de página), pero Martín pidió cachearlas también, con un TTL
// FIJO de 3 horas (THREE_HOURS_SECONDS) en vez de no cachear nada — mismo criterio que la data
// real del Calendario (ver fetchRealInvestmentCalendarDataCached en metaInvestmentData.ts).

const CHART_INSTRUCTIONS: Record<string, string> = {
  // ─── SEO (Search Console) — ver components/admin/reporting/SeoReport.tsx ───
  "seo-summary":
    'Estás mirando el "Resumen del mes" del reporte de SEO de un cliente, con datos de Google Search ' +
    "Console (búsqueda web orgánica): clics, impresiones, CTR y posición media del mes, comparados con " +
    "los mismos días del mes anterior y del mismo mes del año anterior (si no hay datos del año anterior " +
    "viene null). La posición media es un promedio ponderado por impresiones: más baja es mejor, y puede " +
    "empeorar cuando el sitio empieza a aparecer en búsquedas nuevas. Si viene \"marca\", es la división " +
    "de clics entre búsquedas de la marca y el resto. Identificá el hallazgo principal del mes (crecimiento o " +
    "caída del tráfico orgánico y por qué, visibilidad, estacionalidad si la comparación anual lo sugiere) " +
    "y redactalo para que un cliente no técnico lo entienda de un vistazo. No hables de inversión ni de anuncios.",
  "seo-keywords":
    'Estás mirando el bloque "Keywords" del reporte de SEO de un cliente (Google Search Console), ' +
    "centrado en búsquedas de MARCA (incluyen el nombre de la marca) vs. SIN MARCA (el resto: la demanda " +
    "nueva que capta el sitio). \"division\" trae impresiones, clics, su % del total, CTR, posición y la " +
    "variación de clics vs. el mes anterior de Marca, Sin marca, las búsquedas que Google no detalla por " +
    "privacidad y el Total; \"evolucionMensual\" trae clics e impresiones de marca y sin marca por mes " +
    "(\"parcial\" = mes en curso, incompleto); y hay keywords principales de cada tipo. Identificá el " +
    "hallazgo principal sobre el peso y la evolución de la demanda sin marca frente a la de marca " +
    "(cuánto aporta cada una en impresiones y en clics, si la sin marca crece, qué keywords la explican) " +
    "y redactalo para que un cliente no técnico lo entienda de un vistazo. Si viene \"sinRegexDeMarca\", " +
    "comentá sólo las keywords principales.",
  "seo-pages":
    'Estás mirando el bloque "Páginas" del reporte de SEO de un cliente (Google Search Console): clics ' +
    "orgánicos por tipo de página (home, blog, resto del sitio) contra el mes anterior y las páginas con " +
    "más impresiones (con su variación de clics vs. el mes anterior). Las URLs vienen sin \"https://\". " +
    "Identificá el hallazgo principal (qué páginas o secciones concentran la visibilidad y el tráfico orgánico) " +
    "y redactalo para que un cliente no técnico lo entienda de un vistazo.",
  "seo-opportunities":
    'Estás mirando el bloque "Oportunidades" del reporte de SEO de un cliente (Google Search Console): ' +
    "keywords que no son de marca, en posiciones 4 a 15, con muchas impresiones y un CTR por debajo de lo " +
    "esperable para su posición, con la página que posiciona para cada una y una estimación de clics " +
    "extra si llegaran al top 3. Identificá el hallazgo principal (dónde está el mayor potencial y qué " +
    "tipo de mejora sugiere: título y meta description si el CTR es bajo para la posición, contenido si " +
    "la posición es baja) y redactalo para que un cliente no técnico lo entienda de un vistazo.",
  "google-ads-summary":
    'Estás mirando el "Resumen ejecutivo" del reporte de Google Ads de un cliente: inversión, ' +
    "impresiones, clics, compras, CPA, facturación, ROAS, ticket promedio y tasa de conversión del " +
    "mes según Google Ads. Algunos valores pueden venir en null si no aplican. Identificá el hallazgo " +
    "principal del mes (eficiencia de la inversión, retorno, conversión) y redactalo para que un " +
    "cliente no técnico lo entienda de un vistazo.",
  "entity-performance":
    'Estás mirando la tabla "Performance por campaña / grupo de anuncios / anuncio" del bloque ' +
    "Facturación de un cliente ecommerce: alcance, impresiones, clics, resultados, costo por " +
    "resultado, facturación, ROAS y ticket promedio del mes por cada entidad de la dimensión " +
    'elegida ("dimension" en los datos — el cliente puede cambiarla, así que el insight debe hablar ' +
    "de ESA dimensión: campañas, grupos de anuncios o anuncios). Identificá el hallazgo principal " +
    "(qué entidad genera más facturación, cuál tiene el mejor y el peor ROAS, si hay alguna con mucha " +
    "inversión y poca facturación) y redactalo para que un cliente no técnico lo entienda de un vistazo.",
  "general-summary":
    'Estás mirando el "Resumen general" del informe mensual de un cliente, que consolida sus ' +
    "plataformas de anuncios (Meta Ads y/o Google Ads): inversión total y, por plataforma, inversión, " +
    "% de la inversión total, resultados (en Meta, la suma de sus tipos de Resultado con su desglose; " +
    "en Google, las compras), costo por resultado, facturación y ROAS. Ojo: los resultados de cada " +
    "plataforma no siempre son el mismo tipo de conversión, así que compará eficiencia con cuidado " +
    "(y decilo si no son comparables). Si las plataformas usan monedas distintas, no sumes ni " +
    "compares montos directamente. Si una plataforma tiene esEcommerce false, no hables de su " +
    "facturación ni de su ROAS (no es un ecommerce). Identificá el hallazgo principal del mes (qué plataforma aporta " +
    "más resultados o facturación, cuál es más eficiente, cómo se reparte la inversión) y redactalo " +
    "para que un cliente no técnico lo entienda de un vistazo.",
  "general-monthly-evolution":
    'Estás mirando el bloque "Evolución mensual" del Resumen general de un cliente: Meta Ads y Google ' +
    "Ads SUMADOS, mes a mes (\"meses\", SÓLO meses completos), con inversión, resultados (todos los " +
    "tipos de Resultado de Meta + compras de Google), costo por resultado, impresiones, clics, " +
    "facturación, ticket promedio, ROAS y resultados por tipo (facturación, ticket y ROAS sólo de las " +
    "fuentes ecommerce; si esEcommerce es false no vienen y no hay que mencionarlos). Hacé foco en cómo cerró el último mes " +
    "completo (\"ultimoMesCompleto\") contra el mes anterior — usá " +
    "\"variacionUltimoMesCompletoVsAnterior\" — y, si suma contexto, en la tendencia de los meses " +
    "anteriores. No hables del mes en curso. Todo en UN SOLO insight con el formato pedido; en " +
    "highlights, las 2-4 variaciones más relevantes (en sus labels aclará el mes). Si las plataformas " +
    "usan monedas distintas, no hables de montos. Redactalo para que un cliente no técnico lo entienda " +
    "de un vistazo.",
  "google-ads-results":
    'Estás mirando el bloque "Resultados" del reporte de Google Ads de un cliente ecommerce: ' +
    "compras del mes y su evolución diaria, y la \"Performance de Resultados\" (tasa de conversión = " +
    "compras / clics, impresiones, clics y CTR; el alcance no lo informa Google Ads). Tenés también " +
    "la facturación, la inversión, el CPA y el ROAS del mes, y un desglose (\"desglose\") por la " +
    "dimensión indicada en \"desglosePor\" (campañas, grupos de anuncios o anuncios), con inversión, " +
    "impresiones, clics, compras, facturación, CPA, ROAS y tasa de conversión de cada uno. El campo " +
    "\"filtro\" indica si el cliente filtró el bloque por una campaña, grupo de anuncios o anuncio " +
    "(o \"Toda la cuenta\"): si hay filtro, el insight tiene que hablar de ESA selección. " +
    "Identificá el hallazgo principal sobre las compras y la conversión: qué campañas traen las " +
    "compras y la facturación (o qué grupos/anuncios, según el desglose), cuáles convierten mejor o " +
    "peor, si hay alguno con inversión y sin " +
    "compras, y cómo evolucionaron las compras en el mes. Redactalo para que un cliente no técnico " +
    "lo entienda de un vistazo.",
  "google-ads-billing":
    'Estás mirando el bloque "Facturación" del reporte de Google Ads de un cliente ecommerce: ' +
    "facturación (valor de las conversiones de compra reportadas por Google Ads), cantidad de " +
    "compras, ticket promedio y ROAS (facturación / inversión en Google Ads) del mes, con su " +
    "evolución diaria, y un desglose (\"desglose\") por la dimensión de \"desglosePor\" (campañas, " +
    "grupos de anuncios o anuncios). El campo \"filtro\" indica si el cliente filtró el bloque por una " +
    "campaña, grupo de anuncios o anuncio (o \"Toda la cuenta\"): si hay filtro, hablá de ESA " +
    "selección. Identificá el hallazgo principal (días de mayor facturación, cambios en el " +
    "ticket promedio, días con mejor o peor ROAS, relación entre inversión y facturación, qué " +
    "campañas/grupos/anuncios generan la facturación y con qué ROAS) y " +
    "redactalo para que un cliente no técnico lo entienda de un vistazo.",
  billing:
    'Estás mirando el bloque "Facturación" del calendario de inversión de un cliente ecommerce: ' +
    "facturación (valor de las compras reportadas por Meta Ads), cantidad de compras, ticket " +
    "promedio y ROAS (facturación / inversión) del mes, con su evolución diaria. Identificá el " +
    "hallazgo principal (días de mayor facturación, cambios en el ticket promedio, días con mejor o " +
    "peor ROAS, relación entre inversión y facturación) y redactalo para que un cliente no técnico " +
    "lo entienda de un vistazo.",
  "investment-trend":
    'Estás mirando el gráfico "Inversión y rendimiento por día" del calendario de inversión de un ' +
    "cliente de marketing digital: barras de inversión diaria + una línea de CPL o Leads diarios, " +
    "para el mes en curso. Identificá el hallazgo principal (tendencia, pico o valle, día más o menos " +
    "eficiente, etc.) y redactalo para que un cliente no técnico lo entienda de un vistazo.",
  "google-ads-investment-trend":
    'Estás mirando el gráfico "Inversión y rendimiento por día" del reporte de Google Ads de un ' +
    "cliente ecommerce: barras de compras diarias (los \"resultados\" de los datos son compras) + una " +
    "línea de costo por compra diario, para el mes elegido, con la inversión diaria. El campo " +
    "\"campania\" indica si se filtró por una campaña. Identificá el hallazgo principal (tendencia, " +
    "pico o valle, día más o menos eficiente, relación entre inversión y compras) y redactalo para " +
    "que un cliente no técnico lo entienda de un vistazo.",
  "google-ads-results-by-campaign":
    'Estás mirando el gráfico "Resultados por campaña" del reporte de Google Ads de un cliente ' +
    "ecommerce: barras apiladas de compras diarias por campaña + una línea de costo por compra de la " +
    "campaña elegida, para el mes. En los datos, cada elemento de \"porTipo\" es una CAMPAÑA (\"tipo\" " +
    "es el nombre de la campaña, \"leads\" son sus compras y \"cpl\" su costo por compra; \"Otras " +
    "campañas\" agrupa las de menor volumen). Para cada campaña del array \"porTipo\", identificá su " +
    "hallazgo propio (volumen de compras, eficiencia, participación) y redactalo para que un cliente " +
    "no técnico lo entienda de un vistazo, hablando de compras y costo por compra (no de leads). " +
    "Indicá además cuál de las campañas tiene mejor performance general.",
  "leads-by-type":
    'Estás mirando el gráfico "Resultados y costos por resultados por tipo de campaña" del calendario de inversión de un ' +
    "cliente de marketing digital: barras apiladas de leads diarios por tipo de campaña (Iniciaron " +
    "chat, Formulario Landing, Formulario Meta) + una línea de CPL del tipo elegido, para el mes en " +
    "curso. Para cada tipo de campaña del array \"porTipo\" de los datos, identificá su hallazgo " +
    "propio (volumen, eficiencia, participación) y redactalo para que un cliente no técnico lo " +
    "entienda de un vistazo. Indicá además cuál de los tipos tiene mejor performance general.",
  "google-ads-campaign-highlights":
    'Estás mirando el ranking de campañas del reporte de Google Ads de un cliente ecommerce ' +
    "(inversión, compras, costo por compra, facturación y ROAS por campaña). Ya se identificó cuál " +
    'es la campaña "mejor" (menor costo por compra) y cuál la "peor" (mayor costo por compra) del ' +
    "mes — redactá el hallazgo de cada una para que un cliente no técnico lo entienda de un vistazo, " +
    "hablando de compras y costo por compra (no de leads ni CPL).",
  "campaign-highlights":
    'Estás mirando el ranking de campañas reales de Meta Ads de un cliente (inversión, resultados ' +
    "y costo por resultado por campaña, con el nombre tal cual está en Meta y su estado actual). " +
    'Ya se identificó cuál es la campaña "mejor" (menor costo por resultado) y cuál la "peor" ' +
    "(mayor costo por resultado) del mes — redactá el hallazgo de cada una para que un cliente no " +
    "técnico lo entienda de un vistazo. Hablá de resultados y costo por resultado; no supongas qué " +
    "tipo de campaña es ni a qué audiencia apunta a partir del nombre si los datos no lo dicen.",
  "google-ads-hourly":
    'Estás mirando "Resultados por Horario" del reporte de Google Ads de un cliente ecommerce: ' +
    "inversión y costo por compra por hora del día (huso horario de la cuenta), sumando el mes, más un " +
    "resumen por franja horaria. En los datos, \"contactos\" son las compras y \"costoPorContacto\" el " +
    "costo por compra; el alcance no lo informa Google Ads (no lo menciones). El campo \"campania\" indica " +
    "si se filtró por una campaña. Identificá el hallazgo principal (en qué horas y franjas se concentran " +
    "las compras, cuáles son más y menos eficientes) y redactalo para que un cliente no técnico lo " +
    "entienda de un vistazo, hablando de compras y costo por compra (no de contactos ni leads).",
  "google-ads-regions":
    'Estás mirando "Ubicación geográfica" del reporte de Google Ads de un cliente ecommerce: ' +
    "inversión, impresiones, clics, compras y costo por compra del mes por provincia/región. En los " +
    "datos, \"resultados\" son las compras y \"cpl\" el costo por compra; el alcance no lo informa " +
    "Google Ads (no lo menciones). El campo \"campania\" indica si se filtró por una campaña. " +
    "Identificá el hallazgo principal (qué provincias concentran la inversión y las compras, cuáles " +
    "son más y menos eficientes) y redactalo para que un cliente no técnico lo entienda de un vistazo, " +
    "hablando de compras y costo por compra (no de leads ni CPL).",
  "google-ads-audience":
    'Estás mirando "Quién responde a los anuncios" del reporte de Google Ads de un cliente ecommerce: ' +
    "compras, inversión, costo por compra e impresiones del mes por rango etario (\"porEdad\") y por " +
    "género (\"porGenero\"), por separado — Google Ads no cruza edad con género, así que no hables de " +
    "combinaciones como \"mujeres de 25-34\". No incluye Performance Max. El campo \"filtro\" indica si se " +
    "filtró por una campaña, grupo o anuncio. Identificá el hallazgo principal (qué edades y qué género " +
    "concentran las compras, cuáles son más y menos eficientes) y redactalo para que un cliente no técnico " +
    "lo entienda de un vistazo.",
  "google-ads-placements":
    'Estás mirando "Ubicación de los anuncios" del reporte de Google Ads de un cliente ecommerce: ' +
    "inversión, compras y costo por compra del mes desglosados por RED de Google Ads (Búsqueda de " +
    "Google, Socios de búsqueda, Red de Display, YouTube, Varias redes de Performance Max, etc.). En los " +
    "datos, \"ubicacion\" es la red, \"leads\" son las compras y \"cpl\" el costo por compra. El campo " +
    "\"campania\" indica si se filtró por una campaña. Identificá el hallazgo principal (qué red concentra " +
    "la inversión, cuál es más y menos eficiente) y redactalo para que un cliente no técnico lo entienda " +
    "de un vistazo, hablando de compras y costo por compra (no de leads ni CPL).",
  placements:
    'Estás mirando "Dónde se muestran los anuncios" del calendario de inversión de un cliente de ' +
    "marketing digital: leads, inversión y CPL del mes desglosados por ubicación de publicación " +
    "(Feed, Stories, Reels, video in-stream y Audience Network, incluido el formato de video " +
    "recompensado dentro de Audience Network). Este insight va ANTES del gráfico, a modo de " +
    "resumen ejecutivo de esa sección — identificá el hallazgo principal comparando la ubicación " +
    "más eficiente (menor CPL) con la menos eficiente, y si corresponde advertí sobre ubicaciones " +
    "de bajo rendimiento real (ej. Audience Network suele traer volumen de clics que no se " +
    "traduce en contactos, sobre todo en el formato de video recompensado, donde el clic ocurre " +
    "para obtener un beneficio dentro de una app y no por interés genuino en el anuncio — mencionalo " +
    "sólo si los datos de esa ubicación lo confirman). Redactalo para que un cliente no técnico lo " +
    "entienda de un vistazo.",
  audience:
    'Estás mirando "Quién responde a los anuncios" del calendario de inversión de un cliente de ' +
    "marketing digital: leads, inversión y CPL del mes desglosados por género (Mujeres/Hombres) y " +
    "rango etario (18-24, 25-34, 35-44, 45-54, 55-64, 65+), para el tipo de conversión actualmente " +
    'seleccionado ("tipoCampania" en los datos — el cliente puede cambiar este filtro, así que el ' +
    "insight debe hablar de ESTE tipo puntual, no del total general). Identificá el hallazgo " +
    "principal combinando volumen (qué segmento de género+edad trae más leads, y el split general " +
    'entre géneros en "splitGenero") y eficiencia (comparando el segmento más eficiente con el ' +
    "menos eficiente en CPL) — redactalo para que un cliente no técnico lo entienda de un vistazo.",
  "regions-meta":
    'Estás mirando "Ubicación geográfica" del reporte de Meta Ads de un cliente: inversión, ' +
    "alcance, impresiones y clics del mes por provincia/región de Argentina. Meta NO informa " +
    "resultados (leads, conversiones) por provincia, así que no hables de leads, resultados, CPL ni " +
    "eficiencia por costo. El campo \"campania\" indica si se filtró por una campaña. Identificá el " +
    "hallazgo principal sobre la distribución de la inversión y el alcance (qué provincias concentran " +
    "el presupuesto, ver \"mayorInversion\", y cómo se compara su participación en alcance y clics) " +
    "y redactalo para que un cliente no técnico lo entienda de un vistazo.",
  regions:
    'Estás mirando "De dónde son los leads" del calendario de inversión de un cliente de marketing ' +
    "digital: inversión, leads y CPL del mes desglosados por provincia/región de Argentina, para el " +
    'tipo de conversión actualmente seleccionado ("tipoCampania" en los datos — el cliente puede ' +
    "cambiar este filtro, así que el insight debe hablar de ESTE tipo puntual, no del total " +
    "general). Identificá el hallazgo principal combinando concentración de inversión (qué " +
    'provincia absorbe la mayor parte del presupuesto, ver "mayorInversion") y eficiencia ' +
    "(comparando la provincia más eficiente con la menos eficiente en CPL) — si una provincia " +
    "concentra la mayoría de la inversión pero no es la más eficiente, señalalo como oportunidad " +
    "de reasignar presupuesto. Redactalo para que un cliente no técnico lo entienda de un vistazo.",
  "hourly-performance":
    'Estás mirando "En qué momento del día se consiguen los resultados" del calendario de ' +
    "inversión de un cliente de marketing digital: inversión y costo por contacto del mes " +
    "desglosados por hora del día (0 a 23hs, sumando todos los tipos de conversión configurados) " +
    'y agrupados en 3 franjas horarias fijas — ver el array "franjas" en los datos (horario ' +
    "comercial extendido de 09 a 20hs, noche de 21 a 23hs, y madrugada de 00 a 08hs). Identificá " +
    "el hallazgo principal comparando la eficiencia (costo por contacto) entre franjas — cuál " +
    'concentra más contactos a menor costo ("mejorFranja") y cuál es la menos eficiente ' +
    '("peorFranja") — y mencioná además la hora pico de contactos ("horaPico"). Si una franja de ' +
    "bajo tráfico (como la madrugada) tiene un costo por contacto notablemente más alto, señalalo " +
    "como oportunidad de pausar o recortar inversión en esas horas. Redactalo para que un cliente " +
    "no técnico lo entienda de un vistazo.",
  "weekday-performance":
    'Estás mirando "Qué día de la semana rinde mejor" del calendario de inversión de un cliente ' +
    "de marketing digital: inversión y costo por contacto del mes desglosados por día de la " +
    "semana (Lunes a Domingo, sumando todos los tipos de conversión configurados) y agrupados en " +
    '2 franjas fijas — ver el array "franjas" en los datos (Lunes a viernes, y Sábado y domingo). ' +
    "Identificá el hallazgo principal comparando la eficiencia (costo por contacto) entre franjas " +
    '— cuál concentra más contactos a menor costo ("mejorFranja") y cuál es la menos eficiente ' +
    '("peorFranja") — y mencioná además el día pico de contactos ("diaPico") y, si el contraste es ' +
    "notable, el día más y menos eficiente en costo por contacto. Si el fin de semana tiene un " +
    "costo por contacto notablemente más alto que los días de semana, señalalo como oportunidad de " +
    "reasignar presupuesto hacia los días más eficientes. Redactalo para que un cliente no técnico " +
    "lo entienda de un vistazo.",
  "video-retention":
    'Estás mirando "Cuánto se mira el contenido según la edad" del calendario de inversión de un ' +
    "cliente de marketing digital: el porcentaje de reproducción de los videos publicitarios del " +
    "mes, desglosado por rango etario (18-24 a 65+), medido en los hitos de avance del video (25%, " +
    "50% y 100% de la duración vista) sobre el total de inicios de reproducción " +
    '("reproduccionesTotales" en los datos — ver el array "edades" para el detalle de cada rango). ' +
    "Identificá el hallazgo principal comparando la retención entre rangos etarios — qué franja " +
    'retiene mejor la atención ("mejorRetencion") y cuál la pierde más rápido ("peorRetencion") — y ' +
    'mencioná el rango general de retención al primer cuarto del video ("retencion25Rango"). Si hay ' +
    "una diferencia marcada entre el público más joven y el mayor, señalalo como una oportunidad " +
    "para ajustar la duración o el gancho inicial del video según a quién se le muestra. Redactalo " +
    "para que un cliente no técnico lo entienda de un vistazo.",
  recommendations:
    "Estás mirando el cierre del calendario de inversión de un cliente de marketing digital: un " +
    "resumen YA CALCULADO de TODAS las secciones reales del mes (resumen general por Objetivo, " +
    'provincias, audiencia, horario, día de la semana y retención de video — ver las claves ' +
    '"porObjetivo"/"provincias"/"audiencia"/"horario"/"diaDeLaSemana"/"retencionVideo" de los ' +
    "datos, cualquiera puede faltar si esa sección no tuvo actividad este mes). Elegí entre 5 y 8 " +
    "acciones concretas de alto impacto para mejorar la performance de las campañas y los leads " +
    "del próximo período, priorizando lo que tenga mayor potencial de impacto y menor " +
    "riesgo/esfuerzo — por ejemplo reasignar presupuesto hacia lo más eficiente (horario, día, " +
    "provincia o segmento de audiencia), recortar lo menos eficiente, o ajustar la duración/gancho " +
    "de los videos si la retención es baja en algún rango etario. Redactalo para que un cliente no " +
    "técnico lo entienda de un vistazo.",
  "google-ads-recommendations":
    "Estás mirando el cierre del reporte de Google Ads de un cliente ecommerce: un resumen YA " +
    'CALCULADO de TODAS las secciones reales del mes (ver las claves "resumenGeneral", "campanias", ' +
    '"redes", "provincias", "edad", "genero", "horario" y "diaDeLaSemana" de los datos; cualquiera puede ' +
    "faltar si esa sección no tuvo actividad). El resultado son las COMPRAS y su costo por compra, " +
    "más la facturación y el ROAS. Elegí entre 5 y 8 acciones concretas de alto impacto para mejorar " +
    "las compras, la facturación y el ROAS del próximo período, priorizando lo que tenga mayor " +
    "potencial de impacto y menor riesgo/esfuerzo — por ejemplo reasignar presupuesto hacia las " +
    "campañas, redes, provincias, edades u horarios más eficientes, recortar o revisar lo que gasta " +
    "sin vender, o ajustar pujas/horarios. Hablá de compras y costo por compra (no de leads ni CPL). " +
    "Redactalo para que un cliente no técnico lo entienda de un vistazo.",
};

// Charts cuya respuesta es un hallazgo por cada tipo/segmento (ver generateChartInsightsByType),
// en vez de un único resumen combinado.
const BY_TYPE_CHARTS = new Set(["leads-by-type", "google-ads-results-by-campaign"]);

// Charts cuya respuesta son exactamente 2 hallazgos con rol fijo — mejor/peor — decidido de
// antemano en el código (ver generateCampaignHighlights).
const CAMPAIGN_HIGHLIGHT_CHARTS = new Set(["campaign-highlights", "google-ads-campaign-highlights"]);

// Charts cuya respuesta es una lista de acciones con rol fijo {accion, detalle, plazo} (ver generateRecommendations), en vez de un hallazgo de texto libre.
const RECOMMENDATION_CHARTS = new Set(["recommendations", "google-ads-recommendations"]);

// Contenido cacheado a mano (ver lib/reports/chartInsightFallbacks.ts) que se devuelve mientras
// ANTHROPIC_PAUSED=true, en vez de pedirle un resumen nuevo a Claude. "audience" y "regions" son
// casos especiales porque su resultado depende del tipo de conversión elegido en el toggle del
// front (ver el switch más abajo), así que se resuelven aparte contra metrics.tipoCampania.
/** Fallback sin Claude para "campaign-highlights": textos neutros con los datos reales recibidos. */
function campaignHighlightsFromMetrics(metrics: unknown) {
  if (typeof metrics !== "object" || metrics === null) return null;
  const { mejor, peor } = metrics as Record<string, Record<string, string> | undefined>;
  if (!mejor?.nombre || !peor?.nombre) return null;
  const highlights = (c: Record<string, string>) =>
    [
      { label: "Costo por resultado", value: c.costoPorResultado },
      { label: "Resultados", value: c.resultados },
      { label: "Inversión", value: c.inversion },
    ].filter((h) => typeof h.value === "string" && h.value);
  return [
    {
      rol: "mejor" as const,
      nombre: mejor.nombre,
      headline: "Menor costo por resultado del mes",
      body: "Es la campaña más eficiente del período: consiguió resultados al costo más bajo del ranking.",
      highlights: highlights(mejor),
    },
    {
      rol: "peor" as const,
      nombre: peor.nombre,
      headline: "Mayor costo por resultado del mes",
      body: "Es la campaña con el costo por resultado más alto del ranking; conviene revisar su segmentación y creatividades.",
      highlights: highlights(peor),
    },
  ];
}

/** Fallback sin Claude para "regions-meta" (sin resultados por provincia): texto neutro con los datos reales. */
function regionsSpendFallback(metrics: unknown) {
  const m = (typeof metrics === "object" && metrics !== null ? metrics : {}) as {
    inversionTotal?: string;
    mayorInversion?: { provincia: string; participacion: string } | null;
  };
  const top = m.mayorInversion;
  return {
    headline: top ? `${top.provincia} concentra la inversión del mes` : "Distribución de la inversión por provincia",
    body: "Meta no informa resultados por provincia, así que este ranking muestra cómo se repartió la inversión y el alcance entre regiones.",
    highlights: [
      ...(top ? [{ label: "Mayor inversión", value: `${top.provincia} (${top.participacion})` }] : []),
      ...(m.inversionTotal ? [{ label: "Inversión total", value: m.inversionTotal }] : []),
    ],
  };
}

function getPausedFallback(chart: string, metrics: unknown): unknown {
  switch (chart) {
    case "investment-trend":
      return INVESTMENT_TREND_FALLBACK;
    case "leads-by-type":
    case "google-ads-results-by-campaign":
      return { items: LEADS_BY_TYPE_FALLBACK };
    case "campaign-highlights":
      // Con las campañas reales, el fallback fijo mostraría campañas inventadas: se arma uno
      // neutro con los nombres y cifras que llegaron en metrics.
      return { items: campaignHighlightsFromMetrics(metrics) ?? CAMPAIGN_HIGHLIGHTS_FALLBACK };
    case "google-ads-campaign-highlights":
      return { items: CAMPAIGN_HIGHLIGHTS_FALLBACK };
    case "placements":
    case "google-ads-placements":
      return PLACEMENTS_FALLBACK;
    case "regions-meta":
      return regionsSpendFallback(metrics);
    case "google-ads-regions":
    case "regions": {
      const tipoCampania =
        typeof metrics === "object" && metrics !== null && "tipoCampania" in metrics
          ? (metrics as Record<string, unknown>).tipoCampania
          : undefined;
      const key = typeof tipoCampania === "string" ? tipoCampania : "";
      return REGIONS_FALLBACKS[key] ?? Object.values(REGIONS_FALLBACKS)[0];
    }
    case "hourly-performance":
    case "google-ads-hourly":
      return HOURLY_PERFORMANCE_FALLBACK;
    case "weekday-performance":
      return WEEKDAY_PERFORMANCE_FALLBACK;
    case "video-retention":
      return VIDEO_RETENTION_FALLBACK;
    case "recommendations":
    case "google-ads-recommendations":
      return { items: RECOMMENDATIONS_FALLBACK };
    case "audience": {
      const tipoCampania =
        typeof metrics === "object" && metrics !== null && "tipoCampania" in metrics
          ? (metrics as Record<string, unknown>).tipoCampania
          : undefined;
      const key = typeof tipoCampania === "string" ? tipoCampania : "";
      return AUDIENCE_FALLBACKS[key] ?? Object.values(AUDIENCE_FALLBACKS)[0];
    }
    default:
      return null;
  }
}

export async function POST(request: Request) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Admin o client_user (la vista propia del cliente, app/[clientSlug]/reporting, también pide
  // estos insights). Si viene clientId, más abajo se verifica que el usuario tenga acceso a ESE cliente.
  if (!user?.email || !(await isAdminOrClientUser(supabase, user.email))) {
    return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body inválido: se esperaba JSON." }, { status: 400 });
  }

  if (
    typeof body !== "object" ||
    body === null ||
    typeof (body as Record<string, unknown>).chart !== "string" ||
    !("metrics" in body)
  ) {
    return NextResponse.json({ error: 'Se espera { chart: string, metrics: unknown }.' }, { status: 400 });
  }

  const { chart, metrics, monthIsComplete, clientId } = body as {
    chart: string;
    metrics: unknown;
    /** true cuando el mes consultado ya terminó — sólo entonces se cachea la respuesta (ver comentario arriba). Si no viene, se asume false (no cachear) por seguridad. */
    monthIsComplete?: boolean;
    /** Opcional: sólo se usa para taggear la entrada de cache por cliente (ver lib/cache/withCache.ts) — no cambia qué se cachea ni cuándo. */
    clientId?: string;
  };
  if (clientId && !(await canAccessClient(supabase, user.email, clientId))) {
    return NextResponse.json({ error: "No autorizado." }, { status: 403 });
  }

  // Las Recomendaciones sólo las ven los admins (ver showRecommendations en InvestmentCalendar.tsx)
  // — se bloquea también acá para que un usuario del cliente no pueda pedirlas directo a la API.
  if (RECOMMENDATION_CHARTS.has(chart) && !(await isAdminEmail(supabase, user.email))) {
    return NextResponse.json({ error: "No autorizado." }, { status: 403 });
  }

  const instructions = CHART_INSTRUCTIONS[chart];
  if (!instructions) {
    return NextResponse.json({ error: `chart desconocido: "${chart}".` }, { status: 400 });
  }

  if (isAnthropicPaused()) {
    const fallback = getPausedFallback(chart, metrics);
    if (fallback) {
      return NextResponse.json(fallback);
    }
    return NextResponse.json(
      { error: "La generación con IA está pausada y no hay contenido cacheado para este gráfico." },
      { status: 503 },
    );
  }

  const generate = async (): Promise<unknown> => {
    if (BY_TYPE_CHARTS.has(chart)) {
      return { items: await generateChartInsightsByType({ instructions, metrics }) };
    }
    if (CAMPAIGN_HIGHLIGHT_CHARTS.has(chart)) {
      return { items: await generateCampaignHighlights({ instructions, metrics }) };
    }
    if (RECOMMENDATION_CHARTS.has(chart)) {
      return { items: await generateRecommendations({ instructions, metrics }) };
    }
    return generateChartInsight({ instructions, metrics });
  };

  // Mes cerrado: primero el cache PERSISTENTE en Supabase (lib/reports/insightStore.ts) — si ya se
  // generó este insight con estas mismas métricas, se devuelve sin llamar a Claude, aunque haya
  // pasado cualquier cantidad de tiempo o deploys. Si no está, se genera y se guarda para siempre.
  const clientKey = clientId ?? "shared";
  const hash = monthIsComplete ? metricsHash(metrics) : null;
  if (hash) {
    const stored = await getStoredInsight(clientKey, chart, hash);
    if (stored) return NextResponse.json(stored);
  }

  try {
    const result = await withCache(
      {
        clientId: clientId ?? "shared",
        source: "meta_ads",
        query: `chartInsight:${chart}`,
        params: { metrics },
        // Mes cerrado → TTL largo (el contenido no cambia más). Mes en curso → TTL fijo de 3
        // horas (antes no se cacheaba nada acá, ver comentario arriba del archivo).
        ttlSeconds: monthIsComplete ? LONG_TTL_SECONDS : THREE_HOURS_SECONDS,
      },
      generate
    );
    if (hash) await storeInsight(clientKey, chart, hash, result);
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error desconocido al generar el resumen.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

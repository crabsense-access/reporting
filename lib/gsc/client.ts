import { google, type searchconsole_v1 } from "googleapis";

let cachedClient: searchconsole_v1.Searchconsole | null = null;
let cachedOAuthClient: searchconsole_v1.Searchconsole | null = null;

/**
 * Credenciales OAuth de access@crabsense.com para Search Console. Usa GSC_REFRESH_TOKEN (generado
 * con el scope webmasters.readonly, ver scripts/get-gsc-refresh-token.mjs) y, si no está, prueba
 * con el refresh token de Google Ads (sirve sólo si ese token también se generó con el scope de
 * Search Console). El OAuth client es el mismo de Google Ads salvo que se definan GSC_CLIENT_ID /
 * GSC_CLIENT_SECRET.
 */
function getAccessOAuthCredentials() {
  const clientId = process.env.GSC_CLIENT_ID || process.env.GOOGLE_ADS_CLIENT_ID;
  const clientSecret = process.env.GSC_CLIENT_SECRET || process.env.GOOGLE_ADS_CLIENT_SECRET;
  const refreshToken = process.env.GSC_REFRESH_TOKEN || process.env.GOOGLE_ADS_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      "Faltan las credenciales OAuth de access@crabsense.com para Search Console (GSC_REFRESH_TOKEN y GOOGLE_ADS_CLIENT_ID / GOOGLE_ADS_CLIENT_SECRET)."
    );
  }
  return { clientId, clientSecret, refreshToken };
}

/** Cliente de Search Console autenticado como access@crabsense.com (OAuth). */
export function getGSCOAuthClient(): searchconsole_v1.Searchconsole {
  if (cachedOAuthClient) return cachedOAuthClient;
  const { clientId, clientSecret, refreshToken } = getAccessOAuthCredentials();
  const auth = new google.auth.OAuth2(clientId, clientSecret);
  auth.setCredentials({ refresh_token: refreshToken });
  cachedOAuthClient = google.searchconsole({ version: "v1", auth });
  return cachedOAuthClient;
}

/**
 * Cliente para leer datos de Search Console. Con GSC_REFRESH_TOKEN definido lee como
 * access@crabsense.com (las mismas propiedades que muestra el combo del Admin); sin él sigue
 * usando el Service Account de GA4 (GA4_SERVICE_ACCOUNT_EMAIL / GA4_SERVICE_ACCOUNT_PRIVATE_KEY),
 * como hasta ahora.
 */
export function getGSCClient(): searchconsole_v1.Searchconsole {
  if (process.env.GSC_REFRESH_TOKEN) return getGSCOAuthClient();
  if (cachedClient) return cachedClient;

  const clientEmail = process.env.GA4_SERVICE_ACCOUNT_EMAIL;
  const privateKey = process.env.GA4_SERVICE_ACCOUNT_PRIVATE_KEY;

  if (!clientEmail || !privateKey) {
    throw new Error(
      "Faltan las credenciales del Service Account (GA4_SERVICE_ACCOUNT_EMAIL / GA4_SERVICE_ACCOUNT_PRIVATE_KEY), que también se usan para Search Console."
    );
  }

  const auth = new google.auth.JWT({
    email: clientEmail,
    key: privateKey.replace(/\\n/g, "\n"),
    scopes: ["https://www.googleapis.com/auth/webmasters.readonly"],
  });

  cachedClient = google.searchconsole({ version: "v1", auth });
  return cachedClient;
}

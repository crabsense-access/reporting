// Genera el GSC_REFRESH_TOKEN de access@crabsense.com con permiso de lectura de Search Console.
//
// Uso (desde la raíz del proyecto):
//   node --env-file=.env.local scripts/get-gsc-refresh-token.mjs
//
// Usa el mismo OAuth client que Google Ads (GOOGLE_ADS_CLIENT_ID / GOOGLE_ADS_CLIENT_SECRET, o
// GSC_CLIENT_ID / GSC_CLIENT_SECRET si están). Abre una URL: iniciá sesión con access@crabsense.com,
// aceptá, y el script imprime el refresh token para cargar como GSC_REFRESH_TOKEN en .env.local y en
// Vercel. Si el OAuth client es de tipo "Web", agregá http://localhost:53682 como Redirect URI.
import http from "node:http";
import { google } from "googleapis";

const clientId = process.env.GSC_CLIENT_ID || process.env.GOOGLE_ADS_CLIENT_ID;
const clientSecret = process.env.GSC_CLIENT_SECRET || process.env.GOOGLE_ADS_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("Faltan GOOGLE_ADS_CLIENT_ID / GOOGLE_ADS_CLIENT_SECRET en el entorno.");
  process.exit(1);
}

const PORT = 53682;
const redirectUri = `http://localhost:${PORT}`;
const oauth = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
const url = oauth.generateAuthUrl({
  access_type: "offline",
  prompt: "consent",
  login_hint: "access@crabsense.com",
  scope: ["https://www.googleapis.com/auth/webmasters.readonly"],
});

const server = http.createServer(async (req, res) => {
  const code = new URL(req.url ?? "/", redirectUri).searchParams.get("code");
  if (!code) {
    res.end("Sin código de autorización.");
    return;
  }
  try {
    const { tokens } = await oauth.getToken(code);
    res.end("Listo, ya podés cerrar esta pestaña y volver a la terminal.");
    console.log("\nGSC_REFRESH_TOKEN=" + tokens.refresh_token + "\n");
  } catch (error) {
    res.end("Error al obtener el token, mirá la terminal.");
    console.error(error);
  } finally {
    server.close();
  }
});

server.listen(PORT, () => {
  console.log("Abrí esta URL e iniciá sesión con access@crabsense.com:\n\n" + url + "\n");
});

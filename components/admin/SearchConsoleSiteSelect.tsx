"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

import { Label } from "@/components/ui/label";
import { listSearchConsoleSitesAction } from "@/app/admin/(dashboard)/clients/searchConsoleActions";
import { formatSearchConsoleSite } from "@/lib/gsc/config";
import type { SearchConsoleSiteOption } from "@/lib/gsc/sites";

const PERMISSION_LABELS: Record<string, string> = {
  siteOwner: "Propietario",
  siteFullUser: "Acceso total",
  siteRestrictedUser: "Acceso restringido",
  siteUnverifiedUser: "Sin verificar",
};

/**
 * Combo de propiedad de Search Console del Admin (alta de cliente y detalle): lista las
 * propiedades a las que tiene acceso access@crabsense.com y devuelve la Site URL elegida.
 */
export function SearchConsoleSiteSelect({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (siteUrl: string) => void;
}) {
  const [sites, setSites] = useState<SearchConsoleSiteOption[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (force: boolean) => {
    setLoading(true);
    setError(null);
    const result = await listSearchConsoleSitesAction(force);
    setSites(result.data);
    setError(result.error);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const current = value ? sites?.find((site) => site.siteUrl === value) : undefined;
  // La propiedad guardada ya no aparece entre las accesibles: se muestra igual para no perderla.
  const missing = Boolean(value) && sites !== null && !error && !current;

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <select
          id={id}
          value={value}
          disabled={loading && sites === null}
          onChange={(event) => onChange(event.target.value)}
          className="h-10 w-full max-w-md rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-60"
        >
          <option value="">
            {loading && sites === null ? "Cargando propiedades…" : "Seleccioná una propiedad"}
          </option>
          {value && !current && (
            <option value={value}>
              {formatSearchConsoleSite(value)}
              {missing ? " — sin acceso desde access@crabsense.com" : ""}
            </option>
          )}
          {sites?.map((site) => (
            <option key={site.siteUrl} value={site.siteUrl} disabled={!site.available}>
              {formatSearchConsoleSite(site.siteUrl)} · {PERMISSION_LABELS[site.permissionLevel] ?? site.permissionLevel}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={loading}
          title="Actualizar lista de propiedades"
          aria-label="Actualizar lista de propiedades"
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-input text-muted-foreground hover:text-foreground disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>
      {error ? (
        <p className="text-xs text-destructive">{error}</p>
      ) : missing ? (
        <p className="text-xs text-destructive">
          access@crabsense.com no tiene acceso a la propiedad guardada. Pedile al cliente que agregue a
          access@crabsense.com como usuario de su propiedad de Search Console, o elegí otra.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Propiedades de Search Console a las que tiene acceso access@crabsense.com. Si no aparece la
          del cliente, pedile que agregue a access@crabsense.com como usuario y tocá actualizar.
        </p>
      )}
    </div>
  );
}

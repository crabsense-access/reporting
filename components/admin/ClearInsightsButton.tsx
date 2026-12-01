"use client";

import { useState, useTransition } from "react";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { clearClientInsightsAction } from "@/app/admin/(dashboard)/clients/actions";

// Borra los insights de IA guardados del cliente para que se vuelvan a generar la próxima vez que
// se abra el informe (consume tokens de Anthropic). Pide un segundo clic para confirmar.
export function ClearInsightsButton({ clientId }: { clientId: string }) {
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const onClick = () => {
    if (!confirming) {
      setConfirming(true);
      setMessage(null);
      return;
    }
    startTransition(async () => {
      const result = await clearClientInsightsAction(clientId);
      setConfirming(false);
      setMessage(
        result.error
          ? `Error: ${result.error}`
          : `Listo: se borraron ${result.data} insights. Se regeneran al abrir el informe.`
      );
    });
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <Button variant={confirming ? "destructive" : "outline"} onClick={onClick} disabled={pending}>
        <RefreshCw className={`h-4 w-4 ${pending ? "animate-spin" : ""}`} />
        {confirming ? "Confirmar: regenerar (usa tokens)" : "Regenerar insights de IA"}
      </Button>
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </div>
  );
}

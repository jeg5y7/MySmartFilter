"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { IconCheck, IconX, Spinner } from "~/app/_components/icons";

interface AlertActionButtonsProps {
  alertId: string;
}

export function AlertActionButtons({ alertId }: AlertActionButtonsProps) {
  const router = useRouter();
  const [loading, setLoading] = useState<"dismiss" | "manual_ordered" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleAction = async (action: "dismiss" | "manual_ordered") => {
    setLoading(action);
    setError(null);

    try {
      const res = await fetch(`/api/device/alert/${alertId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });

      const data = (await res.json()) as { error?: string };

      if (res.ok) {
        router.refresh();
      } else {
        setError(data.error ?? "Action failed");
      }
    } catch {
      setError("Failed to update alert");
    } finally {
      setLoading(null);
    }
  };

  return (
    <div className="mt-3 flex items-center gap-2">
      <button
        onClick={() => void handleAction("dismiss")}
        disabled={loading !== null}
        className="rounded-full border border-mist bg-card px-3 py-1.5 text-xs font-medium text-body transition hover:bg-mist/60 disabled:opacity-50 flex items-center gap-1.5"
      >
        {loading === "dismiss" ? (
          <Spinner size={12} />
        ) : (
          <IconX size={12} />
        )}
        Dismiss
      </button>

      <button
        onClick={() => void handleAction("manual_ordered")}
        disabled={loading !== null}
        className="rounded-full border border-sage/30 bg-sagemist px-3 py-1.5 text-xs font-medium text-sage-deep transition hover:bg-sagemist/70 disabled:opacity-50 flex items-center gap-1.5"
      >
        {loading === "manual_ordered" ? (
          <Spinner size={12} />
        ) : (
          <IconCheck size={12} />
        )}
        Mark as Ordered
      </button>

      {error && (
        <span className="text-red-600 text-xs">{error}</span>
      )}
    </div>
  );
}

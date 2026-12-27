"use client";

import { useState } from "react";
import { api } from "~/trpc/react";
import { Spinner } from "~/app/_components/icons";

/**
 * "People with access" — household sharing management, shown to the
 * monitor's owner. Invite by email (works before the invitee has an
 * account: the invite attaches the first time that email signs in).
 */
export function DeviceSharePanel({
  deviceId,
  ownerLabel,
}: {
  deviceId: string;
  ownerLabel: string;
}) {
  const utils = api.useUtils();
  const { data: shares, isLoading } = api.device.shares.useQuery({ deviceId });
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"viewer" | "manager">("viewer");
  const [error, setError] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  const add = api.device.shareAdd.useMutation({
    onSuccess: () => {
      setEmail("");
      setError(null);
      void utils.device.shares.invalidate({ deviceId });
    },
    onError: (e) => setError(e.message),
  });
  const remove = api.device.shareRemove.useMutation({
    onSuccess: () => void utils.device.shares.invalidate({ deviceId }),
  });

  return (
    <div className="rounded-[24px] border border-mist bg-card p-6">
      <h2 className="text-lg font-semibold text-ink mb-1">People with access</h2>
      <p className="text-sm text-faint mb-4">
        Everyone here sees this monitor with their own login. Managers can
        also change its settings.
      </p>

      <ul className="mb-5 space-y-2.5">
        <li className="flex items-center justify-between text-sm">
          <span className="text-ink">{ownerLabel}</span>
          <span className="text-xs font-semibold uppercase tracking-wide text-faint">Owner</span>
        </li>
        {isLoading && (
          <li className="text-sage"><Spinner size={16} /></li>
        )}
        {shares?.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-3 text-sm">
            <span className="min-w-0 truncate text-ink">
              {s.user?.name ?? s.email}
              {!s.claimedAt && (
                <span className="ml-2 text-xs text-clay">invited — awaiting first sign-in</span>
              )}
            </span>
            <span className="flex shrink-0 items-center gap-2">
              <span className="text-xs text-faint capitalize">{s.role}</span>
              <button
                onClick={() => {
                  if (confirmingId === s.id) {
                    remove.mutate({ shareId: s.id });
                    setConfirmingId(null);
                  } else {
                    setConfirmingId(s.id);
                  }
                }}
                onBlur={() => setConfirmingId(null)}
                className={`rounded-full border px-2.5 py-1 text-xs transition-all ${
                  confirmingId === s.id
                    ? "border-red-400 bg-red-50 font-semibold text-red-700"
                    : "border-mist text-faint hover:text-red-600 hover:border-red-200"
                }`}
              >
                {confirmingId === s.id ? "Really remove?" : "Remove"}
              </button>
            </span>
          </li>
        ))}
      </ul>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (email.trim()) add.mutate({ deviceId, email: email.trim(), role });
        }}
        className="space-y-3"
      >
        <input
          type="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError(null);
          }}
          placeholder="name@example.com"
          aria-label="Email to invite"
          className="w-full rounded-full border border-mist bg-card px-4 py-2.5 text-sm text-ink placeholder:text-whisper focus:border-sage focus:outline-none focus:ring-2 focus:ring-sage/20"
        />
        <div className="flex items-center gap-2">
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as "viewer" | "manager")}
            aria-label="Access level"
            className="rounded-full border border-mist bg-card px-3 py-2.5 text-sm text-ink focus:border-sage focus:outline-none"
          >
            <option value="viewer">Viewer</option>
            <option value="manager">Manager</option>
          </select>
          <button
            type="submit"
            disabled={add.isPending || !email.trim()}
            className="flex-1 rounded-full bg-sage px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-sage-deep disabled:opacity-50"
          >
            {add.isPending ? "Inviting…" : "Invite"}
          </button>
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
      </form>
    </div>
  );
}

"use client";

import Link from "next/link";
import { api } from "~/trpc/react";
import { IconAlert, Spinner } from "~/app/_components/icons";

// ─── Connectivity helpers ────────────────────────────────────────────────────

type ConnectivityStatus = "online" | "degraded" | "offline" | "error";

function getConnectivityStatus(
  deviceStatus: string,
  lastSeen: Date | string | null | undefined,
): ConnectivityStatus {
  if (deviceStatus === "error") return "error";
  if (!lastSeen) return "offline";

  const diffMin = (Date.now() - new Date(lastSeen).getTime()) / 60_000;
  if (diffMin < 5) return "online";
  if (diffMin < 60) return "degraded";
  return "offline";
}

function ConnectivityDot({ status }: { status: ConnectivityStatus }) {
  const base = "w-2.5 h-2.5 rounded-full flex-shrink-0";
  if (status === "online") {
    return (
      <span className="relative flex h-2.5 w-2.5 flex-shrink-0">
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-sage opacity-50" />
        <span className={`${base} bg-sage`} />
      </span>
    );
  }
  if (status === "degraded") return <span className={`${base} bg-clay`} />;
  if (status === "error")    return <span className={`${base} bg-red-500`} />;
  return <span className={`${base} bg-whisper`} />;
}

function connectivityLabel(status: ConnectivityStatus): string {
  switch (status) {
    case "online":   return "Online";
    case "degraded": return "Degraded";
    case "error":    return "Error";
    default:         return "Offline";
  }
}

function connectivityColor(status: ConnectivityStatus): string {
  switch (status) {
    case "online":   return "text-sage";
    case "degraded": return "text-clay";
    case "error":    return "text-red-600";
    default:         return "text-faint";
  }
}

function lastSeenText(lastSeen: Date | string | null | undefined): string {
  if (!lastSeen) return "Never seen";
  const diffMs  = Date.now() - new Date(lastSeen).getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  const diffHr  = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);
  if (diffMin < 1)  return "Just now";
  if (diffMin < 60) return `${diffMin} min ago`;
  if (diffHr < 24)  return `${diffHr} hr ago`;
  return `${diffDay} day${diffDay !== 1 ? "s" : ""} ago`;
}

// ─── Component ───────────────────────────────────────────────────────────────
// Each card is one link to the monitor's page — removal lives there, behind
// its Danger Zone, instead of as a one-click trash button beside the primary
// action here.

export function DeviceList() {
  const {
    data: devices,
    isLoading,
    isError,
    refetch,
  } = api.device.list.useQuery(undefined, { refetchInterval: 60_000 });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-12 text-sage">
        <Spinner size={28} />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="text-center p-12">
        <p className="text-red-600 mb-4">Couldn&apos;t load your monitors</p>
        <button
          onClick={() => void refetch()}
          className="rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper transition hover:bg-ink/85"
        >
          Try again
        </button>
      </div>
    );
  }

  if (!devices || devices.length === 0) {
    return (
      <div className="text-center p-12">
        <h3 className="text-xl font-semibold text-ink mb-2">No monitors yet</h3>
        <p className="text-body mb-6">
          Plug in your smart filter monitor, join its setup WiFi, then scan
          the QR label to link it to your account.
        </p>
        <Link
          href="/setup/device"
          className="rounded-full bg-sage px-6 py-3 text-sm font-semibold text-white transition hover:bg-sage-deep"
        >
          Set up a monitor
        </Link>
      </div>
    );
  }

  return (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
      {devices.map((device) => {
        const latestPressure = device.latestReading?.pressure;
        const alertCeiling =
          (device.baselineDeltaP ?? 0) + device.pressureThreshold;
        const pressurePct =
          latestPressure !== undefined
            ? latestPressure / alertCeiling
            : null;
        const connectivity = getConnectivityStatus(device.status, device.lastSeen);

        return (
          <Link
            key={device.id}
            href={`/devices/${device.id}`}
            className="group rounded-[24px] border border-mist bg-paper p-6 hover:border-sage/50 transition-colors flex flex-col no-underline"
          >
            {/* Offline banner */}
            {connectivity === "offline" && (
              <div className="mb-3 flex items-center gap-2 px-3 py-2 bg-clay/10 border border-clay/30 rounded-xl text-clay">
                <IconAlert size={14} />
                <span className="text-xs font-medium">
                  Offline · last seen {lastSeenText(device.lastSeen)}
                </span>
              </div>
            )}

            {/* Header */}
            <div className="flex justify-between items-start mb-4">
              <div className="min-w-0 flex-1 mr-3">
                <h3 className="text-lg font-semibold text-ink truncate group-hover:text-sage-deep transition-colors">
                  {device.name ?? "Smart filter monitor"}
                </h3>
                {device.location && (
                  <p className="text-sm text-faint truncate">{device.location}</p>
                )}
                {device.sharedFrom && (
                  <span className="mt-1 inline-block rounded-full bg-sagemist px-2 py-0.5 text-[11px] font-semibold text-sage-deep">
                    Shared by {device.sharedFrom}
                  </span>
                )}
              </div>

              <div className="flex flex-col items-end gap-1 flex-shrink-0">
                <div className="flex items-center gap-1.5">
                  <ConnectivityDot status={connectivity} />
                  <span className={`text-xs font-medium ${connectivityColor(connectivity)}`}>
                    {connectivityLabel(connectivity)}
                  </span>
                </div>
                <span className="text-[10px] text-faint leading-none">
                  {lastSeenText(device.lastSeen)}
                </span>
              </div>
            </div>

            {/* Latest pressure mini-bar */}
            {latestPressure !== undefined && pressurePct !== null && (
              <div className="mb-4">
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-faint">Filter pressure</span>
                  <span
                    className={
                      pressurePct >= 1
                        ? "text-red-600"
                        : pressurePct >= 0.7
                        ? "text-clay"
                        : "text-sage"
                    }
                  >
                    {latestPressure.toFixed(1)} Pa
                  </span>
                </div>
                <div className="h-1.5 bg-mist rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      pressurePct >= 1
                        ? "bg-red-500"
                        : pressurePct >= 0.7
                        ? "bg-clay"
                        : "bg-sage"
                    }`}
                    style={{ width: `${Math.min(pressurePct * 100, 100)}%` }}
                  />
                </div>
                <p className="text-xs text-faint mt-1">
                  alert at {Math.round(alertCeiling)} Pa
                </p>
              </div>
            )}

            {/* Meta: one quiet line, not a label/value table */}
            <p className="mt-auto pt-2 text-xs text-faint font-mono">
              {device.deviceId}
              {device.firmware ? ` · v${device.firmware}` : ""}
            </p>
          </Link>
        );
      })}
    </div>
  );
}

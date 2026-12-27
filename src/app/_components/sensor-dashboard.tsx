import Link from "next/link";
import { api } from "~/trpc/server";
import { cToF } from "~/lib/units";
import { LocalTime } from "~/app/_components/local-time";
import { auth } from "~/server/auth";
import { db } from "~/server/db";
import { computeFilterHealth } from "~/lib/filter-health";
import { computeFilterPrediction, type FilterPrediction } from "~/lib/filter-prediction";
import { FilterLifeChart } from "~/app/_components/filter-life-chart";
import { IconActivity, IconGauge, IconThermometer, IconCheck, IconAlert } from "~/app/_components/icons";

export async function SensorDashboard() {
  const latestReadings = await api.sensor.getLatest({ limit: 12 });
  const stats = await api.sensor.getStats({ hours: 24 });

  // Real filter status across the user's devices (worst one wins)
  const session = await auth();
  let filterValue = "No monitors";
  let filterSubtitle = "Add a monitor to begin";
  let filterTone: "ok" | "warn" | "bad" = "ok";
  let prediction: FilterPrediction | null = null;
  if (session?.user?.id) {
    const devices = await db.device.findMany({
      where: { userId: session.user.id },
      include: { sensorReadings: { orderBy: { timestamp: "desc" }, take: 1 } },
    });
    if (devices.length > 0) {
      const rank = { ok: 0, replace_soon: 1, replace_now: 2 } as const;
      let worst: { status: keyof typeof rank; lifePct: number | null } = {
        status: "ok",
        lifePct: null,
      };
      for (const d of devices) {
        const health = await computeFilterHealth(
          d,
          d.sensorReadings[0]?.pressure ?? null
        );
        if (
          rank[health.status] > rank[worst.status] ||
          (health.lifePct !== null &&
            (worst.lifePct === null || health.lifePct < worst.lifePct))
        ) {
          worst = { status: health.status, lifePct: health.lifePct };
        }
      }
      filterValue =
        worst.status === "replace_now"
          ? "Replace Now"
          : worst.status === "replace_soon"
            ? "Replace Soon"
            : "Good";
      filterTone =
        worst.status === "replace_now"
          ? "bad"
          : worst.status === "replace_soon"
            ? "warn"
            : "ok";
      filterSubtitle =
        worst.lifePct !== null
          ? `${worst.lifePct}% filter life left`
          : "Tracking live";

      // Prediction chart: the device closest to replacement wins the slot
      for (const d of devices) {
        const p = await computeFilterPrediction(d);
        if (!p) continue;
        if (
          !prediction ||
          (p.daysRemaining !== null &&
            (prediction.daysRemaining === null ||
              p.daysRemaining < prediction.daysRemaining))
        ) {
          prediction = p;
        }
      }
    }
  }

  return (
    <div className="w-full max-w-6xl space-y-6">
      {/* Statistics Cards */}
      {stats && (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <StatCard
            title="Readings"
            value={stats.count.toString()}
            subtitle="Last 24 hours"
            icon={<IconActivity size={18} />}
          />
          <StatCard
            title="Pressure"
            value={
              stats.runningPressure
                ? `${stats.runningPressure.avg.toFixed(1)} Pa`
                : "—"
            }
            subtitle={
              stats.runningPressure
                ? `While running · peak ${stats.runningPressure.max.toFixed(1)} Pa`
                : "No blower runtime in last 24 h"
            }
            icon={<IconGauge size={18} />}
          />
          <StatCard
            title="Temperature"
            value={`${cToF(stats.temperature.avg).toFixed(1)} °F`}
            subtitle={`${cToF(stats.temperature.min).toFixed(0)}–${cToF(stats.temperature.max).toFixed(0)} °F range`}
            icon={<IconThermometer size={18} />}
          />
          <StatCard
            title="Filter"
            value={filterValue}
            subtitle={filterSubtitle}
            icon={
              filterTone === "ok" ? (
                <IconCheck size={18} />
              ) : (
                <IconAlert size={18} />
              )
            }
            tone={filterTone}
          />
        </div>
      )}

      {/* Filter life prediction */}
      {prediction && (
        <div className="rounded-[24px] border border-mist bg-card p-6">
          <h3 className="mb-4 text-xl font-semibold text-ink">
            Filter Life Prediction
          </h3>
          <FilterLifeChart
            history={prediction.history}
            projection={prediction.projection}
            ceiling={prediction.ceiling}
            baseline={prediction.baseline}
            daysRemaining={prediction.daysRemaining}
            predictedDate={prediction.predictedDate?.toISOString() ?? null}
            deviceName={prediction.deviceName}
          />
        </div>
      )}

      {/* Latest readings: a compact table, not a wall of cards */}
      <div className="rounded-[24px] border border-mist bg-card p-6">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-xl font-semibold text-ink">Latest readings</h3>
          <Link
            href="/devices"
            className="text-sm text-sage underline-offset-2 hover:underline"
          >
            All monitors →
          </Link>
        </div>

        {latestReadings.length === 0 ? (
          <div className="py-10 text-center">
            <p className="text-body mb-1">No readings yet</p>
            <p className="text-sm text-faint mb-5">
              Plug in your monitor and scan its QR label to link it to your
              account.
            </p>
            <Link
              href="/setup/device"
              className="inline-block rounded-full bg-sage px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-sage-deep"
            >
              Set up a monitor
            </Link>
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-mist text-left text-xs font-semibold uppercase tracking-wide text-faint">
                <th className="py-2 pr-3 font-semibold">Time</th>
                <th className="py-2 pr-3 font-semibold">Monitor</th>
                <th className="py-2 pr-3 text-right font-semibold">Pressure</th>
                <th className="py-2 text-right font-semibold">Temp</th>
              </tr>
            </thead>
            <tbody>
              {latestReadings.map((reading) => (
                <tr key={reading.id} className="border-b border-mist/60 last:border-0">
                  <td className="py-2.5 pr-3 text-faint whitespace-nowrap">
                    <LocalTime iso={new Date(reading.timestamp).toISOString()} mode="time" />
                  </td>
                  <td className="py-2.5 pr-3 text-ink">
                    {reading.device ? (
                      <Link
                        href={`/devices/${reading.device.id}`}
                        className="hover:text-sage hover:underline underline-offset-2"
                      >
                        {reading.device.name ?? reading.deviceId}
                      </Link>
                    ) : (
                      reading.deviceId
                    )}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-medium text-ink tabular-nums">
                    {reading.pressure.toFixed(1)} Pa
                  </td>
                  <td className="py-2.5 text-right text-body tabular-nums">
                    {cToF(reading.temperature).toFixed(1)} °F
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

// Statistics Card Component
function StatCard({
  title,
  value,
  subtitle,
  icon,
  tone = "ok",
}: {
  title: string;
  value: string;
  subtitle: string;
  icon: React.ReactNode;
  tone?: "ok" | "warn" | "bad";
}) {
  const iconColor =
    tone === "bad" ? "text-red-600" : tone === "warn" ? "text-clay" : "text-sage";
  return (
    <div className="rounded-2xl border border-mist bg-card p-4">
      <div className="mb-1 flex items-center gap-2">
        <span className={iconColor}>{icon}</span>
        <p className="text-xs font-semibold uppercase tracking-wide text-faint">{title}</p>
      </div>
      <p className="text-2xl font-semibold text-ink tabular-nums">{value}</p>
      <p className="mt-0.5 text-xs text-faint">{subtitle}</p>
    </div>
  );
}


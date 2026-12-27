import { type NextRequest, NextResponse } from "next/server";
import { auth } from "~/server/auth";
import { db } from "~/server/db";
import { isAutoShipMember } from "~/lib/membership";
import { isAdminUser } from "~/lib/admin-access";
import { accessibleDeviceWhere } from "~/lib/device-access";

const MAX_ROWS = 10000;

/** Spreadsheet apps execute cells starting with = + - @ as formulas —
 *  neutralize user-controlled text so an exported CSV can't carry one. */
function csvSafe(value: string): string {
  const quoted = value.replace(/"/g, '""');
  return /^[=+\-@]/.test(quoted) ? `'${quoted}` : quoted;
}

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Historical export is a Filter AutoShip feature (admins: support
  // access; on a shared monitor the OWNER's enrollment decides, checked
  // again after the device lookup below)
  const admin = await isAdminUser(session.user.id);
  const { searchParams: sp0 } = req.nextUrl;
  const hasDevice = !!sp0.get("deviceId");
  if (!admin && !hasDevice && !(await isAutoShipMember(session.user.id))) {
    return NextResponse.json(
      {
        error:
          "CSV export of history is included with Filter AutoShip. Enable Auto-Order on a filter preference to unlock it.",
      },
      { status: 403 }
    );
  }

  const { searchParams } = req.nextUrl;
  const deviceId = searchParams.get("deviceId") ?? undefined;
  const startDateParam = searchParams.get("startDate");
  const endDateParam = searchParams.get("endDate");

  const startDate = startDateParam ? new Date(startDateParam) : undefined;
  const endDate = endDateParam ? new Date(endDateParam) : undefined;

  // Validate dates if provided
  if (startDate && isNaN(startDate.getTime())) {
    return NextResponse.json({ error: "Invalid startDate" }, { status: 400 });
  }
  if (endDate && isNaN(endDate.getTime())) {
    return NextResponse.json({ error: "Invalid endDate" }, { status: 400 });
  }

  // If deviceId provided: owner, household share, or admin may export
  if (deviceId) {
    const device = await db.device.findFirst({
      where: {
        deviceId,
        ...(admin ? {} : accessibleDeviceWhere(session.user.id)),
      },
    });
    if (!device) {
      return NextResponse.json({ error: "Device not found" }, { status: 404 });
    }
    const tierUser = device.userId ?? session.user.id;
    if (!admin && !(await isAutoShipMember(tierUser))) {
      return NextResponse.json(
        {
          error:
            "CSV export of history is included with Filter AutoShip. Enable Auto-Order on a filter preference to unlock it.",
        },
        { status: 403 }
      );
    }
  }

  const readings = await db.sensorReading.findMany({
    where: {
      // With a device named, the access check above governs; readings
      // belong to the owner, not the viewer
      ...(deviceId ? {} : { userId: session.user.id }),
      ...(deviceId && { deviceId }),
      ...((startDate ?? endDate) ? {
        timestamp: {
          ...(startDate && { gte: startDate }),
          ...(endDate && { lte: endDate }),
        },
      } : {}),
    },
    orderBy: { timestamp: "asc" },
    take: MAX_ROWS + 1,
    include: { device: { select: { name: true, deviceId: true } } },
  });

  const truncated = readings.length > MAX_ROWS;
  const rows = truncated ? readings.slice(0, MAX_ROWS) : readings;

  // Build CSV
  const lines: string[] = [];

  if (truncated) {
    lines.push(`# Note: Export truncated to ${MAX_ROWS} rows. Use date filters to narrow your range.`);
  }

  lines.push("timestamp,device_id,device_name,pressure_pa,temperature_c");

  for (const r of rows) {
    const deviceName = (r.device.name ?? r.device.deviceId).replace(/"/g, '""');
    lines.push(
      `${r.timestamp.toISOString()},${r.device.deviceId},"${csvSafe(deviceName)}",${r.pressure.toFixed(2)},${r.temperature.toFixed(2)}`
    );
  }

  const csv = lines.join("\n") + "\n";
  const dateStr = new Date().toISOString().split("T")[0];
  const filename = `smartfilter-readings-${dateStr}.csv`;

  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

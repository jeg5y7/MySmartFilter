import { db } from "~/server/db";
import { isAdminUser } from "~/lib/admin-access";

/**
 * Household sharing access model. A monitor is visible to its owner, to
 * anyone it is shared with (DeviceShare), and to admins (support view).
 * "manager" shares can also change settings; "viewer" shares are
 * read-only. The AutoShip tier of a shared monitor always follows the
 * OWNER's enrollment, so a spouse sees the same charts the owner does.
 */
export type DeviceRole = "owner" | "manager" | "viewer" | "admin" | null;

/** Prisma `where` fragment for Device: owned by OR shared with userId. */
export function accessibleDeviceWhere(userId: string) {
  return { OR: [{ userId }, { shares: { some: { userId } } }] };
}

/** Resolve what `userId` may do with the device (internal cuid id). */
export async function deviceRole(
  userId: string,
  deviceInternalId: string,
): Promise<DeviceRole> {
  const device = await db.device.findUnique({
    where: { id: deviceInternalId },
    select: { userId: true },
  });
  if (!device) return null;
  if (device.userId === userId) return "owner";
  const share = await db.deviceShare.findFirst({
    where: { deviceId: deviceInternalId, userId },
    select: { role: true },
  });
  if (share) return share.role === "manager" ? "manager" : "viewer";
  if (await isAdminUser(userId)) return "admin";
  return null;
}

/** Attach any invites waiting on this email to the signed-in account. */
export async function claimPendingShares(
  userId: string,
  email: string | null | undefined,
): Promise<void> {
  if (!email) return;
  await db.deviceShare.updateMany({
    where: { email: email.toLowerCase(), userId: null },
    data: { userId, claimedAt: new Date() },
  });
}

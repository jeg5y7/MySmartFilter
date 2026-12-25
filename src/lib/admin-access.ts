import { db } from "~/server/db";

/**
 * Admin read/support access to any device. Ownership checks across the
 * device pages and APIs use ownerWhere(): a plain user only matches their
 * own devices; an admin matches everything (support + fleet debugging —
 * e.g. opening a pilot customer's device from the admin directory).
 */
export async function isAdminUser(userId: string): Promise<boolean> {
  const u = await db.user.findUnique({
    where: { id: userId },
    select: { isAdmin: true },
  });
  return !!u?.isAdmin;
}

/** Spread into a Prisma `where` for Device: `{ id, ...(await ownerWhere(uid)) }` */
export async function ownerWhere(
  userId: string,
): Promise<{ userId?: string }> {
  return (await isAdminUser(userId)) ? {} : { userId };
}

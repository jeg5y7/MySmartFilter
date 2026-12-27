import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { accessibleDeviceWhere, deviceRole, claimPendingShares } from "~/lib/device-access";
import type { FilterAlert } from "@prisma/client";

export const deviceRouter = createTRPCRouter({
  /**
   * Returns all devices owned by the current user, each with its latest sensor reading.
   */
  list: protectedProcedure.query(async ({ ctx }) => {
    // Attach any household invites waiting on this email, then list owned
    // AND shared monitors together.
    await claimPendingShares(ctx.session.user.id, ctx.session.user.email);
    const devices = await ctx.db.device.findMany({
      where: accessibleDeviceWhere(ctx.session.user.id),
      orderBy: { createdAt: "desc" },
      include: {
        sensorReadings: {
          orderBy: { timestamp: "desc" },
          take: 1,
        },
        user: { select: { name: true, email: true } },
      },
    });

    return devices.map((device) => ({
      id: device.id,
      deviceId: device.deviceId,
      name: device.name,
      location: device.location,
      type: device.type,
      firmware: device.firmware,
      status: device.status,
      lastSeen: device.lastSeen,
      pressureThreshold: device.pressureThreshold,
      baselineDeltaP: device.baselineDeltaP,
      createdAt: device.createdAt,
      latestReading: device.sensorReadings[0] ?? null,
      sharedFrom:
        device.userId === ctx.session.user.id
          ? null
          : (device.user?.name ?? device.user?.email ?? "another account"),
    }));
  }),

  /** People with access to a monitor (owner only). */
  shares: protectedProcedure
    .input(z.object({ deviceId: z.string() }))
    .query(async ({ ctx, input }) => {
      const device = await ctx.db.device.findFirst({
        where: { id: input.deviceId, userId: ctx.session.user.id },
        select: { id: true },
      });
      if (!device) return [];
      return ctx.db.deviceShare.findMany({
        where: { deviceId: input.deviceId },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          email: true,
          role: true,
          claimedAt: true,
          user: { select: { name: true } },
        },
      });
    }),

  /** Invite someone to a monitor by email (owner only). */
  shareAdd: protectedProcedure
    .input(
      z.object({
        deviceId: z.string(),
        email: z.string().email(),
        role: z.enum(["viewer", "manager"]).default("viewer"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const device = await ctx.db.device.findFirst({
        where: { id: input.deviceId, userId: ctx.session.user.id },
        select: { id: true },
      });
      if (!device) throw new Error("Monitor not found");
      const email = input.email.trim().toLowerCase();
      if (email === ctx.session.user.email?.toLowerCase()) {
        throw new Error("That's your own email");
      }
      // If they already have an account, access is instant
      const existing = await ctx.db.user.findUnique({
        where: { email },
        select: { id: true },
      });
      return ctx.db.deviceShare.upsert({
        where: { deviceId_email: { deviceId: input.deviceId, email } },
        update: { role: input.role },
        create: {
          deviceId: input.deviceId,
          email,
          role: input.role,
          invitedById: ctx.session.user.id,
          userId: existing?.id ?? null,
          claimedAt: existing ? new Date() : null,
        },
      });
    }),

  /** Remove someone's access (owner only). */
  shareRemove: protectedProcedure
    .input(z.object({ shareId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const share = await ctx.db.deviceShare.findUnique({
        where: { id: input.shareId },
        select: { id: true, device: { select: { userId: true } } },
      });
      if (!share || share.device.userId !== ctx.session.user.id) {
        throw new Error("Not found");
      }
      await ctx.db.deviceShare.delete({ where: { id: input.shareId } });
      return { ok: true };
    }),

  /**
   * Returns the last N alerts for a device, scoped to the current user.
   */
  getAlerts: protectedProcedure
    .input(z.object({ deviceId: z.string(), limit: z.number().default(10) }))
    .query(async ({ ctx, input }): Promise<FilterAlert[]> => {
      // Verify device ownership (deviceId here is the cuid Device.id);
      // admins can view any device's alert history (support view)
      const role = await deviceRole(ctx.session.user.id, input.deviceId);
      if (!role) return [];

      return ctx.db.filterAlert.findMany({
        where: { deviceId: input.deviceId },
        orderBy: { createdAt: "desc" },
        take: input.limit,
      });
    }),

  /**
   * Returns a single device by its cuid id, scoped to the current user.
   */
  getById: protectedProcedure
    .input(z.object({ id: z.string().cuid() }))
    .query(async ({ ctx, input }) => {
      const device = await ctx.db.device.findFirst({
        where: {
          id: input.id,
          userId: ctx.session.user.id,
        },
        include: {
          sensorReadings: {
            orderBy: { timestamp: "desc" },
            take: 1,
          },
        },
      });

      if (!device) return null;

      return {
        id: device.id,
        deviceId: device.deviceId,
        name: device.name,
        location: device.location,
        type: device.type,
        firmware: device.firmware,
        status: device.status,
        lastSeen: device.lastSeen,
        pressureThreshold: device.pressureThreshold,
        createdAt: device.createdAt,
        latestReading: device.sensorReadings[0] ?? null,
      };
    }),
});

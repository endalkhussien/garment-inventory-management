import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/prisma";

/**
 * Server-side notification helpers. Not server actions: they can only be
 * called from server code, never directly from the browser.
 * (Client-callable read/unread actions live in `lib/actions/notifications.ts`.)
 */

export async function createNotificationForAdmins(input: {
  title: string;
  body: string;
  href?: string;
}) {
  const admins = await prisma.user.findMany({
    where: {
      isActive: true,
      role: { name: { in: ["Admin", "Manager"] } },
    },
    select: { id: true },
  });

  if (admins.length === 0) return;

  await prisma.notification.createMany({
    data: admins.map((user) => ({
      userId: user.id,
      title: input.title,
      body: input.body,
      href: input.href,
    })),
  });

  revalidatePath("/");
}

export async function createNotificationForUser(input: {
  userId: string;
  title: string;
  body: string;
  href?: string;
}) {
  await prisma.notification.create({
    data: {
      userId: input.userId,
      title: input.title,
      body: input.body,
      href: input.href,
    },
  });
  revalidatePath("/");
}

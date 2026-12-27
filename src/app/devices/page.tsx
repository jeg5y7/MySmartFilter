import Link from "next/link";
import { auth } from "~/server/auth";
import { DeviceList } from "~/app/_components/device-list";
import { HydrateClient } from "~/trpc/server";

export default async function DevicesPage() {
  const session = await auth();

  // Redirect to sign in if not authenticated
  if (!session?.user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-paper">
        <div className="container flex flex-col items-center justify-center gap-8 px-4 py-16 text-center">
          <h1 className="font-display text-4xl font-normal tracking-tight text-ink sm:text-5xl">
            Sign in required
          </h1>
          <p className="text-lg text-body">Please sign in to manage your devices</p>
          <Link
            href="/api/auth/signin"
            className="rounded-full bg-ink px-8 py-3 text-sm font-semibold text-paper no-underline transition hover:bg-ink/85"
          >
            Sign in
          </Link>
        </div>
      </div>
    );
  }

  return (
    <HydrateClient>
      <main className="flex min-h-screen flex-col bg-paper">
        <div className="container mx-auto px-4 py-10">
          {/* Header */}
          <div className="mb-8">
            <div className="flex items-center gap-2 text-sm text-faint mb-4">
              <Link href="/dashboard" className="hover:text-ink transition-colors">
                Dashboard
              </Link>
              <span>/</span>
              <span className="text-ink">Monitors</span>
            </div>

            <div className="flex items-center justify-between gap-4">
              <h1 className="font-display text-3xl font-normal tracking-tight text-ink sm:text-4xl">
                Your monitors
              </h1>
              <Link
                href="/setup/device"
                className="rounded-full bg-sage px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-sage-deep whitespace-nowrap"
              >
                Add monitor
              </Link>
            </div>
          </div>

          {/* Device List Component */}
          <div className="rounded-[24px] border border-mist bg-card p-6 sm:p-8">
            <DeviceList />
          </div>
        </div>
      </main>
    </HydrateClient>
  );
}

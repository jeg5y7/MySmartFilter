import Link from "next/link";
import { auth } from "~/server/auth";
import { SensorDashboard } from "~/app/_components/sensor-dashboard";
import { ProfileCard } from "~/app/_components/profile-card";
import { HydrateClient } from "~/trpc/server";

export default async function DashboardPage() {
  const session = await auth();
  
  // Redirect to sign in if not authenticated
  if (!session?.user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-paper">
        <div className="container flex flex-col items-center justify-center gap-8 px-4 py-16 text-center">
          <h1 className="font-display text-4xl font-normal tracking-tight text-ink sm:text-5xl">
            Sign in required
          </h1>
          <p className="text-lg text-body">Please sign in to access the dashboard</p>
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
      <main className="flex min-h-screen flex-col items-center bg-paper">
        <div className="container flex flex-col items-center px-4 py-10">
          {/* The site header already carries navigation — no duplicate pill
              row here. The page states whose data this is and moves on. */}
          <div className="w-full mb-8">
            <h1 className="font-display text-3xl font-normal tracking-tight text-ink sm:text-4xl">Dashboard</h1>
            <p className="text-body">Welcome, {session.user.name ?? session.user.email}</p>
          </div>
          
          <div className="w-full grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2">
              <SensorDashboard />
            </div>
            <div className="lg:col-span-1">
              <ProfileCard />
            </div>
          </div>
        </div>
      </main>
    </HydrateClient>
  );
}

import Link from "next/link";
import Image from "next/image";

export const metadata = {
  title: "Installation Guide — MySmartFilter",
  description:
    "How the smart filter monitor installs on any furnace: one small hole on each side of the filter, two tubes, plug in. Diagrams for the four most common HVAC setups.",
};

/**
 * Customer-facing install guide. One principle covers every system: the
 * monitor measures the pressure DIFFERENCE across the filter, so it needs a
 * tube tapped on each side of it. The four diagrams below cover nearly all
 * US homes.
 */


// Rendered 3D views of each configuration (three.js renders; sources in
// the session scratchpad, regenerate via hardware docs if layouts change)
function SetupRender({ src, alt }: { src: string; alt: string }) {
  return (
    <Image
      src={src}
      alt={alt}
      width={1600}
      height={1095}
      className="w-full rounded-2xl border border-mist bg-paper"
      sizes="(min-width: 768px) 50vw, 100vw"
    />
  );
}


function SetupCard({
  freq,
  freqCommon,
  title,
  diagram,
  steps,
}: {
  freq: string;
  freqCommon?: boolean;
  title: string;
  diagram: React.ReactNode;
  steps: React.ReactNode[];
}) {
  return (
    <section className="rounded-[24px] border border-mist bg-card p-6">
      <p
        className={`text-[10px] font-semibold uppercase tracking-widest mb-1 ${
          freqCommon ? "text-sage" : "text-faint"
        }`}
      >
        {freq}
      </p>
      <h2 className="text-xl font-semibold text-ink mb-4">{title}</h2>
      {diagram}
      <ol className="mt-4 space-y-1.5 text-sm text-body list-decimal list-inside">
        {steps.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
    </section>
  );
}

export default function InstallPage() {
  return (
    <main className="min-h-screen bg-paper text-ink">
      <div className="mx-auto w-full px-4 py-12 max-w-5xl">
        {/* ── Header ─────────────────────────────────────────────────────── */}
        <header className="mb-10">
          <p className="text-[13px] font-semibold uppercase tracking-[0.14em] text-sage mb-2">
            Installation Guide
          </p>
          <h1 className="font-display text-4xl md:text-5xl font-normal mb-4 tracking-tight">
            How the monitor installs on any furnace
          </h1>
          <p className="text-body text-lg max-w-3xl">
            One principle covers every system: the smart filter monitor measures
            the pressure <em>difference</em> across your filter, so it needs one
            tube tapped on each side of it — one where air enters the filter
            (dusty side), one where air leaves it (clean side). Below are the
            five layouts that cover nearly all US homes.
          </p>
        </header>

        {/* ── Universal recipe ───────────────────────────────────────────── */}
        <section className="rounded-[24px] border border-sage/30 bg-sagemist p-6 mb-8">
          <h2 className="text-lg font-semibold text-ink mb-1">
            The universal recipe
          </h2>
          <p className="text-body text-sm mb-4">
            Find the filter → drill a ¼″ hole on each side of it → push a tube
            into each hole → connect both tubes to the monitor → plug in.
            About 15 minutes with a drill; everything else is in the kit.
          </p>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-body">
            <span className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-full bg-clay shrink-0" />
              Tap A — before the filter (return / dusty side)
            </span>
            <span className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-full bg-sage shrink-0" />
              Tap B — after the filter (blower / clean side)
            </span>
            <span className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-full bg-ink shrink-0" />
              Monitor — mounts to the cabinet, tubes ≤ 24″
            </span>
          </div>
        </section>

        {/* ── The four setups ────────────────────────────────────────────── */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <SetupCard
            freq="Most common · basements"
            freqCommon
            title="Upflow, vertical filter beside the blower"
            diagram={<SetupRender src="/install/upflow-vertical.png" alt="Upflow furnace where the return drop elbows into the cabinet base and the filter stands upright beside the blower housing: monitor on the blower door, one tube to the return drop above the elbow, one to the door beside the filter" />}
            steps={[
              <>The return duct drops down beside the furnace into a <strong className="text-ink">filter rack of its own</strong>; the filter stands <strong className="text-ink">upright between the rack and the blower</strong>.</>,
              <><strong className="text-ink">Tap A:</strong> drill the rack (or the drop above it) on the return side of the filter.</>,
              <><strong className="text-ink">Tap B:</strong> drill the blower door a few inches past the filter.</>,
              <>Mount the monitor wherever the tubes and power cord reach — this is how the pilot unit is installed.</>,
            ]}
          />
          <SetupCard
            freq="Common · basements & utility closets"
            title="Upflow furnace, side return"
            diagram={<SetupRender src="/install/upflow.png" alt="Upflow furnace with a side return drop: the monitor on the front panel, one tube to the return duct above the filter slot, one to the blower compartment below it" />}
            steps={[
              <>Your filter sits in a slot where the return duct meets the <strong className="text-ink">bottom of the cabinet</strong>.</>,
              <><strong className="text-ink">Tap A:</strong> drill into the return duct 2–6″ before the filter slot.</>,
              <><strong className="text-ink">Tap B:</strong> drill into the blower compartment just past the slot.</>,
              <>Mount the monitor on the cabinet side, out of the way of the access panels.</>,
            ]}
          />
          <SetupCard
            freq="Very common · with 4–5″ media filters"
            freqCommon
            title="Filter cabinet in the return drop"
            diagram={<SetupRender src="/install/filter-cabinet.png" alt="External media filter cabinet between the return drop and the furnace: one tube taps the duct above the cabinet, one taps the blower door below it" />}
            steps={[
              <>A separate <strong className="text-ink">filter cabinet</strong> sits between the return duct and the furnace.</>,
              <><strong className="text-ink">Tap A:</strong> drill the return duct just <strong className="text-ink">above</strong> (upstream of) the cabinet.</>,
              <><strong className="text-ink">Tap B:</strong> drill the duct or cabinet just <strong className="text-ink">below</strong> (downstream of) the filter.</>,
              <>Works identically for 1″ slots and 4–5″ media filters.</>,
            ]}
          />
          <SetupCard
            freq="Common in attics & crawlspaces"
            title="Horizontal unit"
            diagram={<SetupRender src="/install/horizontal.png" alt="Horizontal attic unit: filter slot on top where the return duct meets the unit, monitor on the unit door, one tube to the return, one to the cabinet" />}
            steps={[
              <>The unit lies on its side; the filter slot is at the <strong className="text-ink">end where the return duct connects</strong>.</>,
              <><strong className="text-ink">Tap A:</strong> drill the return duct a few inches before the slot.</>,
              <><strong className="text-ink">Tap B:</strong> drill the cabinet just past the slot.</>,
              <>Strap or screw the monitor to the top of the unit — keep it clear of the condensate pan.</>,
            ]}
          />
          <SetupCard
            freq="Common in ranch homes & apartments"
            title="Filter behind a wall / ceiling grille"
            diagram={<SetupRender src="/install/grille.png" alt="Wall return grille with the filter behind it: monitor on the wall beside the grille, one tube to the room side of the grille, one through the frame behind the filter" />}
            steps={[
              <>The filter sits <strong className="text-ink">directly behind the return grille</strong> in a wall or ceiling.</>,
              <><strong className="text-ink">Tap A</strong> simply senses room air — the tube tucks behind the grille frame, <strong className="text-ink">no drilling</strong>.</>,
              <><strong className="text-ink">Tap B:</strong> one small hole into the duct wall <strong className="text-ink">behind</strong> the filter.</>,
              <>Monitor mounts beside the grille; needs an outlet within reach of the power cord.</>,
            ]}
          />
        </div>

        {/* ── Universal rules ────────────────────────────────────────────── */}
        <section className="mt-8 rounded-[24px] border border-mist bg-card p-6">
          <h2 className="text-lg font-semibold text-ink mb-3">
            Rules that apply to every setup
          </h2>
          <ul className="space-y-2.5 text-sm text-body list-disc list-inside">
            <li>
              <strong className="text-ink">Tap placement:</strong> 2–6″ from
              the filter on each side, in a flat section of sheet metal — never
              in a seam or corner.
            </li>
            <li>
              <strong className="text-ink">Drilling:</strong> ¼″ bit, sheet
              metal only. The kit&apos;s grommets seal each hole around the tube
              — no air leaks, and the hole is invisible if you ever remove the
              monitor.
            </li>
            <li>
              <strong className="text-ink">Tube routing:</strong> keep tubes
              short (≤ 24″), without kinks or sags. Either tube can be A or B —
              the app figures out flow direction from the readings.
            </li>
            <li>
              <strong className="text-ink">Mounting:</strong> the monitor
              sticks to the cabinet with the included adhesive pad or two
              screws. Keep it clear of access panels you open to change the
              filter.
            </li>
            <li>
              <strong className="text-ink">Power:</strong> standard wall
              adapter — most furnaces have a service outlet within a few feet.
            </li>
          </ul>
          <div className="mt-5 rounded-2xl border border-clay/30 bg-clay/10 p-4">
            <p className="text-[10px] font-semibold uppercase tracking-widest text-clay mb-1">
              Don&apos;t drill here
            </p>
            <p className="text-sm text-body">
              Never drill into the supply side near the indoor AC coil
              (refrigerant lines), through anything with wiring or gas lines
              behind it, or into the heat-exchanger section of the furnace body.
              When unsure, tap the return duct — it&apos;s always safe sheet
              metal.
            </p>
          </div>
        </section>

        {/* ── After the drill ────────────────────────────────────────────── */}
        <section className="mt-8 rounded-[24px] border border-mist bg-card p-6">
          <h2 className="text-lg font-semibold text-ink mb-3">
            After the tubes are in: connect it to your WiFi
          </h2>
          <ol className="space-y-2 text-sm text-body list-decimal list-inside">
            <li>Plug in the power adapter — the monitor starts a temporary WiFi network.</li>
            <li>Join that network from your phone and enter your home WiFi when asked.</li>
            <li>
              Scan the QR label on the monitor to register it to your account —
              that&apos;s it. No app to install, no wiring, no tools beyond the
              drill.
            </li>
          </ol>
        </section>

        {/* ── CTA ────────────────────────────────────────────────────────── */}
        <div className="mt-10 flex flex-col sm:flex-row items-center justify-center gap-4">
          <Link
            href="/store"
            className="px-8 py-3 bg-sage hover:bg-sage-deep text-white rounded-full font-semibold transition-all"
          >
            Get your monitor
          </Link>
          <Link
            href="/setup"
            className="px-8 py-3 border border-mist bg-card hover:bg-mist/60 text-ink rounded-full font-semibold transition-all"
          >
            Already have one? Set it up →
          </Link>
        </div>
      </div>
    </main>
  );
}

"use client";

import { useState, useEffect } from "react";
import { signIn } from "next-auth/react";

/** Google's "G", per their brand guidelines (fixed colors, no recolor). */
function GoogleG({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export default function SignInPage() {
  const [email, setEmail] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [magicLinkSent, setMagicLinkSent] = useState(false);

  // The Google button renders only when the server actually has the
  // provider configured (NextAuth's built-in providers endpoint).
  const [hasGoogle, setHasGoogle] = useState(false);
  useEffect(() => {
    fetch("/api/auth/providers")
      .then((r) => (r.ok ? r.json() : null))
      .then((providers: Record<string, unknown> | null) => {
        if (providers && "google" in providers) setHasGoogle(true);
      })
      .catch(() => undefined);
  }, []);

  const handleMagicLinkSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setIsLoading(true);

    try {
      const result = await signIn("resend", {
        email,
        redirect: false,
      });

      if (result?.error) {
        setError("Failed to send magic link. Please try again.");
      } else {
        setMagicLinkSent(true);
      }
    } catch {
      setError("An error occurred sending the magic link");
    }

    setIsLoading(false);
  };

  if (magicLinkSent) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper px-4">
        <div className="w-full max-w-md space-y-8 rounded-[24px] border border-mist bg-card p-8">
          <div className="text-center">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-sagemist">
              <svg className="h-8 w-8 text-sage" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h2 className="mt-6 font-display text-3xl font-normal tracking-tight text-ink">
              Check Your Email
            </h2>
            <p className="mt-2 text-body">
              We&apos;ve sent a magic link to <strong className="text-ink">{email}</strong>
            </p>
            <p className="mt-1 text-sm text-faint">
              Click the link in your email to sign in instantly
            </p>
          </div>

          <div className="mt-8">
            <button
              onClick={() => setMagicLinkSent(false)}
              className="flex w-full justify-center rounded-full border border-mist bg-card px-4 py-2.5 text-sm font-semibold text-ink transition hover:bg-mist/60 focus:outline-none focus:ring-2 focus:ring-sage/20"
            >
              Try a different email
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-paper px-4">
      <div className="w-full max-w-md space-y-8 rounded-[24px] border border-mist bg-card p-8">
        <div className="text-center">
          <h2 className="font-display text-3xl font-normal tracking-tight text-ink">
            Welcome to My Smart Filter
          </h2>
          <p className="mt-2 text-body">
            Enter your email to get started with secure, passwordless sign in
          </p>
        </div>

        {error && (
          <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3">
            <p className="text-sm text-red-700">{error}</p>
          </div>
        )}

        {hasGoogle && (
          <>
            <button
              type="button"
              onClick={() => void signIn("google", { callbackUrl: "/dashboard" })}
              className="flex w-full items-center justify-center gap-3 rounded-full border border-mist bg-card px-4 py-3 text-sm font-semibold text-ink transition hover:bg-mist/60"
            >
              <GoogleG />
              Continue with Google
            </button>
            <div className="flex items-center gap-3">
              <span className="h-px flex-1 bg-mist" />
              <span className="text-xs text-faint">or</span>
              <span className="h-px flex-1 bg-mist" />
            </div>
          </>
        )}

        <form className="space-y-6" onSubmit={handleMagicLinkSignIn}>
          <div>
            <label htmlFor="email" className="mb-2 block text-xs font-semibold uppercase tracking-wide text-faint">
              Email address
            </label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
              className="relative block w-full rounded-full border border-mist bg-card px-4 py-3 text-sm text-ink placeholder:text-whisper focus:border-sage focus:outline-none focus:ring-2 focus:ring-sage/20"
              placeholder="Enter your email address"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div>
            <button
              type="submit"
              disabled={isLoading}
              className="group relative flex w-full justify-center rounded-full bg-ink py-3 px-4 text-sm font-semibold text-paper transition-all hover:bg-ink/85 focus:outline-none focus:ring-2 focus:ring-sage/30 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isLoading ? "Sending Magic Link..." : "Send Magic Link"}
            </button>
          </div>

          <div className="text-center">
            <p className="text-xs text-faint">
              No password needed — we email you a secure sign-in link
            </p>
          </div>
        </form>
      </div>
    </div>
  );
}

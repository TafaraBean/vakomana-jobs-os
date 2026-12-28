"use client";

import { useEffect, useState } from "react";

const inputClass =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200";
const labelClass = "flex flex-col gap-1 text-sm font-medium text-slate-800";

type Status = "checking" | "idle" | "unlocking" | "unlocked" | "error";

export default function GatePage() {
  const [email, setEmail] = useState("");
  const [sessionEmail, setSessionEmail] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("checking");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/session")
      .then((response) => response.json() as Promise<{ email: string | null }>)
      .then((json) => {
        if (cancelled) return;
        setSessionEmail(json.email ?? null);
        setStatus(json.email ? "unlocked" : "idle");
      })
      .catch(() => {
        if (!cancelled) setStatus("idle");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("unlocking");
    setMessage("");

    try {
      const response = await fetch("/api/gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const json = (await response.json()) as { ok?: boolean; email?: string; error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? "Could not unlock the beta");
      }
      setSessionEmail(json.email ?? email.trim().toLowerCase());
      setStatus("unlocked");
      setMessage(`Welcome, ${json.email}. Taking you to your corpus…`);
      window.setTimeout(() => window.location.assign("/corpus"), 600);
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "Could not unlock the beta");
    }
  }

  async function handleSignOut() {
    await fetch("/api/gate", { method: "DELETE" });
    setSessionEmail(null);
    setStatus("idle");
    setMessage("Signed out.");
  }

  const unlocked = status === "unlocked" && sessionEmail;

  return (
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <div className="mx-auto flex max-w-2xl flex-col gap-6">
        <header className="flex flex-col gap-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-orange-600">
            Vakomana Jobs OS
          </p>
          <h1 className="text-3xl font-semibold">Private beta gate</h1>
          <p className="text-sm leading-6 text-slate-600">
            The beta is whitelist-only while the platform is being tested. Enter the email
            address you were invited with to unlock your profile and personal corpus.
          </p>
        </header>

        {unlocked ? (
          <section className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
            <p className="text-sm text-slate-600">
              Signed in as <span className="font-semibold text-slate-900">{sessionEmail}</span>.
            </p>
            <div className="flex flex-wrap gap-3">
              <a
                className="rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700"
                href="/corpus"
              >
                Open my corpus
              </a>
              <a
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium hover:bg-slate-100"
                href="/kyc"
              >
                KYC profile
              </a>
              <button
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium hover:bg-slate-100"
                onClick={handleSignOut}
                type="button"
              >
                Sign out
              </button>
            </div>
          </section>
        ) : (
          <form
            className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6"
            onSubmit={handleSubmit}
          >
            <label className={labelClass}>
              Whitelisted email
              <input
                className={inputClass}
                disabled={status === "checking"}
                name="email"
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                required
                type="email"
                value={email}
              />
            </label>

            <button
              className="mt-2 rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-60"
              disabled={status === "checking" || status === "unlocking"}
              type="submit"
            >
              {status === "checking"
                ? "Checking session…"
                : status === "unlocking"
                  ? "Unlocking…"
                  : "Unlock the beta"}
            </button>
          </form>
        )}

        {message && (
          <p
            className={
              status === "error"
                ? "rounded-md bg-red-50 px-3 py-2 text-sm text-red-700"
                : "rounded-md bg-green-50 px-3 py-2 text-sm text-green-700"
            }
          >
            {message}
          </p>
        )}

        <a className="text-sm font-medium text-orange-700 underline" href="/">
          ← Back to home
        </a>
      </div>
    </main>
  );
}

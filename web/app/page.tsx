"use client";

import { useEffect, useState } from "react";

const primaryLink =
  "w-fit rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700";
const secondaryAction =
  "w-fit rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium hover:bg-slate-100";

const features = [
  {
    href: "/corpus",
    title: "Personal corpus",
    body: "Upload your CV, certificates and transcripts. Every document is chunked, embedded and searchable — answers cite the excerpt they came from.",
  },
  {
    href: "/profile",
    title: "Candidate profile",
    body: "The Profiler agent reads your corpus and fills salary, notice, locations, work model and skills — with confidence and source for every field.",
  },
  {
    href: "/kyc",
    title: "KYC profile",
    body: "ID or work rights, NQF level, experience, location and languages place you in the right market tier.",
  },
  {
    href: "/gate",
    title: "Whitelist-only beta",
    body: "The platform is invite-only while it is being tested. Only invited emails can unlock a session.",
  },
];

type Status = "checking" | "idle" | "signed-in";

export default function Home() {
  const [sessionEmail, setSessionEmail] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("checking");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/session")
      .then((response) => response.json() as Promise<{ email: string | null }>)
      .then((json) => {
        if (cancelled) return;
        setSessionEmail(json.email ?? null);
        setStatus(json.email ? "signed-in" : "idle");
      })
      .catch(() => {
        if (!cancelled) setStatus("idle");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSignOut() {
    await fetch("/api/gate", { method: "DELETE" });
    setSessionEmail(null);
    setStatus("idle");
  }

  return (
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <div className="mx-auto flex max-w-4xl flex-col gap-8">
        <header className="flex flex-col gap-4">
          <p className="text-sm font-semibold uppercase tracking-wide text-orange-600">
            Vakomana Jobs OS
          </p>
          <h1 className="max-w-2xl text-4xl font-semibold leading-tight sm:text-5xl">
            Predictive end-to-end employment engine for South Africa.
          </h1>
          <p className="max-w-2xl text-lg leading-8 text-slate-700">
            Start with your KYC profile and a personal corpus of your own documents — the foundation
            for job forecasts, tailored CVs and interview prep.
          </p>
        </header>

        {status === "checking" ? (
          <section className="rounded-lg border border-slate-200 bg-white p-6">
            <p className="text-sm text-slate-500">Checking your beta session…</p>
          </section>
        ) : sessionEmail ? (
          <section className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
            <p className="text-sm text-slate-600">
              Signed in as <span className="font-semibold text-slate-900">{sessionEmail}</span>.
            </p>
            <div className="flex flex-wrap gap-3">
              <a className={primaryLink} href="/corpus">
                Open my corpus
              </a>
              <a className={secondaryAction} href="/profile">
                Candidate profile
              </a>
              <a className={secondaryAction} href="/kyc">
                KYC profile
              </a>
              <button className={secondaryAction} onClick={handleSignOut} type="button">
                Sign out
              </button>
            </div>
          </section>
        ) : (
          <section className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
            <p className="text-sm leading-6 text-slate-600">
              This beta is whitelist-only while the platform is being tested. Enter the email you
              were invited with to unlock your profile and personal corpus.
            </p>
            <a className={primaryLink} href="/gate">
              Unlock the beta
            </a>
          </section>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          {features.map((feature) => (
            <a
              className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white p-5 hover:border-orange-300 hover:bg-orange-50"
              href={feature.href}
              key={feature.href}
            >
              <h2 className="font-semibold">{feature.title}</h2>
              <p className="text-sm leading-6 text-slate-600">{feature.body}</p>
            </a>
          ))}
        </div>
      </div>
    </main>
  );
}

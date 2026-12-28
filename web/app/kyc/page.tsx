"use client";

import { useEffect, useState } from "react";

const TIERS = [
  { value: 1, label: "Tier 1 — SA citizen, matric (retail, call centre, learnerships)" },
  { value: 2, label: "Tier 2 — SA citizen, diploma/degree (grad programmes, corporate)" },
  { value: 3, label: "Tier 3 — Zim permit / asylum (scarce skills, SME, tech, freelance)" },
  { value: 4, label: "Tier 4 — No permit yet (side hustle + upskilling until docs ready)" },
];

const ID_TYPES = [
  { value: "sa_id", label: "SA ID" },
  { value: "zim_passport", label: "Zimbabwe passport" },
  { value: "asylum_permit", label: "Asylum permit" },
  { value: "other", label: "Other" },
];

const NQF_LEVELS = [
  { value: 0, label: "None" },
  { value: 4, label: "NQF 4 — Matric" },
  { value: 5, label: "NQF 5 — Certificate" },
  { value: 6, label: "NQF 6 — Diploma" },
  { value: 7, label: "NQF 7 — Degree" },
  { value: 8, label: "NQF 8 — Honours" },
  { value: 9, label: "NQF 9 — Masters" },
  { value: 10, label: "NQF 10 — Doctorate" },
];

const inputClass =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200";
const labelClass = "flex flex-col gap-1 text-sm font-medium text-slate-800";

export default function KycPage() {
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [message, setMessage] = useState("");
  const [sessionEmail, setSessionEmail] = useState<string | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/session")
      .then((response) => response.json() as Promise<{ email: string | null }>)
      .then((json) => {
        if (!cancelled) setSessionEmail(json.email ?? null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setCheckingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setStatus("saving");
    setMessage("");

    try {
      const response = await fetch("/api/kyc", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: data.get("full_name"),
          email: data.get("email"),
          location: data.get("location"),
          kyc_tier: Number(data.get("kyc_tier")),
          id_type: data.get("id_type"),
          nqf_level: Number(data.get("nqf_level")),
          years_experience: Number(data.get("years_experience")),
          languages: data.get("languages"),
          driver_license: data.get("driver_license"),
        }),
      });
      const json = (await response.json()) as { ok?: boolean; id?: number; error?: string };
      if (!response.ok) {
        throw new Error(json.error ?? "Something went wrong");
      }
      setStatus("saved");
      setMessage("Profile saved. Next: run the profiler to complete your candidate profile.");
      form.reset();
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "Something went wrong");
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <div className="mx-auto flex max-w-2xl flex-col gap-6">
        <header className="flex flex-col gap-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-orange-600">
            Vakomana Jobs OS
          </p>
          <h1 className="text-3xl font-semibold">KYC onboarding</h1>
          <p className="text-sm leading-6 text-slate-600">
            Tell us who you are so we can place you in the right KYC tier, filter the job
            hunter feed, and start your personal corpus.
          </p>
        </header>

        {!checkingSession && !sessionEmail && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Saving a profile needs a whitelisted beta session.{" "}
            <a className="font-medium underline" href="/gate">
              Unlock the beta
            </a>{" "}
            first.
          </p>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
          <label className={labelClass}>
            Full name
            <input className={inputClass} name="full_name" placeholder="Tendai Moyo" required type="text" />
          </label>

          <label className={labelClass}>
            Email
            <input
              className={inputClass}
              defaultValue={sessionEmail ?? ""}
              key={sessionEmail ?? "anonymous"}
              name="email"
              placeholder="you@example.com"
              required
              type="email"
            />
          </label>

          <label className={labelClass}>
            Location
            <input className={inputClass} name="location" placeholder="Johannesburg, Gauteng" required type="text" />
          </label>

          <label className={labelClass}>
            KYC tier
            <select className={inputClass} defaultValue="1" name="kyc_tier" required>
              {TIERS.map((tier) => (
                <option key={tier.value} value={tier.value}>
                  {tier.label}
                </option>
              ))}
            </select>
          </label>

          <label className={labelClass}>
            ID / work rights document
            <select className={inputClass} defaultValue="sa_id" name="id_type" required>
              {ID_TYPES.map((idType) => (
                <option key={idType.value} value={idType.value}>
                  {idType.label}
                </option>
              ))}
            </select>
          </label>

          <label className={labelClass}>
            Highest NQF level
            <select className={inputClass} defaultValue="4" name="nqf_level" required>
              {NQF_LEVELS.map((level) => (
                <option key={level.value} value={level.value}>
                  {level.label}
                </option>
              ))}
            </select>
          </label>

          <label className={labelClass}>
            Years of experience
            <input
              className={inputClass}
              defaultValue={0}
              max={60}
              min={0}
              name="years_experience"
              required
              type="number"
            />
          </label>

          <label className={labelClass}>
            Languages
            <input
              className={inputClass}
              name="languages"
              placeholder="English, Shona, Ndebele"
              type="text"
            />
          </label>

          <label className={labelClass}>
            Driver license
            <select className={inputClass} defaultValue="no" name="driver_license" required>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>

          <button
            className="mt-2 rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-60"
            disabled={status === "saving"}
            type="submit"
          >
            {status === "saving" ? "Saving…" : "Save my profile"}
          </button>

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
        </form>

        <div className="flex gap-4">
          <a className="text-sm font-medium text-orange-700 underline" href="/profile">
            Candidate profile
          </a>
          <a className="text-sm font-medium text-orange-700 underline" href="/corpus">
            Personal corpus
          </a>
          <a className="text-sm font-medium text-orange-700 underline" href="/">
            ← Back to home
          </a>
        </div>
      </div>
    </main>
  );
}

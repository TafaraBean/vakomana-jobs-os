"use client";

import { useCallback, useEffect, useState } from "react";

interface ProvenanceEntry {
  source: string;
  confidence: number;
  evidence?: string;
}
type Provenance = Record<string, ProvenanceEntry>;

interface CandidateProfile {
  email: string;
  full_name: string;
  location: string;
  salary_expectation: number;
  current_ctc: number;
  contract_preference: string;
  notice_period_days: number;
  preferred_locations: string;
  work_model: string;
  skills: string[];
  provenance: Provenance;
  updated_at: string;
}

const PROFILE_FIELDS = [
  "full_name",
  "location",
  "salary_expectation",
  "current_ctc",
  "contract_preference",
  "notice_period_days",
  "preferred_locations",
  "work_model",
  "skills",
] as const;

const FIELD_LABELS: Record<string, string> = {
  full_name: "Full name",
  location: "Location",
  salary_expectation: "Salary expectation (ZAR p.a.)",
  current_ctc: "Current CTC (ZAR p.a.)",
  contract_preference: "Contract preference",
  notice_period_days: "Notice period (days)",
  preferred_locations: "Preferred locations",
  work_model: "Work model",
  skills: "Skills",
};

const CONTRACT_OPTIONS = [
  { value: "", label: "Not set" },
  { value: "permanent", label: "Permanent" },
  { value: "contract", label: "Contract" },
  { value: "either", label: "Either" },
];

const WORK_MODEL_OPTIONS = [
  { value: "", label: "Not set" },
  { value: "onsite", label: "On-site" },
  { value: "hybrid", label: "Hybrid" },
  { value: "remote", label: "Remote" },
  { value: "either", label: "Either" },
];

const inputClass =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200";
const labelClass = "flex flex-col gap-1 text-sm font-medium text-slate-800";

function displayValue(profile: CandidateProfile, field: string): string {
  if (field === "salary_expectation" || field === "current_ctc") {
    const n = Number(profile[field as keyof CandidateProfile]);
    return n > 0 ? `R ${n.toLocaleString("en-ZA")}` : "—";
  }
  if (field === "notice_period_days") {
    const n = Number(profile.notice_period_days);
    return n > 0 ? `${n} days` : "—";
  }
  if (field === "skills") {
    return profile.skills.length ? profile.skills.join(", ") : "—";
  }
  const value = profile[field as keyof CandidateProfile];
  return typeof value === "string" && value ? value : "—";
}

export default function ProfilePage() {
  const [sessionEmail, setSessionEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/profile");
    if (!response.ok) return;
    const json = (await response.json()) as { profile: CandidateProfile | null };
    setProfile(json.profile);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/session");
        const json = (await response.json()) as { email: string | null };
        if (cancelled) return;
        setSessionEmail(json.email ?? null);
        if (json.email) await load();
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  async function runProfiler() {
    setExtracting(true);
    setMessage("");
    setFailed(false);
    try {
      const response = await fetch("/api/profile/extract", { method: "POST" });
      const json = (await response.json()) as {
        ok?: boolean;
        error?: string;
        message?: string;
        profile?: CandidateProfile;
      };
      if (!response.ok || !json.ok) throw new Error(json.error ?? "Profiler failed");
      if (json.profile) setProfile(json.profile);
      setMessage(json.message ?? "Profiler finished.");
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : "Profiler failed");
    } finally {
      setExtracting(false);
    }
  }

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSaving(true);
    setMessage("");
    setFailed(false);
    try {
      const response = await fetch("/api/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: data.get("full_name"),
          location: data.get("location"),
          salary_expectation: Number(data.get("salary_expectation") ?? 0),
          current_ctc: Number(data.get("current_ctc") ?? 0),
          contract_preference: data.get("contract_preference"),
          notice_period_days: Number(data.get("notice_period_days") ?? 0),
          preferred_locations: data.get("preferred_locations"),
          work_model: data.get("work_model"),
          skills: data.get("skills"),
        }),
      });
      const json = (await response.json()) as {
        ok?: boolean;
        error?: string;
        profile?: CandidateProfile;
      };
      if (!response.ok || !json.ok) throw new Error(json.error ?? "Could not save the profile");
      if (json.profile) setProfile(json.profile);
      setMessage("Profile saved.");
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : "Could not save the profile");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
        <div className="mx-auto max-w-3xl text-sm text-slate-600">Loading your profile…</div>
      </main>
    );
  }

  if (!sessionEmail) {
    return (
      <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
        <div className="mx-auto flex max-w-2xl flex-col gap-4">
          <h1 className="text-3xl font-semibold">Private beta gate</h1>
          <p className="text-sm leading-6 text-slate-600">
            Your candidate profile is locked. Sign in with a whitelisted email first.
          </p>
          <a
            className="w-fit rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700"
            href="/gate"
          >
            Unlock the beta
          </a>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <div className="mx-auto flex max-w-3xl flex-col gap-8">
        <header className="flex flex-col gap-1">
          <p className="text-sm font-semibold uppercase tracking-wide text-orange-600">
            Vakomana Jobs OS
          </p>
          <h1 className="text-3xl font-semibold">Candidate profile</h1>
          <p className="text-sm leading-6 text-slate-600">
            Signed in as <span className="font-semibold text-slate-900">{sessionEmail}</span>. Every
            field shows where it came from and how confident the Profiler agent is.
          </p>
        </header>

        <section className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Current profile</h2>
            <button
              className="w-fit rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-60"
              disabled={extracting}
              onClick={runProfiler}
              type="button"
            >
              {extracting ? "Reading your corpus…" : "Run profiler from my corpus"}
            </button>
          </div>
          <p className="text-xs text-slate-600">
            The Profiler reads your uploaded documents and fills any empty field with a confidence
            score and a quoted source.
          </p>

          {!profile && (
            <p className="text-sm text-slate-600">
              No profile yet. Run the profiler, or fill in the form below and save.
            </p>
          )}

          {profile && (
            <dl className="flex flex-col gap-3">
              {PROFILE_FIELDS.map((field) => {
                const provenance = profile.provenance?.[field];
                return (
                  <div
                    className="flex flex-col gap-0.5 border-b border-slate-100 pb-2 last:border-b-0"
                    key={field}
                  >
                    <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      {FIELD_LABELS[field]}
                    </dt>
                    <dd className="text-sm text-slate-900">{displayValue(profile, field)}</dd>
                    {provenance && (
                      <dd className="text-xs text-slate-600">
                        {provenance.source} · {Math.round(provenance.confidence * 100)}% confidence
                        {provenance.evidence ? ` · “${provenance.evidence}”` : ""}
                      </dd>
                    )}
                  </div>
                );
              })}
            </dl>
          )}
        </section>
        
        <section className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-6">
          <h2 className="text-lg font-semibold">Edit profile</h2>
          <form
            className="flex flex-col gap-4"
            key={profile?.updated_at ?? "empty"}
            onSubmit={handleSave}
          >
            <label className={labelClass}>
              Full name
              <input
                className={inputClass}
                defaultValue={profile?.full_name ?? ""}
                name="full_name"
                type="text"
              />
            </label>
            <label className={labelClass}>
              Location
              <input
                className={inputClass}
                defaultValue={profile?.location ?? ""}
                name="location"
                type="text"
              />
            </label>
            <label className={labelClass}>
              Salary expectation (ZAR per year)
              <input
                className={inputClass}
                defaultValue={profile?.salary_expectation ?? 0}
                min={0}
                name="salary_expectation"
                type="number"
              />
            </label>
            <label className={labelClass}>
              Current CTC (ZAR per year)
              <input
                className={inputClass}
                defaultValue={profile?.current_ctc ?? 0}
                min={0}
                name="current_ctc"
                type="number"
              />
            </label>
            <label className={labelClass}>
              Contract preference
              <select
                className={inputClass}
                defaultValue={profile?.contract_preference ?? ""}
                name="contract_preference"
              >
                {CONTRACT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={labelClass}>
              Notice period (days)
              <input
                className={inputClass}
                defaultValue={profile?.notice_period_days ?? 0}
                max={365}
                min={0}
                name="notice_period_days"
                type="number"
              />
            </label>
            <label className={labelClass}>
              Preferred locations
              <input
                className={inputClass}
                defaultValue={profile?.preferred_locations ?? ""}
                name="preferred_locations"
                placeholder="Johannesburg, Cape Town"
                type="text"
              />
            </label>
            <label className={labelClass}>
              Work model
              <select className={inputClass} defaultValue={profile?.work_model ?? ""} name="work_model">
                {WORK_MODEL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={labelClass}>
              Skills
              <input
                className={inputClass}
                defaultValue={(profile?.skills ?? []).join(", ")}
                name="skills"
                placeholder="SQL, Excel, IFRS"
                type="text"
              />
            </label>

            <button
              className="w-fit rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-60"
              disabled={saving}
              type="submit"
            >
              {saving ? "Saving…" : "Save profile"}
            </button>

            {message && (
              <p
                className={
                  failed
                    ? "rounded-md bg-red-50 px-3 py-2 text-sm text-red-700"
                    : "rounded-md bg-green-50 px-3 py-2 text-sm text-green-700"
                }
              >
                {message}
              </p>
            )}
          </form>
        </section>

        <div className="flex gap-4">
          <a className="text-sm font-medium text-orange-700 underline" href="/corpus">
            Personal corpus
          </a>
          <a className="text-sm font-medium text-orange-700 underline" href="/kyc">
            KYC profile
          </a>
          <a className="text-sm font-medium text-orange-700 underline" href="/">
            ← Back to home
          </a>
        </div>

      </div>
    </main>
  );
}


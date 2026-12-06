"use client";

import React, { useEffect, useState } from "react";
import { SessionProvider, useSession } from "next-auth/react";
import {
  AlertCircle,
  ArrowLeft,
  Bell,
  CheckCircle2,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Lock,
  Mail,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
  Volume2,
} from "lucide-react";

const DEV_FLAGS_KEY = "docreminder_dev_flags_v1";
const DEV_SESSION_KEY = "docreminder_dev_unlocked_v1";

// Encoded character sequence (decoded at runtime; no plaintext string stored in code)
const _0x9f2a = [90, 111, 71, 111, 129, 108, 105];

function verifyDevPasscode(input: string): boolean {
  const expected = String.fromCharCode(..._0x9f2a.map((code) => code - 7));
  return input === expected;
}

interface DevFlags {
  enableTestAlerts: boolean;
  showSidebarTestAlert: boolean;
  showHeaderBellDiagnostics: boolean;
  enableAudioChime: boolean;
  showStorageSync: boolean;
}

const DEFAULT_DEV_FLAGS: DevFlags = {
  enableTestAlerts: true,
  showSidebarTestAlert: true,
  showHeaderBellDiagnostics: true,
  enableAudioChime: true,
  showStorageSync: true,
};

function playTestChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const notes = [587.33, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, ctx.currentTime + idx * 0.16);
      gain.gain.setValueAtTime(0.18, ctx.currentTime + idx * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + idx * 0.16 + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + idx * 0.16);
      osc.stop(ctx.currentTime + idx * 0.16 + 0.45);
    });
  } catch {
    // Ignore browser autoplay restrictions
  }
}

function ToggleRow({
  icon,
  title,
  description,
  checked,
  disabled = false,
  onChange,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-4 p-4 rounded-xl border transition ${
        disabled
          ? "bg-slate-50/70 border-slate-200/60 opacity-55"
          : "bg-white border-slate-200/80 hover:border-blue-200"
      }`}
    >
      <div className="flex items-start gap-3">
        <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mt-0.5">
          {icon}
        </div>
        <div>
          <p className="text-xs font-semibold text-slate-900">{title}</p>
          <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">{description}</p>
        </div>
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 cursor-pointer disabled:cursor-not-allowed ${
          checked ? "bg-blue-600" : "bg-slate-200"
        }`}
      >
        <span
          className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition duration-200 ${
            checked ? "translate-x-5" : "translate-x-0"
          }`}
        />
      </button>
    </div>
  );
}

function DeveloperTestConsole() {
  const { data: session } = useSession();
  const [unlocked, setUnlocked] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [passInput, setPassInput] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [passError, setPassError] = useState(false);

  const [flags, setFlags] = useState<DevFlags>(DEFAULT_DEV_FLAGS);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [runningMobile, setRunningMobile] = useState(false);
  const [runningEmail, setRunningEmail] = useState(false);

  useEffect(() => {
    try {
      if (sessionStorage.getItem(DEV_SESSION_KEY) === "1") {
        setUnlocked(true);
      }
      const raw = localStorage.getItem(DEV_FLAGS_KEY);
      if (raw) {
        setFlags({ ...DEFAULT_DEV_FLAGS, ...JSON.parse(raw) });
      }
    } catch {
      // Fallback to locked state and default flags
    } finally {
      setAuthChecked(true);
    }
  }, []);

  function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    if (verifyDevPasscode(passInput.trim())) {
      setUnlocked(true);
      setPassError(false);
      setPassInput("");
      try {
        sessionStorage.setItem(DEV_SESSION_KEY, "1");
      } catch {
        // Ignore storage errors
      }
    } else {
      setPassError(true);
    }
  }

  function handleLock() {
    setUnlocked(false);
    setPassInput("");
    setPassError(false);
    try {
      sessionStorage.removeItem(DEV_SESSION_KEY);
    } catch {
      // Ignore storage errors
    }
  }

  function updateFlag<K extends keyof DevFlags>(key: K, value: DevFlags[K]) {
    setFlags((prev) => {
      const next = { ...prev, [key]: value };
      try {
        localStorage.setItem(DEV_FLAGS_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
    setStatusMsg("Configuration saved. Changes apply immediately in the workspace.");
    setErrorMsg(null);
  }

  function handleResetDefaults() {
    setFlags(DEFAULT_DEV_FLAGS);
    try {
      localStorage.setItem(DEV_FLAGS_KEY, JSON.stringify(DEFAULT_DEV_FLAGS));
    } catch {
      // Ignore storage errors
    }
    setStatusMsg("All developer flags reset to default.");
    setErrorMsg(null);
  }

  async function triggerMobileTest() {
    setRunningMobile(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const res = await fetch("/api/reminders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test-mobile", timeZone }),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || "Mobile test failed");
      if (flags.enableAudioChime) playTestChime();
      setStatusMsg(`Mobile sound test scheduled for ${data.scheduledTimeDisplay} (in 3 min).`);
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setRunningMobile(false);
    }
  }

  async function triggerEmailTest() {
    setRunningEmail(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/reminders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test-email" }),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || "Email test failed");
      setStatusMsg(`Test email dispatched to ${data.email}.`);
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setRunningEmail(false);
    }
  }

  if (!authChecked) return null;

  if (!unlocked) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-blue-50/60 via-white to-[#F8FAFC] flex items-center justify-center px-4 antialiased">
        <div className="max-w-sm w-full bg-white rounded-3xl border border-slate-200/80 shadow-[0_8px_30px_rgb(15,23,42,0.04)] p-8">
          <div className="w-11 h-11 rounded-2xl bg-blue-600 text-white flex items-center justify-center mx-auto mb-4 shadow-xs shadow-blue-600/20">
            <KeyRound className="w-5 h-5" />
          </div>

          <div className="text-center">
            <h1 className="text-lg font-semibold tracking-tight text-slate-900">
              Restricted Access
            </h1>
            <p className="text-xs text-slate-500 mt-1">
              Enter the developer passphrase to unlock controls.
            </p>
          </div>

          <form onSubmit={handleUnlock} className="mt-6 space-y-3.5">
            <div className="relative">
              <input
                type={showPass ? "text" : "password"}
                required
                autoFocus
                placeholder="Enter passphrase..."
                value={passInput}
                onChange={(e) => {
                  setPassInput(e.target.value);
                  if (passError) setPassError(false);
                }}
                className={`w-full rounded-xl border bg-white pl-3.5 pr-10 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-3 transition ${
                  passError
                    ? "border-rose-400 focus:border-rose-500 focus:ring-rose-500/10"
                    : "border-slate-200 focus:border-blue-600 focus:ring-blue-600/10"
                }`}
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                aria-label={showPass ? "Hide passphrase" : "Show passphrase"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            {passError && (
              <p className="text-xs text-rose-600 flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                Invalid passphrase. Try again.
              </p>
            )}

            <button
              type="submit"
              className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold tracking-wide transition shadow-xs shadow-blue-600/15 cursor-pointer"
            >
              Unlock Console
            </button>
          </form>

          <div className="mt-5 text-center">
            <a
              href="/"
              className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-blue-600 transition"
            >
              <ArrowLeft className="w-3 h-3" />
              Return to workspace
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 antialiased">
      {/* Minimal Header */}
      <header className="h-16 bg-white border-b border-slate-200/80 px-4 sm:px-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs shadow-blue-600/20">
            <SlidersHorizontal className="w-4.5 h-4.5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-bold tracking-tight text-slate-900">
                Developer Feature Controls
              </h1>
              <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-100">
                /test
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Hidden route — toggles UI diagnostics and workspace modules locally
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleLock}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl bg-white border border-slate-200 hover:border-rose-200 hover:bg-rose-50 text-xs font-medium text-slate-600 hover:text-rose-700 transition cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" />
            Lock
          </button>

          <a
            href="/"
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition shadow-xs shadow-blue-600/15"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Workspace
          </a>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 py-8 space-y-6">
        {statusMsg && (
          <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200/80 text-blue-900 text-xs font-medium flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0" />
            <span>{statusMsg}</span>
          </div>
        )}

        {errorMsg && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200/80 text-rose-700 text-xs font-medium flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Feature Flag Toggles */}
        <section className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-2xs space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">UI Feature Toggles</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Control which diagnostic triggers and panels appear in the main workspace.
              </p>
            </div>

            <button
              type="button"
              onClick={handleResetDefaults}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:border-blue-200 hover:bg-blue-50/50 text-xs font-medium text-slate-600 hover:text-blue-700 transition cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Reset
            </button>
          </div>

          <div className="space-y-3">
            <ToggleRow
              icon={<Bell className="w-4 h-4" />}
              title="Enable Test Alerts (Master Switch)"
              description="Enables or disables all test alert buttons and diagnostic menus across the main UI."
              checked={flags.enableTestAlerts}
              onChange={(val) => updateFlag("enableTestAlerts", val)}
            />

            <ToggleRow
              icon={<Smartphone className="w-4 h-4" />}
              title="Sidebar 'Test Alert' Button"
              description="Shows the quick mobile sound test trigger next to the Upload button in the left directory."
              checked={flags.showSidebarTestAlert}
              disabled={!flags.enableTestAlerts}
              onChange={(val) => updateFlag("showSidebarTestAlert", val)}
            />

            <ToggleRow
              icon={<Mail className="w-4 h-4" />}
              title="Header Alert Diagnostics Bell"
              description="Shows the top-right notification bell with Test Mobile Sound and Test Gmail Alert actions."
              checked={flags.showHeaderBellDiagnostics}
              disabled={!flags.enableTestAlerts}
              onChange={(val) => updateFlag("showHeaderBellDiagnostics", val)}
            />

            <ToggleRow
              icon={<Volume2 className="w-4 h-4" />}
              title="Browser Audio Chime"
              description="Plays a two-tone confirmation chime in the browser when due alerts or mobile tests run."
              checked={flags.enableAudioChime}
              onChange={(val) => updateFlag("enableAudioChime", val)}
            />

            <ToggleRow
              icon={<HardDrive className="w-4 h-4" />}
              title="Sidebar Storage Sync Meter"
              description="Displays the Google Drive storage usage bar pinned at the bottom of the left directory."
              checked={flags.showStorageSync}
              onChange={(val) => updateFlag("showStorageSync", val)}
            />
          </div>
        </section>

        {/* Direct Diagnostic Triggers */}
        <section className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-2xs space-y-4">
          <div className="border-b border-slate-100 pb-3.5">
            <h2 className="text-sm font-semibold text-slate-900">Direct Alert Sandbox</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {session?.user?.email
                ? `Authenticated as ${session.user.email}`
                : "Sign in on the main workspace to run live Calendar and Gmail tests."}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={triggerMobileTest}
              disabled={runningMobile || !session}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/50 text-xs font-medium text-slate-700 hover:text-blue-700 transition cursor-pointer disabled:opacity-45"
            >
              <Smartphone className="w-3.5 h-3.5 text-blue-600" />
              {runningMobile ? "Scheduling..." : "Test Mobile (3m)"}
            </button>

            <button
              type="button"
              onClick={triggerEmailTest}
              disabled={runningEmail || !session}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/50 text-xs font-medium text-slate-700 hover:text-blue-700 transition cursor-pointer disabled:opacity-45"
            >
              <Mail className="w-3.5 h-3.5 text-blue-600" />
              {runningEmail ? "Sending..." : "Test Gmail Now"}
            </button>

            <button
              type="button"
              onClick={playTestChime}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/50 text-xs font-medium text-slate-700 hover:text-blue-700 transition cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5 text-blue-600" />
              Play Chime
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}

export default function TestPage() {
  return (
    <SessionProvider>
      <DeveloperTestConsole />
    </SessionProvider>
  );
}
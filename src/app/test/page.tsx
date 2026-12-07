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
  Moon,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Volume2,
} from "lucide-react";

const DEV_FLAGS_KEY = "docreminder_dev_flags_v1";
const DEV_SESSION_KEY = "docreminder_dev_unlocked_v1";
const THEME_CACHE_KEY = "docreminder_theme_v1";

// Encoded character sequence (decoded at runtime; no plaintext string stored in code)
const _0x9f2a = [90, 111, 71, 111, 129, 108, 105];

function verifyDevPasscode(input: string): boolean {
  const expected = String.fromCharCode(..._0x9f2a.map((code) => code - 7));
  return input === expected;
}

function getErrMsg(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "Something went wrong";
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
  darkMode = false,
  onChange,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  darkMode?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div
      className={`flex items-start sm:items-center justify-between gap-3 sm:gap-4 p-3.5 sm:p-4 rounded-xl border transition ${
        disabled
          ? darkMode
            ? "bg-slate-800/40 border-slate-800 opacity-50"
            : "bg-slate-50/70 border-slate-200/60 opacity-55"
          : darkMode
            ? "bg-slate-800/70 border-slate-700/80 hover:border-blue-500/50"
            : "bg-white border-slate-200/80 hover:border-blue-200"
      }`}
    >
      <div className="flex items-start gap-2.5 sm:gap-3 min-w-0">
        <div
          className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
            darkMode
              ? "bg-blue-950/70 text-blue-400"
              : "bg-blue-50 text-blue-600"
          }`}
        >
          {icon}
        </div>
        <div className="min-w-0">
          <p
            className={`text-xs font-semibold leading-snug ${
              darkMode ? "text-slate-100" : "text-slate-900"
            }`}
          >
            {title}
          </p>
          <p
            className={`text-[11px] mt-0.5 leading-relaxed ${
              darkMode ? "text-slate-400" : "text-slate-500"
            }`}
          >
            {description}
          </p>
        </div>
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 cursor-pointer disabled:cursor-not-allowed mt-0.5 sm:mt-0 ${
          checked
            ? "bg-blue-600"
            : darkMode
              ? "bg-slate-700"
              : "bg-slate-200"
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
  const [darkMode, setDarkMode] = useState(false);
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
      const savedTheme = localStorage.getItem(THEME_CACHE_KEY);
      if (savedTheme === "dark") {
        setDarkMode(true);
      } else if (savedTheme === "light") {
        setDarkMode(false);
      } else if (
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches
      ) {
        setDarkMode(true);
      }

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

    function handleStorageSync(e: StorageEvent) {
      if (e.key === THEME_CACHE_KEY) {
        setDarkMode(e.newValue === "dark");
      }
      if (e.key === DEV_FLAGS_KEY && e.newValue) {
        try {
          setFlags({ ...DEFAULT_DEV_FLAGS, ...JSON.parse(e.newValue) });
        } catch {
          // Ignore malformed flags
        }
      }
    }

    window.addEventListener("storage", handleStorageSync);
    return () => window.removeEventListener("storage", handleStorageSync);
  }, []);

  function toggleDarkMode() {
    setDarkMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(THEME_CACHE_KEY, next ? "dark" : "light");
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }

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
    } catch (err: unknown) {
      setErrorMsg(getErrMsg(err));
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
    } catch (err: unknown) {
      setErrorMsg(getErrMsg(err));
    } finally {
      setRunningEmail(false);
    }
  }

  if (!authChecked) return null;

  if (!unlocked) {
    return (
      <div
        className={`min-h-[100dvh] flex items-center justify-center px-4 py-8 antialiased transition-colors duration-200 ${
          darkMode
            ? "bg-gradient-to-b from-slate-950 via-slate-900 to-slate-950"
            : "bg-gradient-to-b from-blue-50/60 via-white to-[#F8FAFC]"
        }`}
      >
        <div
          className={`max-w-sm w-full rounded-2xl sm:rounded-3xl border p-6 sm:p-8 relative transition-colors ${
            darkMode
              ? "bg-slate-900 border-slate-800 shadow-2xl"
              : "bg-white border-slate-200/80 shadow-[0_8px_30px_rgb(15,23,42,0.04)]"
          }`}
        >
          <button
            type="button"
            onClick={toggleDarkMode}
            title={darkMode ? "Switch to Light Mode" : "Switch to Night Mode"}
            aria-label="Toggle night mode"
            className={`absolute top-4 right-4 sm:top-5 sm:right-5 w-8 h-8 rounded-xl border flex items-center justify-center transition cursor-pointer ${
              darkMode
                ? "border-slate-700 bg-slate-800 hover:bg-slate-700 text-amber-400"
                : "border-slate-200/90 bg-white hover:bg-slate-50 text-slate-600"
            }`}
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>

          <div className="w-11 h-11 rounded-2xl bg-blue-600 text-white flex items-center justify-center mx-auto mb-4 shadow-xs shadow-blue-600/20">
            <KeyRound className="w-5 h-5" />
          </div>

          <div className="text-center">
            <h1
              className={`text-lg font-semibold tracking-tight ${
                darkMode ? "text-slate-100" : "text-slate-900"
              }`}
            >
              Restricted Access
            </h1>
            <p
              className={`text-xs mt-1 ${
                darkMode ? "text-slate-400" : "text-slate-500"
              }`}
            >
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
                className={`w-full rounded-xl border pl-3.5 pr-10 py-2.5 text-base sm:text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 transition ${
                  darkMode
                    ? "bg-slate-800 text-slate-100"
                    : "bg-white text-slate-900"
                } ${
                  passError
                    ? "border-rose-400 focus:border-rose-500 focus:ring-rose-500/15"
                    : darkMode
                      ? "border-slate-700 focus:border-blue-500 focus:ring-blue-500/15"
                      : "border-slate-200 focus:border-blue-600 focus:ring-blue-600/10"
                }`}
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                aria-label={showPass ? "Hide passphrase" : "Show passphrase"}
                className={`absolute right-3 top-1/2 -translate-y-1/2 p-1 cursor-pointer ${
                  darkMode
                    ? "text-slate-400 hover:text-slate-200"
                    : "text-slate-400 hover:text-slate-600"
                }`}
              >
                {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            {passError && (
              <p
                className={`text-xs flex items-center gap-1.5 ${
                  darkMode ? "text-rose-400" : "text-rose-600"
                }`}
              >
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
              className={`inline-flex items-center gap-1 text-xs transition ${
                darkMode
                  ? "text-slate-400 hover:text-blue-400"
                  : "text-slate-400 hover:text-blue-600"
              }`}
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
    <div
      className={`min-h-[100dvh] antialiased transition-colors duration-200 ${
        darkMode ? "bg-slate-950 text-slate-100" : "bg-[#F8FAFC] text-slate-900"
      }`}
    >
      {/* Responsive Sticky Header */}
      <header
        className={`sticky top-0 z-30 h-16 border-b px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4 transition-colors ${
          darkMode
            ? "bg-slate-900/95 border-slate-800 backdrop-blur-sm"
            : "bg-white/95 border-slate-200/80 backdrop-blur-sm"
        }`}
      >
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs shadow-blue-600/20 shrink-0">
            <SlidersHorizontal className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <h1
                className={`text-xs sm:text-sm font-bold tracking-tight truncate ${
                  darkMode ? "text-slate-100" : "text-slate-900"
                }`}
              >
                Developer Controls
              </h1>
              <span
                className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 sm:px-2 py-0.5 rounded-md border shrink-0 ${
                  darkMode
                    ? "bg-blue-950/70 text-blue-300 border-blue-800/80"
                    : "bg-blue-50 text-blue-700 border-blue-100"
                }`}
              >
                /test
              </span>
            </div>
            <p className="hidden sm:block text-[11px] text-slate-400 truncate">
              Hidden route — toggles UI diagnostics and workspace modules locally
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleDarkMode}
            title={darkMode ? "Switch to Light Mode" : "Switch to Night Mode"}
            aria-label="Toggle night mode"
            className={`w-9 h-9 rounded-xl border flex items-center justify-center transition cursor-pointer ${
              darkMode
                ? "border-slate-700 bg-slate-800 hover:bg-slate-700 text-amber-400"
                : "border-slate-200/90 bg-white hover:bg-slate-50 text-slate-600"
            }`}
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={handleLock}
            title="Lock Developer Console"
            aria-label="Lock Developer Console"
            className={`inline-flex items-center justify-center gap-1.5 w-9 sm:w-auto h-9 sm:px-3 rounded-xl border text-xs font-medium transition cursor-pointer ${
              darkMode
                ? "bg-slate-800 border-slate-700 hover:border-rose-800 hover:bg-rose-950/60 text-slate-200 hover:text-rose-300"
                : "bg-white border-slate-200 hover:border-rose-200 hover:bg-rose-50 text-slate-600 hover:text-rose-700"
            }`}
          >
            <Lock className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Lock</span>
          </button>

          <a
            href="/"
            className="inline-flex items-center gap-1.5 h-9 px-2.5 sm:px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition shadow-xs shadow-blue-600/15"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Workspace</span>
          </a>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-3.5 sm:px-6 py-5 sm:py-8 space-y-4 sm:space-y-6">
        {statusMsg && (
          <div
            className={`p-3.5 rounded-xl border text-xs font-medium flex items-start sm:items-center gap-2 ${
              darkMode
                ? "bg-blue-950/60 border-blue-900/80 text-blue-200"
                : "bg-blue-50 border-blue-200/80 text-blue-900"
            }`}
          >
            <CheckCircle2 className="w-4 h-4 text-blue-500 shrink-0 mt-0.5 sm:mt-0" />
            <span>{statusMsg}</span>
          </div>
        )}

        {errorMsg && (
          <div
            className={`p-3.5 rounded-xl border text-xs font-medium flex items-start sm:items-center gap-2 ${
              darkMode
                ? "bg-rose-950/60 border-rose-900/80 text-rose-200"
                : "bg-rose-50 border-rose-200/80 text-rose-700"
            }`}
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 sm:mt-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Feature Flag Toggles */}
        <section
          className={`rounded-2xl border p-4 sm:p-6 shadow-2xs space-y-4 transition-colors ${
            darkMode
              ? "bg-slate-900 border-slate-800"
              : "bg-white border-slate-200/80"
          }`}
        >
          <div
            className={`flex flex-wrap items-start sm:items-center justify-between gap-3 border-b pb-3.5 ${
              darkMode ? "border-slate-800" : "border-slate-100"
            }`}
          >
            <div className="min-w-0">
              <h2
                className={`text-sm font-semibold ${
                  darkMode ? "text-slate-100" : "text-slate-900"
                }`}
              >
                UI Feature Toggles
              </h2>
              <p
                className={`text-xs mt-0.5 ${
                  darkMode ? "text-slate-400" : "text-slate-500"
                }`}
              >
                Control which diagnostic triggers and panels appear in the main workspace.
              </p>
            </div>

            <button
              type="button"
              onClick={handleResetDefaults}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition cursor-pointer shrink-0 ${
                darkMode
                  ? "border-slate-700 bg-slate-800 hover:border-blue-500/50 hover:bg-blue-950/40 text-slate-300 hover:text-blue-300"
                  : "border-slate-200 hover:border-blue-200 hover:bg-blue-50/50 text-slate-600 hover:text-blue-700"
              }`}
            >
              <RotateCcw className="w-3 h-3" />
              Reset
            </button>
          </div>

          <div className="space-y-2.5 sm:space-y-3">
            <ToggleRow
              icon={<Bell className="w-4 h-4" />}
              title="Enable Test Alerts (Master Switch)"
              description="Enables or disables all test alert buttons and diagnostic menus across the main UI."
              checked={flags.enableTestAlerts}
              darkMode={darkMode}
              onChange={(val) => updateFlag("enableTestAlerts", val)}
            />

            <ToggleRow
              icon={<Smartphone className="w-4 h-4" />}
              title="Sidebar 'Test Alert' Dropdown"
              description="Shows the mobile and email test alert dropdown inside the left directory."
              checked={flags.showSidebarTestAlert}
              disabled={!flags.enableTestAlerts}
              darkMode={darkMode}
              onChange={(val) => updateFlag("showSidebarTestAlert", val)}
            />

            <ToggleRow
              icon={<Mail className="w-4 h-4" />}
              title="Header Alert Diagnostics Bell"
              description="Shows the top-right notification bell with Test Mobile Sound and Test Gmail Alert actions."
              checked={flags.showHeaderBellDiagnostics}
              disabled={!flags.enableTestAlerts}
              darkMode={darkMode}
              onChange={(val) => updateFlag("showHeaderBellDiagnostics", val)}
            />

            <ToggleRow
              icon={<Volume2 className="w-4 h-4" />}
              title="Browser Audio Chime"
              description="Plays a two-tone confirmation chime in the browser when due alerts or mobile tests run."
              checked={flags.enableAudioChime}
              darkMode={darkMode}
              onChange={(val) => updateFlag("enableAudioChime", val)}
            />

            <ToggleRow
              icon={<HardDrive className="w-4 h-4" />}
              title="Sidebar Storage Sync Meter"
              description="Displays the Google Drive storage usage bar pinned at the bottom of the left directory."
              checked={flags.showStorageSync}
              darkMode={darkMode}
              onChange={(val) => updateFlag("showStorageSync", val)}
            />
          </div>
        </section>

        {/* Direct Diagnostic Triggers */}
        <section
          className={`rounded-2xl border p-4 sm:p-6 shadow-2xs space-y-4 transition-colors ${
            darkMode
              ? "bg-slate-900 border-slate-800"
              : "bg-white border-slate-200/80"
          }`}
        >
          <div
            className={`border-b pb-3.5 ${
              darkMode ? "border-slate-800" : "border-slate-100"
            }`}
          >
            <h2
              className={`text-sm font-semibold ${
                darkMode ? "text-slate-100" : "text-slate-900"
              }`}
            >
              Direct Alert Sandbox
            </h2>
            <p
              className={`text-xs mt-0.5 break-all sm:break-normal ${
                darkMode ? "text-slate-400" : "text-slate-500"
              }`}
            >
              {session?.user?.email
                ? `Authenticated as ${session.user.email}`
                : "Sign in on the main workspace to run live Calendar and Gmail tests."}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={triggerMobileTest}
              disabled={runningMobile || !session}
              className={`flex items-center justify-center gap-2 py-2.5 px-3.5 rounded-xl border text-xs font-medium transition cursor-pointer disabled:opacity-45 ${
                darkMode
                  ? "border-slate-700 bg-slate-800 hover:border-blue-500/50 hover:bg-blue-950/40 text-slate-200 hover:text-blue-300"
                  : "border-slate-200 hover:border-blue-300 hover:bg-blue-50/50 text-slate-700 hover:text-blue-700"
              }`}
            >
              <Smartphone className="w-3.5 h-3.5 text-blue-500 shrink-0" />
              <span>{runningMobile ? "Scheduling..." : "Test Mobile (3m)"}</span>
            </button>

            <button
              type="button"
              onClick={triggerEmailTest}
              disabled={runningEmail || !session}
              className={`flex items-center justify-center gap-2 py-2.5 px-3.5 rounded-xl border text-xs font-medium transition cursor-pointer disabled:opacity-45 ${
                darkMode
                  ? "border-slate-700 bg-slate-800 hover:border-blue-500/50 hover:bg-blue-950/40 text-slate-200 hover:text-blue-300"
                  : "border-slate-200 hover:border-blue-300 hover:bg-blue-50/50 text-slate-700 hover:text-blue-700"
              }`}
            >
              <Mail className="w-3.5 h-3.5 text-blue-500 shrink-0" />
              <span>{runningEmail ? "Sending..." : "Test Gmail Now"}</span>
            </button>

            <button
              type="button"
              onClick={playTestChime}
              className={`flex items-center justify-center gap-2 py-2.5 px-3.5 rounded-xl border text-xs font-medium transition cursor-pointer ${
                darkMode
                  ? "border-slate-700 bg-slate-800 hover:border-blue-500/50 hover:bg-blue-950/40 text-slate-200 hover:text-blue-300"
                  : "border-slate-200 hover:border-blue-300 hover:bg-blue-50/50 text-slate-700 hover:text-blue-700"
              }`}
            >
              <Volume2 className="w-3.5 h-3.5 text-blue-500 shrink-0" />
              <span>Play Chime</span>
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
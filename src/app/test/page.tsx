"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  BellRing,
  Check,
  CheckCircle2,
  FileText,
  Mail,
  Moon,
  RotateCcw,
  Sliders,
  Smartphone,
  Sun,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";

interface DevFlags {
  enableTestAlerts: boolean;
  showSidebarTestAlert: boolean;
  showHeaderBellDiagnostics: boolean;
  enableAudioChime: boolean;
  showStorageSync: boolean;
}

const DEV_FLAGS_KEY = "docreminder_dev_flags_v1";
const THEME_CACHE_KEY = "docreminder_theme_v1";

const MAX_LEAD_MONTHS = 12;
const MAX_LEAD_DAYS = 365;

const DEFAULT_DEV_FLAGS: DevFlags = {
  enableTestAlerts: true,
  showSidebarTestAlert: true,
  showHeaderBellDiagnostics: true,
  enableAudioChime: true,
  showStorageSync: true,
};

const SAMPLE_CHECK_ITEMS = [
  { id: "chk-passport", label: "Passport Renewal Check", meta: "Desktop alert chime on check" },
  { id: "chk-license", label: "Trade License Check", meta: "Desktop alert chime on check" },
  { id: "chk-insurance", label: "Medical Insurance Check", meta: "Desktop alert chime on check" },
];

let cachedChimeUrl: string | null = null;
let pendingChimeOnInteraction = false;

function getChimeWavUrl(): string | null {
  if (typeof window === "undefined") return null;
  if (cachedChimeUrl) return cachedChimeUrl;

  const sampleRate = 22050;
  const durationSec = 1.1;
  const numSamples = Math.floor(sampleRate * durationSec);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, numSamples * 2, true);

  const notes = [
    { freq: 523.25, start: 0.0, len: 0.35 },
    { freq: 659.25, start: 0.18, len: 0.38 },
    { freq: 783.99, start: 0.36, len: 0.65 },
  ];

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    let sample = 0;
    for (const n of notes) {
      if (t >= n.start && t <= n.start + n.len) {
        const localT = t - n.start;
        const env = Math.min(1, localT / 0.02) * Math.exp(-3.5 * localT);
        sample += Math.sin(2 * Math.PI * n.freq * localT) * env * 0.45;
      }
    }
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + i * 2, clamped * 32767, true);
  }

  const blob = new Blob([buffer], { type: "audio/wav" });
  cachedChimeUrl = URL.createObjectURL(blob);
  return cachedChimeUrl;
}

function primeDesktopAudio() {
  getChimeWavUrl();
}

async function playNotificationChime(): Promise<boolean> {
  try {
    const url = getChimeWavUrl();
    if (!url) return false;
    const audio = new Audio(url);
    audio.volume = 1.0;
    await audio.play();
    pendingChimeOnInteraction = false;
    return true;
  } catch {
    pendingChimeOnInteraction = true;
    return false;
  }
}

async function parseApiResponse(res: Response) {
  const rawText = await res.text();
  try {
    return JSON.parse(rawText);
  } catch {
    throw new Error(
      `Server returned an unexpected response (HTTP ${res.status}): ${rawText.slice(0, 140)}`
    );
  }
}

export default function TestConsolePage() {
  const [darkMode, setDarkMode] = useState(false);
  const [devFlags, setDevFlags] = useState<DevFlags>(DEFAULT_DEV_FLAGS);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [testMonths, setTestMonths] = useState<string>("0");
  const [testDays, setTestDays] = useState<string>("0");
  const [leadLimitToast, setLeadLimitToast] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testingMobile, setTestingMobile] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    try {
      const savedTheme = localStorage.getItem(THEME_CACHE_KEY);
      if (savedTheme === "dark") {
        setDarkMode(true);
      } else if (
        !savedTheme &&
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches
      ) {
        setDarkMode(true);
      }

      const rawFlags = localStorage.getItem(DEV_FLAGS_KEY);
      if (rawFlags) {
        const parsed = JSON.parse(rawFlags);
        setDevFlags({
          ...DEFAULT_DEV_FLAGS,
          ...parsed,
          enableAudioChime: parsed.enableAudioChime ?? true,
        });
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  useEffect(() => {
    function unlockDesktopAudio() {
      primeDesktopAudio();
      if (pendingChimeOnInteraction && devFlags.enableAudioChime) {
        playNotificationChime();
      }
    }

    window.addEventListener("pointerdown", unlockDesktopAudio);
    window.addEventListener("keydown", unlockDesktopAudio);
    return () => {
      window.removeEventListener("pointerdown", unlockDesktopAudio);
      window.removeEventListener("keydown", unlockDesktopAudio);
    };
  }, [devFlags.enableAudioChime]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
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

  function updateFlag(key: keyof DevFlags) {
    setDevFlags((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem(DEV_FLAGS_KEY, JSON.stringify(next));
        window.dispatchEvent(new Event("storage"));
      } catch {
        // Ignore storage errors
      }
      if (key === "enableAudioChime" && next.enableAudioChime) {
        playNotificationChime();
      }
      return next;
    });
  }

  function resetFlags() {
    setDevFlags(DEFAULT_DEV_FLAGS);
    try {
      localStorage.setItem(DEV_FLAGS_KEY, JSON.stringify(DEFAULT_DEV_FLAGS));
      window.dispatchEvent(new Event("storage"));
    } catch {
      // Ignore storage errors
    }
    playNotificationChime();
    setNotice("Developer flags reset to defaults and desktop audio enabled.");
  }

  function showMiniToast(message: string) {
    setLeadLimitToast(message);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setLeadLimitToast(null);
    }, 2800);
  }

  async function triggerDesktopSound(reason: string) {
    if (!devFlags.enableAudioChime) {
      setNotice("Desktop Audio Chime is muted in Feature Flags below. Toggle it on to hear sound.");
      return;
    }
    const played = await playNotificationChime();
    if (played) {
      setNotice(`Desktop alert sound played (${reason}).`);
    } else {
      setError("Browser blocked autoplay. Click anywhere on the page once and try again.");
    }
  }

  function handleToggleSampleCheck(id: string) {
    const isChecking = !checkedIds.includes(id);
    setCheckedIds((prev) =>
      isChecking ? [...prev, id] : prev.filter((item) => item !== id)
    );
    if (isChecking) {
      triggerDesktopSound("item checked");
    }
  }

  function handleCheckAllSample() {
    if (checkedIds.length === SAMPLE_CHECK_ITEMS.length) {
      setCheckedIds([]);
    } else {
      setCheckedIds(SAMPLE_CHECK_ITEMS.map((i) => i.id));
      triggerDesktopSound("all items checked");
    }
  }

  function handleMonthsChange(rawValue: string) {
    const digitsOnly = rawValue.replace(/\D/g, "");
    if (digitsOnly === "") {
      setTestMonths("");
      return;
    }
    const parsed = Number.parseInt(digitsOnly, 10);
    if (Number.isNaN(parsed)) {
      setTestMonths("0");
      return;
    }
    if (parsed > MAX_LEAD_MONTHS) {
      setTestMonths(String(MAX_LEAD_MONTHS));
      showMiniToast(`Max months reached (limit: ${MAX_LEAD_MONTHS} months)`);
      if (devFlags.enableAudioChime) {
        playNotificationChime();
      }
      return;
    }
    setTestMonths(String(parsed));
  }

  function handleDaysChange(rawValue: string) {
    const digitsOnly = rawValue.replace(/\D/g, "");
    if (digitsOnly === "") {
      setTestDays("");
      return;
    }
    const parsed = Number.parseInt(digitsOnly, 10);
    if (Number.isNaN(parsed)) {
      setTestDays("0");
      return;
    }
    if (parsed > MAX_LEAD_DAYS) {
      setTestDays(String(MAX_LEAD_DAYS));
      showMiniToast(`Max days reached (limit: ${MAX_LEAD_DAYS} days)`);
      if (devFlags.enableAudioChime) {
        playNotificationChime();
      }
      return;
    }
    setTestDays(String(parsed));
  }

  async function handleTestMobile() {
    setTestingMobile(true);
    setError(null);
    setNotice(null);
    if (devFlags.enableAudioChime) {
      await playNotificationChime();
    }
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const res = await fetch("/api/reminders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test-mobile", timeZone }),
      });
      const data = await parseApiResponse(res);
      if (!res.ok || data.error) throw new Error(data.error || "Test mobile alert failed");
      setNotice(
        `Mobile & desktop sound test scheduled for ${data.scheduledTimeDisplay} (in 3 minutes).`
      );
      window.setTimeout(() => {
        if (devFlags.enableAudioChime) {
          playNotificationChime();
        }
      }, 3 * 60 * 1000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Test mobile alert failed");
    } finally {
      setTestingMobile(false);
    }
  }

  async function handleTestEmail() {
    setTestingEmail(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/reminders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test-email" }),
      });
      const data = await parseApiResponse(res);
      if (!res.ok || data.error) throw new Error(data.error || "Test email failed");
      if (devFlags.enableAudioChime) {
        await playNotificationChime();
      }
      setNotice(`Test email sent immediately to ${data.email}.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Test email failed");
    } finally {
      setTestingEmail(false);
    }
  }

  return (
    <div
      className={`min-h-screen flex flex-col antialiased transition-colors duration-200 ${
        darkMode ? "bg-slate-950 text-slate-100" : "bg-[#F8FAFC] text-slate-900"
      }`}
    >
      {/* Header */}
      <header
        className={`h-16 border-b px-4 sm:px-6 flex items-center justify-between gap-3 sticky top-0 z-20 ${
          darkMode
            ? "bg-slate-900 border-slate-800"
            : "bg-white border-slate-200/80"
        }`}
      >
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-sm shadow-blue-600/20">
            <FileText className="w-4.5 h-4.5" />
          </div>
          <div>
            <h1 className="text-sm sm:text-[15px] font-bold tracking-tight leading-tight">
              Document Reminder — Test Console
            </h1>
            <p className="text-[10px] font-semibold tracking-widest uppercase text-slate-400">
              AUDIO, VALIDATION & ALERT DIAGNOSTICS
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleDarkMode}
            aria-label="Toggle night mode"
            className={`w-9 h-9 rounded-xl border flex items-center justify-center transition cursor-pointer ${
              darkMode
                ? "border-slate-700 bg-slate-800 hover:bg-slate-700 text-amber-400"
                : "border-slate-200 bg-white hover:bg-slate-50 text-slate-600"
            }`}
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <Link
            href="/"
            className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-xl border text-xs font-semibold transition ${
              darkMode
                ? "border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
                : "border-slate-200 bg-white hover:bg-slate-50 text-slate-700"
            }`}
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Directory</span>
          </Link>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-3xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-5">
        {error && (
          <div
            className={`p-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
              darkMode
                ? "bg-rose-950/70 border-rose-800/80 text-rose-200"
                : "bg-rose-50 border-rose-200 text-rose-700"
            }`}
          >
            <span className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {error}
            </span>
            <button onClick={() => setError(null)} className="cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {notice && (
          <div
            className={`p-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
              darkMode
                ? "bg-blue-950/70 border-blue-800/80 text-blue-200"
                : "bg-blue-50 border-blue-200 text-blue-900"
            }`}
          >
            <span className="flex items-center gap-2">
              <Volume2 className="w-4 h-4 text-blue-500 shrink-0" />
              {notice}
            </span>
            <button onClick={() => setNotice(null)} className="cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* 1. Desktop Alert Sound & Live Dispatch Tests */}
        <section
          className={`rounded-2xl border p-5 space-y-4 ${
            darkMode
              ? "bg-slate-900 border-slate-800"
              : "bg-white border-slate-200/80 shadow-xs"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">Desktop Alert Sound & Live Channels</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Verify desktop WAV chime playback immediately or test Calendar & Gmail alerts.
              </p>
            </div>
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full ${
                devFlags.enableAudioChime
                  ? darkMode
                    ? "bg-blue-950/70 text-blue-300 border border-blue-800/80"
                    : "bg-blue-50 text-blue-700 border border-blue-200"
                  : darkMode
                    ? "bg-slate-800 text-slate-400"
                    : "bg-slate-100 text-slate-500"
              }`}
            >
              {devFlags.enableAudioChime ? (
                <>
                  <Volume2 className="w-3.5 h-3.5" />
                  Audio Active
                </>
              ) : (
                <>
                  <VolumeX className="w-3.5 h-3.5" />
                  Audio Muted
                </>
              )}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => triggerDesktopSound("manual desktop sound test")}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm shadow-blue-600/15 transition cursor-pointer"
            >
              <Volume2 className="w-4 h-4" />
              Test Desktop Sound
            </button>

            <button
              type="button"
              onClick={handleTestMobile}
              disabled={testingMobile || testingEmail}
              className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                darkMode
                  ? "border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
                  : "border-slate-200 bg-white hover:bg-slate-50 text-slate-700"
              }`}
            >
              <Smartphone className="w-4 h-4 text-blue-500" />
              {testingMobile ? "Scheduling..." : "Test Mobile (3m)"}
            </button>

            <button
              type="button"
              onClick={handleTestEmail}
              disabled={testingMobile || testingEmail}
              className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                darkMode
                  ? "border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
                  : "border-slate-200 bg-white hover:bg-slate-50 text-slate-700"
              }`}
            >
              <Mail className="w-4 h-4 text-blue-500" />
              {testingEmail ? "Sending..." : "Test Gmail Alert"}
            </button>
          </div>
        </section>

        {/* 2. Check-Action Desktop Sound Verification */}
        <section
          className={`rounded-2xl border p-5 space-y-3.5 ${
            darkMode
              ? "bg-slate-900 border-slate-800"
              : "bg-white border-slate-200/80 shadow-xs"
          }`}
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold">Check-Action Desktop Sound Verification</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Checking any item below triggers the desktop alert chime just like the main directory.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCheckAllSample}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                darkMode
                  ? "bg-slate-800 hover:bg-slate-700 text-slate-300"
                  : "bg-slate-100 hover:bg-slate-200 text-slate-700"
              }`}
            >
              {checkedIds.length === SAMPLE_CHECK_ITEMS.length ? "Uncheck All" : "Check All"}
            </button>
          </div>

          <div className="space-y-2">
            {SAMPLE_CHECK_ITEMS.map((item) => {
              const isChecked = checkedIds.includes(item.id);
              return (
                <div
                  key={item.id}
                  onClick={() => handleToggleSampleCheck(item.id)}
                  className={`flex items-center justify-between p-3 rounded-xl border transition cursor-pointer ${
                    isChecked
                      ? darkMode
                        ? "bg-blue-950/50 border-blue-800/80"
                        : "bg-blue-50/70 border-blue-200"
                      : darkMode
                        ? "bg-slate-800/60 border-slate-800 hover:border-slate-700"
                        : "bg-slate-50/70 border-slate-200/80 hover:border-blue-200"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span
                      className={`w-4.5 h-4.5 rounded flex items-center justify-center border transition ${
                        isChecked
                          ? "bg-blue-600 border-blue-600 text-white"
                          : darkMode
                            ? "border-slate-600 bg-slate-900"
                            : "border-slate-300 bg-white"
                      }`}
                    >
                      {isChecked && <Check className="w-3 h-3 stroke-[3]" />}
                    </span>
                    <div>
                      <p
                        className={`text-xs font-semibold ${
                          isChecked ? "line-through text-slate-400" : ""
                        }`}
                      >
                        {item.label}
                      </p>
                      <p className="text-[11px] text-slate-400">{item.meta}</p>
                    </div>
                  </div>
                  {isChecked && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-500">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Checked
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* 3. Bounded Lead-Time Validation Sandbox */}
        <section
          className={`rounded-2xl border p-5 space-y-3.5 ${
            darkMode
              ? "bg-slate-900 border-slate-800"
              : "bg-white border-slate-200/80 shadow-xs"
          }`}
        >
          <div>
            <h2 className="text-sm font-semibold">Bounded Lead-Time Input Validation</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Capped at {MAX_LEAD_MONTHS} months and {MAX_LEAD_DAYS} days with mini-toast and desktop audio alert.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1.5 text-slate-400">
                Months (Max {MAX_LEAD_MONTHS})
              </label>
              <input
                type="number"
                min={0}
                max={MAX_LEAD_MONTHS}
                value={testMonths}
                onChange={(e) => handleMonthsChange(e.target.value)}
                className={`w-full rounded-xl border px-3.5 py-2 text-sm tabular-nums focus:outline-none focus:border-blue-600 ${
                  darkMode
                    ? "border-slate-700 bg-slate-800 text-slate-100"
                    : "border-slate-200 bg-white text-slate-900"
                }`}
              />
            </div>

            <div>
              <label className="block text-xs font-medium mb-1.5 text-slate-400">
                Days (Max {MAX_LEAD_DAYS})
              </label>
              <input
                type="number"
                min={0}
                max={MAX_LEAD_DAYS}
                value={testDays}
                onChange={(e) => handleDaysChange(e.target.value)}
                className={`w-full rounded-xl border px-3.5 py-2 text-sm tabular-nums focus:outline-none focus:border-blue-600 ${
                  darkMode
                    ? "border-slate-700 bg-slate-800 text-slate-100"
                    : "border-slate-200 bg-white text-slate-900"
                }`}
              />
            </div>
          </div>

          {leadLimitToast && (
            <div
              role="status"
              className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs font-medium ${
                darkMode
                  ? "bg-amber-950/70 border-amber-800/80 text-amber-200"
                  : "bg-amber-50 border-amber-200 text-amber-800"
              }`}
            >
              <span className="flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                {leadLimitToast}
              </span>
              <button
                type="button"
                onClick={() => setLeadLimitToast(null)}
                className="cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </section>

        {/* 4. Synced Workspace Feature Flags */}
        <section
          className={`rounded-2xl border p-5 space-y-3.5 ${
            darkMode
              ? "bg-slate-900 border-slate-800"
              : "bg-white border-slate-200/80 shadow-xs"
          }`}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sliders className="w-4 h-4 text-blue-500" />
              <h2 className="text-sm font-semibold">Workspace Feature Flags</h2>
            </div>
            <button
              type="button"
              onClick={resetFlags}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                darkMode
                  ? "bg-slate-800 hover:bg-slate-700 text-slate-300"
                  : "bg-slate-100 hover:bg-slate-200 text-slate-700"
              }`}
            >
              <RotateCcw className="w-3 h-3" />
              Reset
            </button>
          </div>

          <div className="space-y-2">
            {(
              [
                {
                  key: "enableAudioChime",
                  label: "Desktop Alert Chime",
                  desc: "Play WAV chime on check, due reminders, and /test diagnostics",
                },
                {
                  key: "enableTestAlerts",
                  label: "Enable Test Alerts",
                  desc: "Allow scheduling 3-minute mobile and instant email test notifications",
                },
                {
                  key: "showSidebarTestAlert",
                  label: "Show Sidebar Test Alert Menu",
                  desc: "Display the Test Alert dropdown inside the main directory sidebar",
                },
                {
                  key: "showStorageSync",
                  label: "Show Google Drive Storage Sync",
                  desc: "Display storage quota bar at the bottom of the directory sidebar",
                },
              ] as const
            ).map((flag) => {
              const active = devFlags[flag.key];
              return (
                <button
                  key={flag.key}
                  type="button"
                  onClick={() => updateFlag(flag.key)}
                  className={`w-full flex items-center justify-between p-3 rounded-xl border text-left transition cursor-pointer ${
                    active
                      ? darkMode
                        ? "border-blue-500/70 bg-blue-950/30"
                        : "border-blue-200 bg-blue-50/40"
                      : darkMode
                        ? "border-slate-800 bg-slate-800/50"
                        : "border-slate-200/80 bg-slate-50/50"
                  }`}
                >
                  <div>
                    <p className="text-xs font-semibold">{flag.label}</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">{flag.desc}</p>
                  </div>
                  <span
                    className={`w-9 h-5 rounded-full p-0.5 transition flex items-center shrink-0 ${
                      active
                        ? "bg-blue-600 justify-end"
                        : darkMode
                          ? "bg-slate-700 justify-start"
                          : "bg-slate-300 justify-start"
                    }`}
                  >
                    <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}
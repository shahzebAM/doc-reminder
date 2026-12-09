"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { SessionProvider, signIn, signOut, useSession } from "next-auth/react";
import {
  AlertCircle,
  ArrowUpRight,
  Bell,
  BellRing,
  Calendar,
  CalendarPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  FileCheck2,
  FilePlus2,
  FileText,
  HardDrive,
  Loader2,
  LogOut,
  Mail,
  Menu,
  Moon,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  Upload,
  Volume2,
  X,
} from "lucide-react";

interface ReminderItem {
  id: string;
  title: string;
  notes: string;
  expiryDate: string;
  remindBeforeMonths: number;
  remindBeforeDays: number;
  remindAt: string;
  notifyMobile: boolean;
  notifyEmail: boolean;
  fileName: string;
  driveFileId: string;
  webViewLink: string;
  calendarEventId?: string;
  calendarEventLink?: string;
  completed: boolean;
  createdAt: string;
  syncing?: boolean;
  localPreviewUrl?: string;
}

interface DriveStorageQuota {
  limit: number | null;
  usage: number;
  usageInDrive: number;
  usageInDriveTrash: number;
}

interface DevFlags {
  enableTestAlerts: boolean;
  showSidebarTestAlert: boolean;
  showHeaderBellDiagnostics: boolean;
  enableAudioChime: boolean;
  showStorageSync: boolean;
}

interface SessionWithAuthError {
  error?: string;
  user?: {
    email?: string | null;
  };
}

type FilterTab = "all" | "upcoming" | "overdue" | "completed";

const CACHE_KEY = "docreminder_items_cache_v1";
const STORAGE_CACHE_KEY = "docreminder_storage_cache_v1";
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

async function playNotificationChime() {
  try {
    const url = getChimeWavUrl();
    if (!url) return;
    const audio = new Audio(url);
    audio.volume = 1.0;
    await audio.play();
    pendingChimeOnInteraction = false;
  } catch {
    pendingChimeOnInteraction = true;
  }
}

function getErrMsg(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "Something went wrong";
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

function canPreviewBlobInBrowser(fileName: string): boolean {
  const ext = fileName.split(".").pop()?.toLowerCase() || "";
  return ["pdf", "png", "jpg", "jpeg", "gif", "webp", "svg", "txt"].includes(ext);
}

function getLocalTodayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function calculateReminderDate(
  expiryDateStr: string,
  monthsBefore: number,
  daysBefore: number
): string {
  if (!expiryDateStr) return "";
  const [year, month, day] = expiryDateStr.split("-").map(Number);
  if (!year || !month || !day) return "";

  const safeMonths = Number.isFinite(monthsBefore)
    ? Math.min(MAX_LEAD_MONTHS, Math.max(0, Math.floor(monthsBefore)))
    : 0;
  const safeDays = Number.isFinite(daysBefore)
    ? Math.min(MAX_LEAD_DAYS, Math.max(0, Math.floor(daysBefore)))
    : 0;

  const targetMonthIndex = month - 1 - safeMonths;
  const temp = new Date(Date.UTC(year, targetMonthIndex, 1));
  if (Number.isNaN(temp.getTime())) return "";

  const maxDaysInMonth = new Date(
    Date.UTC(temp.getUTCFullYear(), temp.getUTCMonth() + 1, 0)
  ).getUTCDate();
  const clampedDay = Math.min(day, maxDaysInMonth);

  const result = new Date(
    Date.UTC(temp.getUTCFullYear(), temp.getUTCMonth(), clampedDay - safeDays)
  );
  if (Number.isNaN(result.getTime())) return "";

  return result.toISOString().split("T")[0];
}

function formatLeadTime(months: number, days: number): string {
  const parts: string[] = [];
  if (months > 0) parts.push(`${months} mo`);
  if (days > 0) parts.push(`${days}d`);
  return parts.length > 0 ? `${parts.join(", ")} before expiry` : "On expiry date";
}

function getDueStatus(
  remindAt: string,
  expiryDate: string,
  completed: boolean,
  darkMode = false
) {
  if (completed) {
    return {
      label: "Renewed",
      badgeClass: darkMode
        ? "bg-blue-950/60 text-blue-300 border-blue-800/80"
        : "bg-blue-50 text-blue-700 border-blue-200/80",
      dotClass: "bg-blue-500",
      isOverdue: false,
    };
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const remindDate = new Date(`${remindAt}T00:00:00`);
  const expDate = new Date(`${expiryDate}T00:00:00`);
  const diffRemindDays = Math.round(
    (remindDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)
  );

  if (expDate.getTime() < today.getTime()) {
    return {
      label: "Expired",
      badgeClass: darkMode
        ? "bg-rose-950/60 text-rose-300 border-rose-800/80"
        : "bg-rose-50 text-rose-700 border-rose-200/80",
      dotClass: "bg-rose-500",
      isOverdue: true,
    };
  }
  if (diffRemindDays < 0) {
    return {
      label: `Due (${Math.abs(diffRemindDays)}d ago)`,
      badgeClass: darkMode
        ? "bg-rose-950/60 text-rose-300 border-rose-800/80"
        : "bg-rose-50 text-rose-700 border-rose-200/80",
      dotClass: "bg-rose-500",
      isOverdue: true,
    };
  }
  if (diffRemindDays === 0) {
    return {
      label: "Remind Today",
      badgeClass: "bg-blue-600 text-white border-blue-600",
      dotClass: "bg-blue-500",
      isOverdue: false,
    };
  }
  if (diffRemindDays <= 7) {
    return {
      label: `In ${diffRemindDays}d`,
      badgeClass: darkMode
        ? "bg-sky-950/60 text-sky-300 border-sky-800/80"
        : "bg-sky-50 text-sky-700 border-sky-200/80",
      dotClass: "bg-sky-500",
      isOverdue: false,
    };
  }
  return {
    label: `In ${diffRemindDays} days`,
    badgeClass: darkMode
      ? "bg-slate-800 text-slate-300 border-slate-700"
      : "bg-slate-50 text-slate-600 border-slate-200/80",
    dotClass: darkMode ? "bg-slate-500" : "bg-slate-400",
    isOverdue: false,
  };
}

function downloadAppleCalendarIcs(item: ReminderItem) {
  const escapeIcs = (val: string) =>
    val.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");

  const dateCompact = item.remindAt.replace(/-/g, "");
  const dtStamp = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  const desc = [
    `Document Renewal Due: ${item.title}`,
    `Expiry Date: ${item.expiryDate}`,
    `File: ${item.fileName}`,
    ...(item.notes ? [`Notes: ${item.notes}`] : []),
    `Drive Link: ${item.webViewLink}`,
  ].join("\n");

  const icsContent = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//DocReminder//Renewal Alert//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${item.id}@docreminder`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${dateCompact}T090000`,
    `DTEND:${dateCompact}T091500`,
    `SUMMARY:${escapeIcs(`Document Renewal: ${item.title} (Expires ${item.expiryDate})`)}`,
    `DESCRIPTION:${escapeIcs(desc)}`,
    "BEGIN:VALARM",
    "TRIGGER:-PT0M",
    "ACTION:DISPLAY",
    `DESCRIPTION:${escapeIcs(`Document Renewal Due: ${item.title}`)}`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const blob = new Blob([icsContent], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${item.title.replace(/[^a-z0-9_-]+/gi, "_")}_renewal.ics`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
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

function Dashboard() {
  const { data: session, status } = useSession();
  const [devFlags, setDevFlags] = useState<DevFlags>(DEFAULT_DEV_FLAGS);
  const [darkMode, setDarkMode] = useState(false);
  const [todayStr, setTodayStr] = useState<string>("");
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [storageQuota, setStorageQuota] = useState<DriveStorageQuota | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [bellOpen, setBellOpen] = useState(false);
  const [sidebarTestMenuOpen, setSidebarTestMenuOpen] = useState(false);
  const [testingMobile, setTestingMobile] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [leadLimitToast, setLeadLimitToast] = useState<string | null>(null);
  const hydratedFromCache = useRef(false);
  const sidebarTestDropdownRef = useRef<HTMLDivElement | null>(null);
  const bellDropdownRef = useRef<HTMLDivElement | null>(null);
  const leadToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Create modal states
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [remindBeforeMonths, setRemindBeforeMonths] = useState<string>("0");
  const [remindBeforeDays, setRemindBeforeDays] = useState<string>("0");
  const [file, setFile] = useState<File | null>(null);
  const [notifyMobile, setNotifyMobile] = useState(true);
  const [notifyEmail, setNotifyEmail] = useState(true);

  // Reupload / Edit modal states
  const [editingItem, setEditingItem] = useState<ReminderItem | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editExpiryDate, setEditExpiryDate] = useState("");
  const [editMonths, setEditMonths] = useState("0");
  const [editDays, setEditDays] = useState("0");
  const [editFile, setEditFile] = useState<File | null>(null);
  const [editNotifyMobile, setEditNotifyMobile] = useState(true);
  const [editNotifyEmail, setEditNotifyEmail] = useState(true);

  // Filter states
  const [activeTab, setActiveTab] = useState<FilterTab>("all");
  const [globalSearch, setGlobalSearch] = useState("");

  useEffect(() => {
    setTodayStr(getLocalTodayStr());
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

  function showLeadLimitToast(message: string) {
    setLeadLimitToast(message);
    if (leadToastTimerRef.current) {
      clearTimeout(leadToastTimerRef.current);
    }
    leadToastTimerRef.current = setTimeout(() => {
      setLeadLimitToast(null);
    }, 2800);
  }

  useEffect(() => {
    return () => {
      if (leadToastTimerRef.current) {
        clearTimeout(leadToastTimerRef.current);
      }
    };
  }, []);

  function handleMonthsChange(rawValue: string, setter: (val: string) => void) {
    const digitsOnly = rawValue.replace(/\D/g, "");
    if (digitsOnly === "") {
      setter("");
      return;
    }
    const parsed = Number.parseInt(digitsOnly, 10);
    if (Number.isNaN(parsed)) {
      setter("0");
      return;
    }
    if (parsed > MAX_LEAD_MONTHS) {
      setter(String(MAX_LEAD_MONTHS));
      showLeadLimitToast(`Max months reached (limit: ${MAX_LEAD_MONTHS} months)`);
      return;
    }
    setter(String(parsed));
  }

  function handleDaysChange(rawValue: string, setter: (val: string) => void) {
    const digitsOnly = rawValue.replace(/\D/g, "");
    if (digitsOnly === "") {
      setter("");
      return;
    }
    const parsed = Number.parseInt(digitsOnly, 10);
    if (Number.isNaN(parsed)) {
      setter("0");
      return;
    }
    if (parsed > MAX_LEAD_DAYS) {
      setter(String(MAX_LEAD_DAYS));
      showLeadLimitToast(`Max days reached (limit: ${MAX_LEAD_DAYS} days)`);
      return;
    }
    setter(String(parsed));
  }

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
    } catch {
      // Ignore storage access errors
    }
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

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      const target = e.target as Node;
      if (
        sidebarTestDropdownRef.current &&
        !sidebarTestDropdownRef.current.contains(target)
      ) {
        setSidebarTestMenuOpen(false);
      }
      if (bellDropdownRef.current && !bellDropdownRef.current.contains(target)) {
        setBellOpen(false);
      }
    }
    if (sidebarTestMenuOpen || bellOpen) {
      document.addEventListener("mousedown", handleOutsideClick);
    }
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [sidebarTestMenuOpen, bellOpen]);

  useEffect(() => {
    function syncDevFlags() {
      try {
        const raw = localStorage.getItem(DEV_FLAGS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          setDevFlags({
            ...DEFAULT_DEV_FLAGS,
            ...parsed,
            enableAudioChime: parsed.enableAudioChime ?? true,
          });
        }
      } catch {
        // Ignore invalid flags
      }
    }

    syncDevFlags();
    window.addEventListener("storage", syncDevFlags);
    return () => window.removeEventListener("storage", syncDevFlags);
  }, []);

  function updateStorageAndCache(quota: DriveStorageQuota | null | undefined) {
    if (!quota) return;
    setStorageQuota(quota);
    try {
      localStorage.setItem(STORAGE_CACHE_KEY, JSON.stringify(quota));
    } catch {
      // Ignore storage quota errors
    }
  }

  function updateRemindersAndCache(
    updater: ReminderItem[] | ((prev: ReminderItem[]) => ReminderItem[])
  ) {
    setReminders((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      try {
        const persistable = next
          .filter((item) => !item.syncing)
          .map((item) => {
            const copy = { ...item };
            delete copy.localPreviewUrl;
            return copy;
          });
        localStorage.setItem(CACHE_KEY, JSON.stringify(persistable));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  }

  useEffect(() => {
    try {
      const cached = localStorage.getItem(CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setReminders(parsed);
          setInitialLoading(false);
          hydratedFromCache.current = true;
        }
      }
      const cachedStorage = localStorage.getItem(STORAGE_CACHE_KEY);
      if (cachedStorage) {
        setStorageQuota(JSON.parse(cachedStorage));
      }
    } catch {
      // Ignore invalid cache
    }
  }, []);

  const previewRemindDate = useMemo(() => {
    const m = Math.min(MAX_LEAD_MONTHS, Math.max(0, Number(remindBeforeMonths) || 0));
    const d = Math.min(MAX_LEAD_DAYS, Math.max(0, Number(remindBeforeDays) || 0));
    return calculateReminderDate(expiryDate, m, d);
  }, [expiryDate, remindBeforeMonths, remindBeforeDays]);

  const triggersImmediately = useMemo(() => {
    if (!previewRemindDate || !todayStr) return false;
    return previewRemindDate <= todayStr;
  }, [previewRemindDate, todayStr]);

  const editPreviewRemindDate = useMemo(() => {
    const m = Math.min(MAX_LEAD_MONTHS, Math.max(0, Number(editMonths) || 0));
    const d = Math.min(MAX_LEAD_DAYS, Math.max(0, Number(editDays) || 0));
    return calculateReminderDate(editExpiryDate, m, d);
  }, [editExpiryDate, editMonths, editDays]);

  useEffect(() => {
    const typedSession = session as SessionWithAuthError | null;
    if (typedSession?.error === "RefreshAccessTokenError") {
      signIn("google");
    }
  }, [session]);

  useEffect(() => {
    if (status !== "authenticated") return;
    if (!hydratedFromCache.current) setInitialLoading(true);

    fetch("/api/reminders")
      .then(parseApiResponse)
      .then((data) => {
        if (data.error) throw new Error(data.error);
        const list: ReminderItem[] = data.reminders || [];
        updateRemindersAndCache(list);
        updateStorageAndCache(data.storageQuota);

        const currentToday = getLocalTodayStr();
        setTodayStr(currentToday);
        const hasDueToday = list.some(
          (r) => !r.completed && r.remindAt <= currentToday && r.notifyMobile
        );
        if (hasDueToday && devFlags.enableAudioChime) {
          playNotificationChime();
        }
      })
      .catch((err: unknown) => setError(getErrMsg(err)))
      .finally(() => setInitialLoading(false));
  }, [status, devFlags.enableAudioChime]);

  function handleSelectDocument(id: string) {
    setSelectedId(id);
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
  }

  function openCreateModal() {
    setLeadLimitToast(null);
    setCreateModalOpen(true);
  }

  function openEditModal(item: ReminderItem) {
    setLeadLimitToast(null);
    setEditingItem(item);
    setEditTitle(item.title);
    setEditNotes(item.notes);
    setEditExpiryDate(item.expiryDate);
    setEditMonths(String(Math.min(MAX_LEAD_MONTHS, Math.max(0, item.remindBeforeMonths))));
    setEditDays(String(Math.min(MAX_LEAD_DAYS, Math.max(0, item.remindBeforeDays))));
    setEditNotifyMobile(item.notifyMobile);
    setEditNotifyEmail(item.notifyEmail);
    setEditFile(null);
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
      setBellOpen(false);
      setSidebarTestMenuOpen(false);
      setNotice(
        `Mobile sound test scheduled for ${data.scheduledTimeDisplay} (in 3 minutes). Synced to Google Calendar on iOS & Android.`
      );
      window.setTimeout(() => {
        if (devFlags.enableAudioChime) {
          playNotificationChime();
        }
      }, 3 * 60 * 1000);
    } catch (err: unknown) {
      setError(getErrMsg(err));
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
      setBellOpen(false);
      setSidebarTestMenuOpen(false);
      setNotice(`Test email sent immediately to ${data.email}. Check your Gmail inbox.`);
    } catch (err: unknown) {
      setError(getErrMsg(err));
    } finally {
      setTestingEmail(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !title || !expiryDate) return;

    primeDesktopAudio();
    setError(null);
    setNotice(null);
    setLeadLimitToast(null);

    const capturedFile = file;
    const capturedTitle = title.trim();
    const capturedNotes = notes.trim();
    const capturedExpiry = expiryDate;
    const capturedMonths = Math.min(
      MAX_LEAD_MONTHS,
      Math.max(0, Number(remindBeforeMonths) || 0)
    );
    const capturedDays = Math.min(MAX_LEAD_DAYS, Math.max(0, Number(remindBeforeDays) || 0));
    const capturedMobile = notifyMobile;
    const capturedEmail = notifyEmail;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const clientToday = getLocalTodayStr();
    const remindAt = calculateReminderDate(capturedExpiry, capturedMonths, capturedDays);
    const tempId = `temp-${Date.now()}`;
    const canLocalPreview = canPreviewBlobInBrowser(capturedFile.name);
    const localBlobUrl = canLocalPreview ? URL.createObjectURL(capturedFile) : "";

    const optimisticItem: ReminderItem = {
      id: tempId,
      title: capturedTitle,
      notes: capturedNotes,
      expiryDate: capturedExpiry,
      remindBeforeMonths: capturedMonths,
      remindBeforeDays: capturedDays,
      remindAt,
      notifyMobile: capturedMobile,
      notifyEmail: capturedEmail,
      fileName: capturedFile.name,
      driveFileId: "",
      webViewLink: localBlobUrl,
      localPreviewUrl: localBlobUrl,
      completed: false,
      createdAt: new Date().toISOString(),
      syncing: true,
    };

    setCreateModalOpen(false);
    setReminders((prev) => [optimisticItem, ...prev]);
    handleSelectDocument(tempId);

    if (storageQuota && capturedFile.size > 0) {
      setStorageQuota((prev) =>
        prev
          ? {
              ...prev,
              usage: prev.usage + capturedFile.size,
              usageInDrive: prev.usageInDrive + capturedFile.size,
            }
          : prev
      );
    }

    if (remindAt <= clientToday && capturedMobile && devFlags.enableAudioChime) {
      playNotificationChime();
    }

    setTitle("");
    setNotes("");
    setExpiryDate("");
    setRemindBeforeMonths("0");
    setRemindBeforeDays("0");
    setFile(null);

    try {
      const formData = new FormData();
      formData.append("file", capturedFile);
      formData.append("title", capturedTitle);
      formData.append("notes", capturedNotes);
      formData.append("expiryDate", capturedExpiry);
      formData.append("remindBeforeMonths", String(capturedMonths));
      formData.append("remindBeforeDays", String(capturedDays));
      formData.append("notifyMobile", String(capturedMobile));
      formData.append("notifyEmail", String(capturedEmail));
      formData.append("clientToday", clientToday);
      formData.append("timeZone", timeZone);

      const res = await fetch("/api/reminders", {
        method: "POST",
        body: formData,
      });
      const data = await parseApiResponse(res);
      if (!res.ok || data.error) throw new Error(data.error || "Failed to save reminder");

      updateRemindersAndCache((prev) =>
        prev.map((item) => (item.id === tempId ? data.reminder : item))
      );
      setSelectedId((curr) => (curr === tempId ? data.reminder.id : curr));
      updateStorageAndCache(data.storageQuota);

      if (!capturedMobile && !capturedEmail) {
        setNotice("Synced to Google Drive.");
      } else if (data.triggeredNow) {
        const parts: string[] = [];
        if (capturedMobile) {
          parts.push(`Calendar alert scheduled at ${data.scheduledTimeDisplay} (iOS & Android)`);
        }
        if (capturedEmail) {
          parts.push("email sent to Gmail");
        }
        setNotice(`Synced. ${parts.join(" and ")}.`);
      } else {
        const parts: string[] = [];
        if (capturedMobile) parts.push("Mobile Alert");
        if (capturedEmail) parts.push("Email");
        setNotice(
          `Synced. ${parts.join(" + ")} scheduled for ${data.reminder.remindAt} at 9:00 AM.`
        );
      }
    } catch (err: unknown) {
      setReminders((prev) => prev.filter((item) => item.id !== tempId));
      setSelectedId((curr) => (curr === tempId ? null : curr));
      setError(getErrMsg(err));
    } finally {
      if (localBlobUrl) {
        URL.revokeObjectURL(localBlobUrl);
      }
    }
  }

  async function handleUpdateReupload(e: React.FormEvent) {
    e.preventDefault();
    if (!editingItem || !editTitle || !editExpiryDate) return;

    primeDesktopAudio();
    setError(null);
    setNotice(null);
    setLeadLimitToast(null);

    const targetItem = editingItem;
    const capturedFile = editFile;
    const capturedTitle = editTitle.trim();
    const capturedNotes = editNotes.trim();
    const capturedExpiry = editExpiryDate;
    const capturedMonths = Math.min(MAX_LEAD_MONTHS, Math.max(0, Number(editMonths) || 0));
    const capturedDays = Math.min(MAX_LEAD_DAYS, Math.max(0, Number(editDays) || 0));
    const capturedMobile = editNotifyMobile;
    const capturedEmail = editNotifyEmail;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const clientToday = getLocalTodayStr();
    const remindAt = calculateReminderDate(capturedExpiry, capturedMonths, capturedDays);
    const snapshot = reminders;

    setEditingItem(null);
    setReminders((prev) =>
      prev.map((item) =>
        item.id === targetItem.id
          ? {
              ...item,
              title: capturedTitle,
              notes: capturedNotes,
              expiryDate: capturedExpiry,
              remindBeforeMonths: capturedMonths,
              remindBeforeDays: capturedDays,
              remindAt,
              notifyMobile: capturedMobile,
              notifyEmail: capturedEmail,
              fileName: capturedFile ? capturedFile.name : item.fileName,
              completed: capturedFile ? false : item.completed,
              syncing: true,
            }
          : item
      )
    );

    if (remindAt <= clientToday && capturedMobile && devFlags.enableAudioChime) {
      playNotificationChime();
    }

    try {
      const formData = new FormData();
      formData.append("id", targetItem.id);
      if (capturedFile) formData.append("file", capturedFile);
      formData.append("title", capturedTitle);
      formData.append("notes", capturedNotes);
      formData.append("expiryDate", capturedExpiry);
      formData.append("remindBeforeMonths", String(capturedMonths));
      formData.append("remindBeforeDays", String(capturedDays));
      formData.append("notifyMobile", String(capturedMobile));
      formData.append("notifyEmail", String(capturedEmail));
      formData.append("clientToday", clientToday);
      formData.append("timeZone", timeZone);

      const res = await fetch("/api/reminders", {
        method: "PUT",
        body: formData,
      });
      const data = await parseApiResponse(res);
      if (!res.ok || data.error) throw new Error(data.error || "Failed to update reminder");

      updateRemindersAndCache(data.reminders);
      updateStorageAndCache(data.storageQuota);
      setNotice(
        capturedFile
          ? "New document uploaded to Drive and synced across your devices."
          : "Updated and synced across your devices."
      );
    } catch (err: unknown) {
      updateRemindersAndCache(snapshot);
      setError(getErrMsg(err));
    }
  }

  async function handleToggleComplete(item: ReminderItem) {
    if (item.syncing) return;
    setError(null);
    setNotice(null);
    const snapshot = reminders;
    const nextCompleted = !item.completed;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

    if (nextCompleted && devFlags.enableAudioChime) {
      playNotificationChime();
    }

    updateRemindersAndCache((prev) =>
      prev.map((r) => (r.id === item.id ? { ...r, completed: nextCompleted } : r))
    );

    try {
      const res = await fetch("/api/reminders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, completed: nextCompleted, timeZone }),
      });
      const data = await parseApiResponse(res);
      if (!res.ok || data.error) throw new Error(data.error);
      updateRemindersAndCache(data.reminders);
      if (nextCompleted && item.notifyMobile) {
        setNotice("Marked as renewed. Calendar alert automatically removed from your devices.");
      }
    } catch (err: unknown) {
      updateRemindersAndCache(snapshot);
      setError(getErrMsg(err));
    }
  }

  async function handleDelete(id: string) {
    if (id.startsWith("temp-")) return;
    setError(null);
    setNotice(null);
    const snapshot = reminders;

    updateRemindersAndCache((prev) => prev.filter((item) => item.id !== id));
    setSelectedId((curr) => (curr === id ? null : curr));
    setCheckedIds((prev) => prev.filter((cid) => cid !== id));

    try {
      const res = await fetch(`/api/reminders?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const data = await parseApiResponse(res);
      if (!res.ok || data.error) throw new Error(data.error);
      updateRemindersAndCache(data.reminders);
      updateStorageAndCache(data.storageQuota);
    } catch (err: unknown) {
      updateRemindersAndCache(snapshot);
      setError(getErrMsg(err));
    }
  }

  async function handleBulkDelete() {
    const targets = checkedIds.filter((id) => !id.startsWith("temp-"));
    if (targets.length === 0) return;
    setCheckedIds([]);
    await Promise.all(targets.map((id) => handleDelete(id)));
  }

  const stats = useMemo(() => {
    let overdue = 0;
    let upcoming = 0;
    let completed = 0;

    reminders.forEach((item) => {
      if (item.completed) {
        completed++;
      } else if (getDueStatus(item.remindAt, item.expiryDate, false, darkMode).isOverdue) {
        overdue++;
      } else {
        upcoming++;
      }
    });

    return { overdue, upcoming, completed, total: reminders.length };
  }, [reminders, darkMode]);

  const activeReminders = useMemo(() => {
    return reminders
      .filter((item) => !item.completed)
      .sort((a, b) => a.remindAt.localeCompare(b.remindAt));
  }, [reminders]);

  const hasUrgentReminders = useMemo(() => {
    if (!todayStr || activeReminders.length === 0) return false;
    return activeReminders.some((r) => r.remindAt <= todayStr || r.expiryDate < todayStr);
  }, [activeReminders, todayStr]);

  const storageMetrics = useMemo(() => {
    if (!storageQuota) return null;
    const { limit, usage } = storageQuota;
    if (!limit || limit <= 0) {
      return {
        isUnlimited: true,
        summaryText: `${formatBytes(usage)} / Unlimited`,
        leftText: "Unlimited",
        percent: 12,
        barColor: "bg-blue-600",
      };
    }

    const remaining = Math.max(0, limit - usage);
    const percent = Math.min(100, (usage / limit) * 100);
    const isCritical = percent >= 90;

    return {
      isUnlimited: false,
      summaryText: `${formatBytes(usage)} / ${formatBytes(limit)}`,
      leftText: `${formatBytes(remaining)} free`,
      percent,
      barColor: isCritical ? "bg-rose-500" : "bg-blue-600",
    };
  }, [storageQuota]);

  const filteredReminders = useMemo(() => {
    const query = globalSearch.trim().toLowerCase();
    return reminders
      .filter((item) => {
        const dueInfo = getDueStatus(item.remindAt, item.expiryDate, item.completed, darkMode);
        if (activeTab === "completed") return item.completed;
        if (activeTab === "overdue") return !item.completed && dueInfo.isOverdue;
        if (activeTab === "upcoming") return !item.completed && !dueInfo.isOverdue;
        return true;
      })
      .filter((item) => {
        if (!query) return true;
        return (
          item.title.toLowerCase().includes(query) ||
          item.fileName.toLowerCase().includes(query) ||
          item.notes.toLowerCase().includes(query)
        );
      })
      .sort((a, b) => a.remindAt.localeCompare(b.remindAt));
  }, [reminders, activeTab, globalSearch, darkMode]);

  const selectedItem = useMemo(
    () => reminders.find((r) => r.id === selectedId) || null,
    [reminders, selectedId]
  );

  const showSidebarTestBtn = devFlags.enableTestAlerts && devFlags.showSidebarTestAlert;
  const isTestingAny = testingMobile || testingEmail;

  function toggleCheckItem(id: string) {
    const isChecking = !checkedIds.includes(id);
    setCheckedIds((prev) =>
      isChecking ? [...prev, id] : prev.filter((item) => item !== id)
    );
    if (isChecking && devFlags.enableAudioChime) {
      playNotificationChime();
    }
  }

  function handleSelectAllToggle() {
    if (
      filteredReminders.length > 0 &&
      checkedIds.length === filteredReminders.length
    ) {
      setCheckedIds([]);
    } else if (filteredReminders.length > 0) {
      setCheckedIds(filteredReminders.map((r) => r.id));
      if (devFlags.enableAudioChime) {
        playNotificationChime();
      }
    }
  }

  if (status === "loading" && !hydratedFromCache.current) {
    return (
      <div
        className={`min-h-screen flex items-center justify-center ${
          darkMode ? "bg-slate-950" : "bg-white"
        }`}
      >
        <Loader2 className="w-7 h-7 animate-spin text-blue-600" />
      </div>
    );
  }

  if (!session && status === "unauthenticated") {
    return (
      <div
        className={`min-h-screen flex items-center justify-center px-4 transition-colors ${
          darkMode
            ? "bg-gradient-to-b from-slate-950 via-slate-900 to-slate-950"
            : "bg-gradient-to-b from-blue-50/60 via-white to-slate-50"
        }`}
      >
        <div
          className={`max-w-md w-full rounded-3xl border p-8 sm:p-10 text-center transition-colors ${
            darkMode
              ? "bg-slate-900 border-slate-800 shadow-2xl"
              : "bg-white border-slate-200/80 shadow-[0_8px_30px_rgb(15,23,42,0.04)]"
          }`}
        >
          <div className="w-12 h-12 rounded-2xl bg-blue-600 text-white flex items-center justify-center mx-auto mb-5 shadow-sm shadow-blue-600/20">
            <FileText className="w-6 h-6" />
          </div>
          <h1
            className={`text-2xl font-semibold tracking-tight ${
              darkMode ? "text-slate-100" : "text-slate-900"
            }`}
          >
            Document Reminder
          </h1>
          <p
            className={`mt-2.5 text-sm leading-relaxed ${
              darkMode ? "text-slate-400" : "text-slate-500"
            }`}
          >
            Private document directory synced with your Google Drive, iOS & Android Calendar
            alerts, and Gmail notifications.
          </p>
          <button
            onClick={() => signIn("google")}
            className="mt-8 w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium text-sm transition shadow-sm shadow-blue-600/15 cursor-pointer"
          >
            Continue with Google
          </button>
          <div className="mt-5 flex items-center justify-center gap-1.5 text-xs text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-blue-500" />
            <span>Stored directly in your personal Google account</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`h-[100dvh] overflow-hidden flex flex-col antialiased transition-colors duration-200 ${
        darkMode ? "bg-slate-950 text-slate-100" : "bg-white text-slate-900"
      }`}
    >
      {/* Single-Row Responsive Workspace Header */}
      <header
        className={`h-16 border-b px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4 shrink-0 z-30 transition-colors ${
          darkMode
            ? "bg-slate-900 border-slate-800"
            : "bg-white border-slate-200/80"
        }`}
      >
        {/* Left: Drawer Toggle on Mobile/Tablet + Brand Identity */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            aria-label="Toggle directory drawer"
            className={`lg:hidden w-9 h-9 rounded-xl border flex items-center justify-center transition cursor-pointer shrink-0 ${
              darkMode
                ? "border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
                : "border-slate-200/90 bg-white hover:bg-slate-50 text-slate-700"
            }`}
          >
            <Menu className="w-4 h-4" />
          </button>

          <div
            onClick={() => setSelectedId(null)}
            className="flex items-center gap-2.5 cursor-pointer"
          >
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-sm shadow-blue-600/20 shrink-0">
              <FileText className="w-4.5 h-4.5 sm:w-5 sm:h-5" />
            </div>
            <div className="hidden sm:block">
              <h1
                className={`text-[15px] font-bold tracking-tight leading-tight ${
                  darkMode ? "text-slate-100" : "text-slate-900"
                }`}
              >
                Document Reminder
              </h1>
              <p className="text-[10px] font-semibold tracking-widest uppercase text-slate-400 mt-0.5">
                RENEWAL DIRECTORY
              </p>
            </div>
          </div>
        </div>

        {/* Right: Single Upload Button, Night Mode Toggle, Sign Out & Reminders Bell */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 relative">
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-2.5 sm:px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold tracking-wide transition shadow-sm shadow-blue-600/15 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Upload</span>
          </button>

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
            onClick={() => signOut()}
            title={`Sign out (${session?.user?.email || ""})`}
            className={`inline-flex items-center justify-center gap-1.5 w-9 sm:w-auto h-9 sm:px-3 rounded-xl border text-xs font-semibold tracking-wide transition cursor-pointer ${
              darkMode
                ? "border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
                : "border-slate-200/90 bg-white hover:bg-slate-50 text-slate-700"
            }`}
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">SIGN OUT</span>
          </button>

          {/* Reminders Notification Bell with Mini Number Indicator */}
          <div ref={bellDropdownRef} className="relative">
            <button
              type="button"
              onClick={() => setBellOpen((v) => !v)}
              title={
                activeReminders.length > 0
                  ? `${activeReminders.length} active reminder${activeReminders.length === 1 ? "" : "s"}`
                  : "Renewal Reminders"
              }
              aria-label="View renewal reminders"
              className="w-9 h-9 rounded-full bg-blue-600 hover:bg-blue-700 text-white flex items-center justify-center shadow-sm shadow-blue-600/20 transition cursor-pointer relative"
            >
              <Bell className="w-4 h-4" />
              {activeReminders.length > 0 && (
                <span
                  className={`absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold leading-none flex items-center justify-center tabular-nums ring-2 ${
                    hasUrgentReminders
                      ? "bg-rose-500 text-white"
                      : "bg-amber-400 text-slate-950"
                  } ${darkMode ? "ring-slate-900" : "ring-white"}`}
                >
                  {activeReminders.length > 99 ? "99+" : activeReminders.length}
                </span>
              )}
            </button>

            {bellOpen && (
              <div
                className={`absolute right-0 top-11 w-[calc(100vw-1.5rem)] max-w-sm rounded-2xl border shadow-xl p-4 z-50 space-y-3 ${
                  darkMode
                    ? "bg-slate-900 border-slate-700"
                    : "bg-white border-slate-200/90"
                }`}
              >
                <div
                  className={`flex items-center justify-between border-b pb-2.5 ${
                    darkMode ? "border-slate-800" : "border-slate-100"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <p
                      className={`text-xs font-semibold ${
                        darkMode ? "text-slate-100" : "text-slate-900"
                      }`}
                    >
                      Renewal Reminders
                    </p>
                    <span
                      className={`text-[10px] font-semibold px-2 py-0.5 rounded-full tabular-nums ${
                        hasUrgentReminders
                          ? darkMode
                            ? "bg-rose-950/70 text-rose-300 border border-rose-800/80"
                            : "bg-rose-50 text-rose-700 border border-rose-200"
                          : darkMode
                            ? "bg-blue-950/70 text-blue-300 border border-blue-800/80"
                            : "bg-blue-50 text-blue-700 border border-blue-200"
                      }`}
                    >
                      {activeReminders.length} active
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBellOpen(false)}
                    className={`p-1 rounded-lg cursor-pointer shrink-0 ${
                      darkMode
                        ? "text-slate-400 hover:text-slate-200"
                        : "text-slate-400 hover:text-slate-700"
                    }`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {activeReminders.length === 0 ? (
                  <div className="py-6 text-center space-y-1.5">
                    <CheckCircle2 className="w-6 h-6 text-blue-500 mx-auto" />
                    <p
                      className={`text-xs font-medium ${
                        darkMode ? "text-slate-200" : "text-slate-700"
                      }`}
                    >
                      All caught up
                    </p>
                    <p className="text-[11px] text-slate-400">
                      No active document renewal reminders.
                    </p>
                  </div>
                ) : (
                  <div className="max-h-72 overflow-y-auto space-y-2 pr-0.5">
                    {activeReminders.map((item) => {
                      const due = getDueStatus(
                        item.remindAt,
                        item.expiryDate,
                        item.completed,
                        darkMode
                      );

                      return (
                        <div
                          key={item.id}
                          onClick={() => {
                            handleSelectDocument(item.id);
                            setBellOpen(false);
                          }}
                          className={`group flex items-start justify-between gap-2.5 p-2.5 rounded-xl border transition cursor-pointer ${
                            darkMode
                              ? "border-slate-800 bg-slate-800/60 hover:border-blue-500/50 hover:bg-slate-800"
                              : "border-slate-200/80 bg-slate-50/60 hover:border-blue-200 hover:bg-blue-50/40"
                          }`}
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${due.dotClass}`}
                              />
                              <p
                                className={`text-xs font-semibold truncate ${
                                  darkMode ? "text-slate-100" : "text-slate-900"
                                }`}
                              >
                                {item.title}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 pl-3.5">
                              <span
                                className={`text-[10px] font-medium px-1.5 py-0.5 rounded-md border ${due.badgeClass}`}
                              >
                                {due.label}
                              </span>
                              <span className="text-[10px] text-slate-400 tabular-nums">
                                Alert: {item.remindAt}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 pl-3.5 text-[10px] text-slate-400 tabular-nums">
                              <span>Exp: {item.expiryDate}</span>
                              {item.notifyMobile && (
                                <span
                                  title="iOS & Android Alert"
                                  className="inline-flex items-center gap-0.5 text-blue-500"
                                >
                                  <Smartphone className="w-2.5 h-2.5" />
                                </span>
                              )}
                              {item.notifyEmail && (
                                <span
                                  title="Gmail Alert"
                                  className="inline-flex items-center gap-0.5 text-blue-500"
                                >
                                  <Mail className="w-2.5 h-2.5" />
                                </span>
                              )}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleComplete(item);
                            }}
                            disabled={item.syncing}
                            title="Mark as renewed"
                            className={`p-1.5 rounded-lg border transition cursor-pointer shrink-0 ${
                              darkMode
                                ? "border-slate-700 bg-slate-900 text-slate-400 hover:text-blue-400 hover:border-blue-500/50"
                                : "border-slate-200 bg-white text-slate-400 hover:text-blue-600 hover:border-blue-200"
                            }`}
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Split Workspace (Slide-Over Drawer on Mobile/Tablet, Fixed Sidebar on Desktop) */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Mobile & Tablet Backdrop */}
        {sidebarOpen && (
          <div
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden fixed inset-0 top-16 bg-slate-900/40 backdrop-blur-sm z-20"
          />
        )}

        {/* Directory Sidebar Drawer */}
        <aside
          className={`fixed lg:static inset-y-0 top-16 lg:top-0 left-0 z-20 w-[85%] max-w-[340px] lg:w-[340px] border-r flex flex-col shrink-0 shadow-xl lg:shadow-none transition-all duration-200 ease-out ${
            darkMode
              ? "bg-slate-900 border-slate-800"
              : "bg-white border-slate-200/80"
          } ${sidebarOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"}`}
        >
          {/* Sidebar Top Controls */}
          <div
            className={`p-4 space-y-3 border-b ${
              darkMode ? "border-slate-800" : "border-slate-100"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold tracking-wider uppercase text-slate-400">
                WORKSPACE ACTIONS
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleSelectAllToggle}
                  className={`px-2.5 py-1 rounded-md text-[10px] font-semibold tracking-wide uppercase transition cursor-pointer ${
                    darkMode
                      ? "bg-slate-800 hover:bg-slate-700 text-slate-300"
                      : "bg-slate-100 hover:bg-slate-200/80 text-slate-600"
                  }`}
                >
                  {checkedIds.length > 0 && checkedIds.length === filteredReminders.length
                    ? "DESELECT"
                    : "SELECT ALL"}
                </button>
                <span
                  className={`px-2.5 py-1 rounded-md text-[10px] font-semibold tracking-wide uppercase ${
                    darkMode
                      ? "bg-blue-950/70 text-blue-400"
                      : "bg-blue-50 text-blue-600"
                  }`}
                >
                  {activeTab === "all" ? "ROOT DIR" : activeTab}
                </span>
              </div>
            </div>

            {/* Drawer Action Row with Mini Test Alert Dropdown */}
            {checkedIds.length > 0 ? (
              <button
                type="button"
                onClick={handleBulkDelete}
                className={`w-full h-9 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  darkMode
                    ? "border-rose-800/80 bg-rose-950/60 hover:bg-rose-950 text-rose-300"
                    : "border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700"
                }`}
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete ({checkedIds.length})
              </button>
            ) : showSidebarTestBtn ? (
              <div ref={sidebarTestDropdownRef} className="relative">
                <button
                  type="button"
                  onClick={() => setSidebarTestMenuOpen((prev) => !prev)}
                  disabled={isTestingAny}
                  className={`w-full h-9 px-3 rounded-xl border text-xs font-medium flex items-center justify-between transition cursor-pointer disabled:opacity-60 ${
                    darkMode
                      ? "border-slate-700 bg-slate-800 hover:bg-slate-700/80 hover:border-blue-500/50 text-slate-200"
                      : "border-slate-200/90 bg-white hover:bg-blue-50/50 hover:border-blue-200 text-slate-700 hover:text-blue-700"
                  }`}
                >
                  <span className="w-3.5" />
                  <span className="flex items-center gap-1.5">
                    <BellRing className="w-3.5 h-3.5 text-blue-500" />
                    {testingMobile
                      ? "Scheduling Mobile..."
                      : testingEmail
                        ? "Sending Mail..."
                        : "Test Alert"}
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-150 ${
                      sidebarTestMenuOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>

                {sidebarTestMenuOpen && (
                  <div
                    className={`absolute left-0 right-0 top-10.5 rounded-xl border shadow-lg p-1.5 z-40 space-y-1 ${
                      darkMode
                        ? "bg-slate-800 border-slate-700"
                        : "bg-white border-slate-200/90"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={handleTestMobile}
                      disabled={isTestingAny}
                      className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                        darkMode
                          ? "text-slate-200 hover:bg-blue-950/60 hover:text-blue-300"
                          : "text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <Smartphone className="w-3.5 h-3.5 text-blue-500" />
                        Mobile Alert
                      </span>
                      <span className="text-[10px] font-semibold text-blue-500">3 min</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleTestEmail}
                      disabled={isTestingAny}
                      className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                        darkMode
                          ? "text-slate-200 hover:bg-blue-950/60 hover:text-blue-300"
                          : "text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <Mail className="w-3.5 h-3.5 text-blue-500" />
                        Mail Alert
                      </span>
                      <span className="text-[10px] font-semibold text-blue-500">Instant</span>
                    </button>
                  </div>
                )}
              </div>
            ) : null}

            {/* Local Filter Box inside Drawer */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                placeholder="Filter files locally..."
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                className={`w-full h-8 rounded-lg border border-transparent focus:border-blue-600 pl-8 pr-7 text-base sm:text-xs placeholder:text-slate-400 focus:outline-none transition ${
                  darkMode
                    ? "bg-slate-800/90 focus:bg-slate-800 text-slate-100"
                    : "bg-slate-100/80 focus:bg-white text-slate-800"
                }`}
              />
              {globalSearch && (
                <button
                  type="button"
                  onClick={() => setGlobalSearch("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* Compact Status Tabs */}
            <div className="flex items-center gap-1 pt-0.5">
              {(
                [
                  { id: "all", label: "All", count: stats.total },
                  { id: "overdue", label: "Due", count: stats.overdue },
                  { id: "upcoming", label: "Soon", count: stats.upcoming },
                  { id: "completed", label: "Done", count: stats.completed },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex-1 py-1 px-1.5 rounded-lg text-[10px] font-semibold transition cursor-pointer ${
                    activeTab === tab.id
                      ? "bg-blue-600 text-white"
                      : darkMode
                        ? "bg-slate-800 text-slate-300 hover:bg-slate-700"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200/70"
                  }`}
                >
                  {tab.label} ({tab.count})
                </button>
              ))}
            </div>
          </div>

          {/* Scrollable Directory File List */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
            {initialLoading ? (
              <div className="py-12 text-center">
                <Loader2 className="w-5 h-5 animate-spin text-blue-600 mx-auto" />
                <p className="text-[11px] text-slate-400 mt-2">Loading Drive directory...</p>
              </div>
            ) : filteredReminders.length === 0 ? (
              <div className="py-12 px-4 text-center">
                <p
                  className={`text-xs font-medium ${
                    darkMode ? "text-slate-300" : "text-slate-500"
                  }`}
                >
                  No documents in view
                </p>
                <p className="text-[11px] text-slate-400 mt-1">
                  Click Upload in the top bar to add your first document.
                </p>
              </div>
            ) : (
              filteredReminders.map((item) => {
                const due = getDueStatus(
                  item.remindAt,
                  item.expiryDate,
                  item.completed,
                  darkMode
                );
                const isSelected = selectedId === item.id;
                const isChecked = checkedIds.includes(item.id);

                return (
                  <div
                    key={item.id}
                    onClick={() => handleSelectDocument(item.id)}
                    className={`group flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl border transition cursor-pointer ${
                      isSelected
                        ? darkMode
                          ? "bg-blue-950/60 border-blue-800/80 text-blue-100"
                          : "bg-blue-50/80 border-blue-200/80 text-blue-950"
                        : darkMode
                          ? "bg-transparent border-transparent hover:bg-slate-800/70 text-slate-200"
                          : "bg-white border-transparent hover:bg-slate-50/90 text-slate-700"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleCheckItem(item.id);
                        }}
                        className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition cursor-pointer ${
                          isChecked
                            ? "bg-blue-600 border-blue-600 text-white"
                            : darkMode
                              ? "border-slate-600 bg-slate-800 group-hover:border-blue-400"
                              : "border-slate-300 bg-white group-hover:border-blue-400"
                        }`}
                      >
                        {isChecked && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                      </button>

                      <FileText
                        className={`w-4 h-4 shrink-0 ${
                          isSelected ? "text-blue-500" : "text-slate-400"
                        }`}
                      />

                      <div className="min-w-0">
                        <p
                          className={`text-xs font-semibold truncate ${
                            item.completed
                              ? "line-through text-slate-400"
                              : darkMode
                                ? "text-blue-400"
                                : "text-blue-700"
                          }`}
                        >
                          {item.title}
                        </p>
                        <p className="text-[10px] text-slate-400 truncate tabular-nums mt-0.5">
                          {item.syncing ? "Syncing..." : `Exp: ${item.expiryDate}`}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {item.syncing ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />
                      ) : (
                        <span
                          title={due.label}
                          className={`w-2 h-2 rounded-full ${due.dotClass}`}
                        />
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Pinned Bottom Storage Sync Footer */}
          {devFlags.showStorageSync && (
            <div
              className={`p-4 border-t shrink-0 transition-colors ${
                darkMode
                  ? "bg-slate-900 border-slate-800"
                  : "bg-white border-slate-200/80"
              }`}
            >
              <div className="flex items-center justify-between text-xs mb-2">
                <div
                  className={`flex items-center gap-2 font-medium ${
                    darkMode ? "text-slate-200" : "text-slate-700"
                  }`}
                >
                  <div
                    className={`w-6 h-6 rounded-lg flex items-center justify-center ${
                      darkMode
                        ? "bg-blue-950/70 text-blue-400"
                        : "bg-blue-50 text-blue-600"
                    }`}
                  >
                    <HardDrive className="w-3.5 h-3.5" />
                  </div>
                  <span>Storage Sync</span>
                </div>
                <span
                  className={`text-[11px] font-semibold tabular-nums ${
                    darkMode ? "text-slate-200" : "text-slate-700"
                  }`}
                >
                  {storageMetrics ? storageMetrics.summaryText : "Loading..."}
                </span>
              </div>

              <div
                className={`w-full h-1.5 rounded-full overflow-hidden ${
                  darkMode ? "bg-slate-800" : "bg-slate-100"
                }`}
              >
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    storageMetrics ? storageMetrics.barColor : "bg-blue-600"
                  }`}
                  style={{
                    width: `${storageMetrics ? Math.max(4, storageMetrics.percent) : 8}%`,
                  }}
                />
              </div>

              {storageMetrics && !storageMetrics.isUnlimited && (
                <p className="text-[10px] text-slate-400 mt-1.5 text-right tabular-nums">
                  {storageMetrics.leftText} remaining in Google Drive
                </p>
              )}
            </div>
          )}
        </aside>

        {/* Right Workspace Canvas */}
        <main
          className={`flex-1 flex flex-col overflow-y-auto relative transition-colors ${
            darkMode ? "bg-slate-950" : "bg-[#F8FAFC]/60"
          }`}
        >
          {/* Status / Error Toast Strip */}
          {(error || notice) && (
            <div className="px-4 sm:px-6 pt-4 space-y-2 shrink-0">
              {error && (
                <div
                  className={`p-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
                    darkMode
                      ? "bg-rose-950/70 border-rose-800/80 text-rose-200"
                      : "bg-rose-50 border-rose-200/80 text-rose-700"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    {error}
                  </span>
                  <button
                    onClick={() => setError(null)}
                    className="text-rose-400 hover:text-rose-300 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {notice && (
                <div
                  className={`p-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
                    darkMode
                      ? "bg-blue-950/70 border-blue-800/80 text-blue-200"
                      : "bg-blue-50 border-blue-200/80 text-blue-900"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Volume2 className="w-4 h-4 text-blue-500 shrink-0" />
                    {notice}
                  </span>
                  <button
                    onClick={() => setNotice(null)}
                    className="text-blue-400 hover:text-blue-300 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}

          {!selectedItem ? (
            /* Empty State Center Canvas */
            <div className="flex-1 flex flex-col items-center justify-center p-6 sm:p-8 text-center">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                aria-label="Open directory drawer"
                className={`w-16 h-16 rounded-2xl border shadow-xs flex items-center justify-center mb-4 hover:border-blue-400 transition cursor-pointer lg:cursor-default ${
                  darkMode
                    ? "bg-slate-900 border-slate-800 text-slate-400"
                    : "bg-white border-slate-200/80 text-slate-400"
                }`}
              >
                <FilePlus2 className="w-7 h-7 text-blue-500" />
              </button>
              <h2
                className={`text-lg font-semibold tracking-tight ${
                  darkMode ? "text-slate-100" : "text-slate-900"
                }`}
              >
                Select a document
              </h2>
              <p className="text-xs text-slate-400 max-w-xs mt-1.5 leading-relaxed">
                Choose a file from the directory tree to preview it securely and manage renewal
                alerts.
              </p>

              <div className="mt-7 flex flex-wrap items-center justify-center gap-2.5 text-[11px] text-slate-400">
                <span
                  className={`px-3 py-1 rounded-full border tabular-nums ${
                    darkMode
                      ? "bg-slate-900 border-slate-800"
                      : "bg-white border-slate-200/80"
                  }`}
                >
                  <strong className={darkMode ? "text-slate-200" : "text-slate-800"}>
                    {stats.total}
                  </strong>{" "}
                  Total
                </span>
                <span
                  className={`px-3 py-1 rounded-full border tabular-nums ${
                    darkMode
                      ? "bg-slate-900 border-slate-800"
                      : "bg-white border-slate-200/80"
                  }`}
                >
                  <strong className="text-rose-500">{stats.overdue}</strong> Due / Expired
                </span>
                <span
                  className={`px-3 py-1 rounded-full border tabular-nums ${
                    darkMode
                      ? "bg-slate-900 border-slate-800"
                      : "bg-white border-slate-200/80"
                  }`}
                >
                  <strong className="text-blue-500">{stats.upcoming}</strong> Upcoming
                </span>
                <span
                  className={`px-3 py-1 rounded-full border tabular-nums ${
                    darkMode
                      ? "bg-slate-900 border-slate-800"
                      : "bg-white border-slate-200/80"
                  }`}
                >
                  <strong className={darkMode ? "text-slate-300" : "text-slate-700"}>
                    {stats.completed}
                  </strong>{" "}
                  Renewed
                </span>
              </div>
            </div>
          ) : (
            /* Selected Document Workspace View */
            <div className="flex-1 flex flex-col p-4 sm:p-6 space-y-4 sm:space-y-5">
              {/* Document Header Bar */}
              <div
                className={`rounded-2xl border p-4 sm:p-5 shadow-xs space-y-4 ${
                  darkMode
                    ? "bg-slate-900 border-slate-800"
                    : "bg-white border-slate-200/80"
                }`}
              >
                <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2
                        className={`text-base sm:text-lg font-semibold tracking-tight break-words ${
                          darkMode ? "text-slate-100" : "text-slate-900"
                        }`}
                      >
                        {selectedItem.title}
                      </h2>
                      {(() => {
                        const due = getDueStatus(
                          selectedItem.remindAt,
                          selectedItem.expiryDate,
                          selectedItem.completed,
                          darkMode
                        );
                        return (
                          <span
                            className={`text-[11px] font-medium px-2.5 py-0.5 rounded-full border ${due.badgeClass}`}
                          >
                            {due.label}
                          </span>
                        );
                      })()}
                      {selectedItem.syncing && (
                        <span
                          className={`inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full border ${
                            darkMode
                              ? "bg-blue-950/60 text-blue-300 border-blue-800"
                              : "bg-blue-50 text-blue-700 border-blue-100"
                          }`}
                        >
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Syncing to Drive...
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400 truncate">{selectedItem.fileName}</p>
                  </div>

                  {/* Action Toolbar */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleToggleComplete(selectedItem)}
                      disabled={selectedItem.syncing}
                      className={`inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer disabled:opacity-40 ${
                        selectedItem.completed
                          ? "bg-blue-600 border-blue-600 text-white"
                          : darkMode
                            ? "bg-slate-800 border-slate-700 text-slate-200 hover:border-blue-500/50 hover:bg-blue-950/40"
                            : "bg-white border-slate-200 text-slate-700 hover:border-blue-200 hover:bg-blue-50/50"
                      }`}
                    >
                      <Check className="w-3.5 h-3.5" />
                      {selectedItem.completed ? "Renewed" : "Mark Renewed"}
                    </button>

                    <button
                      type="button"
                      onClick={() => openEditModal(selectedItem)}
                      disabled={selectedItem.syncing}
                      className={`inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-xl border text-xs font-medium transition cursor-pointer disabled:opacity-40 ${
                        darkMode
                          ? "bg-slate-800 border-slate-700 hover:border-blue-500/50 hover:bg-blue-950/40 text-slate-200"
                          : "bg-white border-slate-200 hover:border-blue-200 hover:bg-blue-50/50 text-slate-700 hover:text-blue-700"
                      }`}
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Reupload / Edit
                    </button>

                    {selectedItem.webViewLink && !selectedItem.syncing && (
                      <a
                        href={selectedItem.webViewLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`inline-flex items-center gap-1 px-3 py-2 sm:py-1.5 rounded-xl border text-xs font-medium transition ${
                          darkMode
                            ? "bg-blue-950/60 hover:bg-blue-950 border-blue-800/80 text-blue-300"
                            : "bg-blue-50 hover:bg-blue-100/80 border-blue-100 text-blue-700"
                        }`}
                      >
                        Open Drive
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </a>
                    )}

                    {!selectedItem.completed && selectedItem.notifyMobile && (
                      <button
                        type="button"
                        onClick={() => downloadAppleCalendarIcs(selectedItem)}
                        title="Add directly to Apple Calendar (iPhone / iPad / Mac)"
                        className={`inline-flex items-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-xl border text-xs font-medium transition cursor-pointer ${
                          darkMode
                            ? "bg-slate-800 border-slate-700 hover:border-blue-500/50 hover:bg-blue-950/40 text-slate-200"
                            : "bg-white border-slate-200 hover:border-blue-200 hover:bg-blue-50/50 text-slate-700 hover:text-blue-700"
                        }`}
                      >
                        <CalendarPlus className="w-3.5 h-3.5 text-blue-500" />
                        Apple .ics
                      </button>
                    )}

                    {selectedItem.calendarEventLink && (
                      <a
                        href={selectedItem.calendarEventLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open in Google Calendar"
                        className={`p-2 rounded-xl border transition ${
                          darkMode
                            ? "bg-slate-800 border-slate-700 text-slate-300 hover:text-blue-400 hover:border-blue-500/50"
                            : "bg-white border-slate-200 text-slate-600 hover:text-blue-700 hover:border-blue-200"
                        }`}
                      >
                        <Calendar className="w-3.5 h-3.5" />
                      </a>
                    )}

                    <button
                      type="button"
                      onClick={() => handleDelete(selectedItem.id)}
                      disabled={selectedItem.syncing}
                      title="Delete Document"
                      className={`p-2 rounded-xl border transition cursor-pointer disabled:opacity-40 ${
                        darkMode
                          ? "bg-slate-800 border-slate-700 text-slate-400 hover:text-rose-400 hover:border-rose-800 hover:bg-rose-950/60"
                          : "bg-white border-slate-200 text-slate-400 hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50"
                      }`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Metadata Grid */}
                <div
                  className={`grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3 pt-2 border-t ${
                    darkMode ? "border-slate-800" : "border-slate-100"
                  }`}
                >
                  <div
                    className={`p-3 rounded-xl border ${
                      darkMode
                        ? "bg-slate-800/60 border-slate-800"
                        : "bg-slate-50/80 border-slate-100"
                    }`}
                  >
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Document Expiry
                    </p>
                    <p
                      className={`text-sm font-semibold mt-1 tabular-nums ${
                        darkMode ? "text-slate-100" : "text-slate-900"
                      }`}
                    >
                      {selectedItem.expiryDate}
                    </p>
                  </div>

                  <div
                    className={`p-3 rounded-xl border ${
                      darkMode
                        ? "bg-slate-800/60 border-slate-800"
                        : "bg-slate-50/80 border-slate-100"
                    }`}
                  >
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Reminder Trigger
                    </p>
                    <p
                      className={`text-sm font-semibold mt-1 tabular-nums ${
                        darkMode ? "text-blue-400" : "text-blue-700"
                      }`}
                    >
                      {selectedItem.remindAt}{" "}
                      <span className="text-[11px] font-normal text-slate-400">
                        ({formatLeadTime(selectedItem.remindBeforeMonths, selectedItem.remindBeforeDays)})
                      </span>
                    </p>
                  </div>

                  <div
                    className={`p-3 rounded-xl border ${
                      darkMode
                        ? "bg-slate-800/60 border-slate-800"
                        : "bg-slate-50/80 border-slate-100"
                    }`}
                  >
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Active Channels
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                      {selectedItem.notifyMobile && (
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-md border ${
                            darkMode
                              ? "text-blue-300 bg-blue-950/60 border-blue-800/80"
                              : "text-blue-700 bg-blue-50 border-blue-100"
                          }`}
                        >
                          <Smartphone className="w-3 h-3" />
                          iOS & Android
                        </span>
                      )}
                      {selectedItem.notifyEmail && (
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-md border ${
                            darkMode
                              ? "text-blue-300 bg-blue-950/60 border-blue-800/80"
                              : "text-blue-700 bg-blue-50 border-blue-100"
                          }`}
                        >
                          <Mail className="w-3 h-3" />
                          Gmail
                        </span>
                      )}
                      {!selectedItem.notifyMobile && !selectedItem.notifyEmail && (
                        <span className="text-xs text-slate-400">Drive Vault Only</span>
                      )}
                    </div>
                  </div>
                </div>

                {selectedItem.notes && (
                  <div
                    className={`text-xs rounded-xl px-3.5 py-2.5 border ${
                      darkMode
                        ? "text-slate-300 bg-blue-950/30 border-blue-900/60"
                        : "text-slate-600 bg-blue-50/40 border-blue-100/80"
                    }`}
                  >
                    <span
                      className={`font-semibold mr-1.5 ${
                        darkMode ? "text-slate-100" : "text-slate-800"
                      }`}
                    >
                      Notes:
                    </span>
                    {selectedItem.notes}
                  </div>
                )}
              </div>

              {/* Secure Document Preview Frame */}
              <div
                className={`flex-1 min-h-[420px] sm:min-h-[480px] rounded-2xl border overflow-hidden flex flex-col shadow-xs ${
                  darkMode
                    ? "bg-slate-900 border-slate-800"
                    : "bg-white border-slate-200/80"
                }`}
              >
                <div
                  className={`px-4 py-2.5 border-b flex items-center justify-between ${
                    darkMode
                      ? "border-slate-800 bg-slate-900/80"
                      : "border-slate-100 bg-slate-50/50"
                  }`}
                >
                  <span className="text-[11px] font-medium text-slate-400">
                    Secure Document Preview
                  </span>
                  {selectedItem.webViewLink && !selectedItem.syncing && (
                    <a
                      href={selectedItem.webViewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] font-medium text-blue-500 hover:underline"
                    >
                      Open full screen
                    </a>
                  )}
                </div>

                {selectedItem.driveFileId ? (
                  <iframe
                    src={`https://drive.google.com/file/d/${selectedItem.driveFileId}/preview`}
                    title={selectedItem.title}
                    className="w-full flex-1 border-0 bg-white"
                  />
                ) : selectedItem.localPreviewUrl &&
                  canPreviewBlobInBrowser(selectedItem.fileName) ? (
                  <iframe
                    src={selectedItem.localPreviewUrl}
                    title={selectedItem.title}
                    className="w-full flex-1 border-0 bg-white"
                  />
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center text-center p-8 space-y-2.5">
                    {selectedItem.syncing ? (
                      <>
                        <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
                        <p
                          className={`text-xs font-medium ${
                            darkMode ? "text-slate-200" : "text-slate-700"
                          }`}
                        >
                          Preparing Google Drive preview for {selectedItem.fileName}...
                        </p>
                        <p className="text-[11px] text-slate-400 max-w-xs">
                          Spreadsheets and Office files render automatically once Drive sync
                          completes.
                        </p>
                      </>
                    ) : (
                      <>
                        <FileText className="w-7 h-7 text-blue-500" />
                        <p
                          className={`text-xs font-medium ${
                            darkMode ? "text-slate-200" : "text-slate-700"
                          }`}
                        >
                          Inline preview is unavailable for this file type.
                        </p>
                        {selectedItem.webViewLink && (
                          <a
                            href={selectedItem.webViewLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition"
                          >
                            Open in Google Drive
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Create / Upload Document Modal */}
      {createModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div
            className={`rounded-t-3xl sm:rounded-2xl border shadow-2xl max-w-lg w-full p-5 sm:p-6 space-y-4 sm:space-y-5 max-h-[92vh] overflow-y-auto ${
              darkMode
                ? "bg-slate-900 border-slate-800"
                : "bg-white border-slate-200/90"
            }`}
          >
            <div
              className={`flex items-center justify-between border-b pb-3.5 ${
                darkMode ? "border-slate-800" : "border-slate-100"
              }`}
            >
              <div>
                <h3
                  className={`text-base font-semibold tracking-tight ${
                    darkMode ? "text-slate-100" : "text-slate-900"
                  }`}
                >
                  Upload Document & Renewal Reminder
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Stores in Google Drive and syncs alerts across iOS, Android & Gmail.
                </p>
              </div>
              <button
                onClick={() => {
                  setCreateModalOpen(false);
                  setLeadLimitToast(null);
                }}
                className={`p-1.5 rounded-lg transition cursor-pointer ${
                  darkMode
                    ? "text-slate-400 hover:text-slate-200 hover:bg-slate-800"
                    : "text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                }`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label
                  className={`block text-xs font-medium mb-1.5 ${
                    darkMode ? "text-slate-300" : "text-slate-700"
                  }`}
                >
                  Document Title *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g., Passport, Trade License, Insurance"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 transition ${
                    darkMode
                      ? "border-slate-700 bg-slate-800 text-slate-100"
                      : "border-slate-200 bg-white text-slate-900"
                  }`}
                />
              </div>

              <div>
                <label
                  className={`block text-xs font-medium mb-1.5 ${
                    darkMode ? "text-slate-300" : "text-slate-700"
                  }`}
                >
                  Document File *
                </label>
                <label
                  htmlFor="doc-file-input"
                  className={`flex items-center justify-between w-full rounded-xl border px-3.5 py-2.5 text-sm cursor-pointer transition ${
                    file
                      ? darkMode
                        ? "border-blue-700 bg-blue-950/40 text-slate-100"
                        : "border-blue-200 bg-blue-50/40 text-slate-900"
                      : darkMode
                        ? "border-slate-700 bg-slate-800 text-slate-400 hover:border-blue-500"
                        : "border-slate-200 bg-white text-slate-500 hover:border-blue-300 hover:bg-slate-50/50"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    {file ? (
                      <FileCheck2 className="w-4 h-4 text-blue-500 shrink-0" />
                    ) : (
                      <Upload className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <span className="truncate font-medium">
                      {file ? file.name : "Choose PDF, image, or document..."}
                    </span>
                  </span>
                  <span className="text-[11px] font-medium text-blue-500 ml-2 shrink-0">
                    {file ? formatBytes(file.size) : "Browse"}
                  </span>
                </label>
                <input
                  id="doc-file-input"
                  type="file"
                  required
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                  className="sr-only"
                />
              </div>

              <div className="space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      className={`block text-xs font-medium mb-1.5 ${
                        darkMode ? "text-slate-300" : "text-slate-700"
                      }`}
                    >
                      Expiry Date *
                    </label>
                    <input
                      type="date"
                      required
                      value={expiryDate}
                      onChange={(e) => setExpiryDate(e.target.value)}
                      className={`w-full rounded-xl border px-3.5 py-2 text-base sm:text-sm focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 transition ${
                        darkMode
                          ? "border-slate-700 bg-slate-800 text-slate-100 [color-scheme:dark]"
                          : "border-slate-200 bg-white text-slate-900"
                      }`}
                    />
                  </div>

                  <div>
                    <label
                      className={`block text-xs font-medium mb-1.5 ${
                        darkMode ? "text-slate-300" : "text-slate-700"
                      }`}
                    >
                      Lead Time Before Expiry *
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="relative">
                        <input
                          type="number"
                          min={0}
                          max={MAX_LEAD_MONTHS}
                          value={remindBeforeMonths}
                          onChange={(e) =>
                            handleMonthsChange(e.target.value, setRemindBeforeMonths)
                          }
                          placeholder="0"
                          className={`w-full rounded-xl border pl-3 pr-10 py-2 text-base sm:text-sm tabular-nums focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 transition ${
                            darkMode
                              ? "border-slate-700 bg-slate-800 text-slate-100"
                              : "border-slate-200 bg-white text-slate-900"
                          }`}
                        />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                          Mo
                        </span>
                      </div>

                      <div className="relative">
                        <input
                          type="number"
                          min={0}
                          max={MAX_LEAD_DAYS}
                          value={remindBeforeDays}
                          onChange={(e) =>
                            handleDaysChange(e.target.value, setRemindBeforeDays)
                          }
                          placeholder="0"
                          className={`w-full rounded-xl border pl-3 pr-11 py-2 text-base sm:text-sm tabular-nums focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 transition ${
                            darkMode
                              ? "border-slate-700 bg-slate-800 text-slate-100"
                              : "border-slate-200 bg-white text-slate-900"
                          }`}
                        />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                          Days
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {leadLimitToast && (
                  <div
                    role="status"
                    className={`flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg border text-[11px] font-medium transition-all ${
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
                      className="text-amber-500 hover:text-amber-400 cursor-pointer shrink-0"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label
                  className={`block text-xs font-medium mb-1.5 ${
                    darkMode ? "text-slate-300" : "text-slate-700"
                  }`}
                >
                  Notes <span className="text-slate-400 font-normal">(Optional)</span>
                </label>
                <input
                  type="text"
                  placeholder="Reference number, portal URL, or renewal notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className={`w-full rounded-xl border px-3.5 py-2 text-base sm:text-sm placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 transition ${
                    darkMode
                      ? "border-slate-700 bg-slate-800 text-slate-100"
                      : "border-slate-200 bg-white text-slate-900"
                  }`}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setNotifyMobile((v) => !v)}
                  className={`flex items-center justify-between p-3 rounded-xl border text-left transition cursor-pointer ${
                    notifyMobile
                      ? darkMode
                        ? "border-blue-500 bg-blue-950/40"
                        : "border-blue-600 bg-blue-50/40"
                      : darkMode
                        ? "border-slate-700 bg-slate-800 hover:border-slate-600"
                        : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <div>
                    <span
                      className={`flex items-center gap-2 text-xs font-medium ${
                        darkMode ? "text-slate-200" : "text-slate-800"
                      }`}
                    >
                      <Smartphone className="w-3.5 h-3.5 text-blue-500" />
                      iOS & Android Alert
                    </span>
                    <span className="block text-[10px] text-slate-400 mt-0.5 pl-5">
                      Auto-removes when renewed
                    </span>
                  </div>
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                      notifyMobile
                        ? "bg-blue-600 border-blue-600 text-white"
                        : darkMode
                          ? "border-slate-600 bg-slate-900"
                          : "border-slate-300 bg-white"
                    }`}
                  >
                    {notifyMobile && <Check className="w-3 h-3 stroke-[2.5]" />}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setNotifyEmail((v) => !v)}
                  className={`flex items-center justify-between p-3 rounded-xl border text-left transition cursor-pointer ${
                    notifyEmail
                      ? darkMode
                        ? "border-blue-500 bg-blue-950/40"
                        : "border-blue-600 bg-blue-50/40"
                      : darkMode
                        ? "border-slate-700 bg-slate-800 hover:border-slate-600"
                        : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <div>
                    <span
                      className={`flex items-center gap-2 text-xs font-medium ${
                        darkMode ? "text-slate-200" : "text-slate-800"
                      }`}
                    >
                      <Mail className="w-3.5 h-3.5 text-blue-500" />
                      Gmail Alert
                    </span>
                    <span className="block text-[10px] text-slate-400 mt-0.5 pl-5">
                      Clean renewal notice email
                    </span>
                  </div>
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                      notifyEmail
                        ? "bg-blue-600 border-blue-600 text-white"
                        : darkMode
                          ? "border-slate-600 bg-slate-900"
                          : "border-slate-300 bg-white"
                    }`}
                  >
                    {notifyEmail && <Check className="w-3 h-3 stroke-[2.5]" />}
                  </span>
                </button>
              </div>

              {previewRemindDate && (
                <div
                  className={`flex items-center gap-2 text-xs border px-3.5 py-2.5 rounded-xl ${
                    darkMode
                      ? "bg-blue-950/50 text-blue-200 border-blue-900/80"
                      : "bg-blue-50/70 text-blue-900 border-blue-100"
                  }`}
                >
                  <BellRing className="w-4 h-4 text-blue-500 shrink-0" />
                  {!notifyMobile && !notifyEmail ? (
                    <span>Alerts disabled. Document saves to Google Drive only.</span>
                  ) : triggersImmediately ? (
                    <span>
                      <strong>Triggers Today ({previewRemindDate}):</strong> Gmail sends immediately
                      and mobile alert fires in 3 minutes across iOS & Android.
                    </span>
                  ) : (
                    <span>
                      Reminder scheduled for <strong>{previewRemindDate}</strong> at{" "}
                      <strong>9:00 AM</strong>.
                    </span>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setCreateModalOpen(false);
                    setLeadLimitToast(null);
                  }}
                  className={`px-4 py-2.5 sm:py-2 rounded-xl border text-xs font-medium transition cursor-pointer ${
                    darkMode
                      ? "border-slate-700 text-slate-300 hover:bg-slate-800"
                      : "border-slate-200 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 sm:py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm shadow-blue-600/15 transition cursor-pointer"
                >
                  Save Document
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit / Reupload Modal */}
      {editingItem && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div
            className={`rounded-t-3xl sm:rounded-2xl border shadow-2xl max-w-lg w-full p-5 sm:p-6 space-y-4 sm:space-y-5 max-h-[92vh] overflow-y-auto ${
              darkMode
                ? "bg-slate-900 border-slate-800"
                : "bg-white border-slate-200/90"
            }`}
          >
            <div
              className={`flex items-center justify-between border-b pb-3.5 ${
                darkMode ? "border-slate-800" : "border-slate-100"
              }`}
            >
              <div>
                <h3
                  className={`text-base font-semibold tracking-tight ${
                    darkMode ? "text-slate-100" : "text-slate-900"
                  }`}
                >
                  Update Document & Reminder
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Changes sync directly with Google Drive and mobile Calendar.
                </p>
              </div>
              <button
                onClick={() => {
                  setEditingItem(null);
                  setLeadLimitToast(null);
                }}
                className={`p-1.5 rounded-lg transition cursor-pointer ${
                  darkMode
                    ? "text-slate-400 hover:text-slate-200 hover:bg-slate-800"
                    : "text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                }`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateReupload} className="space-y-4">
              <div>
                <label
                  className={`block text-xs font-medium mb-1.5 ${
                    darkMode ? "text-slate-300" : "text-slate-700"
                  }`}
                >
                  Document Title *
                </label>
                <input
                  type="text"
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 transition ${
                    darkMode
                      ? "border-slate-700 bg-slate-800 text-slate-100"
                      : "border-slate-200 bg-white text-slate-900"
                  }`}
                />
              </div>

              <div>
                <label
                  className={`block text-xs font-medium mb-1.5 ${
                    darkMode ? "text-slate-300" : "text-slate-700"
                  }`}
                >
                  Replace File <span className="text-slate-400 font-normal">(Optional)</span>
                </label>
                <label
                  htmlFor="edit-doc-file-input"
                  className={`flex items-center justify-between w-full rounded-xl border px-3.5 py-2.5 text-xs cursor-pointer transition ${
                    editFile
                      ? darkMode
                        ? "border-blue-700 bg-blue-950/40 text-slate-100"
                        : "border-blue-200 bg-blue-50/40 text-slate-900"
                      : darkMode
                        ? "border-slate-700 bg-slate-800 text-slate-400 hover:border-blue-500"
                        : "border-slate-200 bg-white text-slate-500 hover:border-blue-300"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <Upload className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                    <span className="truncate font-medium">
                      {editFile ? editFile.name : `Current: ${editingItem.fileName}`}
                    </span>
                  </span>
                  <span className="text-[11px] font-medium text-blue-500 ml-2 shrink-0">
                    {editFile ? formatBytes(editFile.size) : "Replace"}
                  </span>
                </label>
                <input
                  id="edit-doc-file-input"
                  type="file"
                  onChange={(e) => setEditFile(e.target.files?.[0] || null)}
                  className="sr-only"
                />
              </div>

              <div className="space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      className={`block text-xs font-medium mb-1.5 ${
                        darkMode ? "text-slate-300" : "text-slate-700"
                      }`}
                    >
                      Expiry Date *
                    </label>
                    <input
                      type="date"
                      required
                      value={editExpiryDate}
                      onChange={(e) => setEditExpiryDate(e.target.value)}
                      className={`w-full rounded-xl border px-3.5 py-2 text-base sm:text-sm focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 transition ${
                        darkMode
                          ? "border-slate-700 bg-slate-800 text-slate-100 [color-scheme:dark]"
                          : "border-slate-200 bg-white text-slate-900"
                      }`}
                    />
                  </div>

                  <div>
                    <label
                      className={`block text-xs font-medium mb-1.5 ${
                        darkMode ? "text-slate-300" : "text-slate-700"
                      }`}
                    >
                      Lead Time Before Expiry
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="relative">
                        <input
                          type="number"
                          min={0}
                          max={MAX_LEAD_MONTHS}
                          value={editMonths}
                          onChange={(e) => handleMonthsChange(e.target.value, setEditMonths)}
                          className={`w-full rounded-xl border pl-3 pr-10 py-2 text-base sm:text-sm tabular-nums focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 transition ${
                            darkMode
                              ? "border-slate-700 bg-slate-800 text-slate-100"
                              : "border-slate-200 bg-white text-slate-900"
                          }`}
                        />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                          Mo
                        </span>
                      </div>
                      <div className="relative">
                        <input
                          type="number"
                          min={0}
                          max={MAX_LEAD_DAYS}
                          value={editDays}
                          onChange={(e) => handleDaysChange(e.target.value, setEditDays)}
                          className={`w-full rounded-xl border pl-3 pr-11 py-2 text-base sm:text-sm tabular-nums focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 transition ${
                            darkMode
                              ? "border-slate-700 bg-slate-800 text-slate-100"
                              : "border-slate-200 bg-white text-slate-900"
                          }`}
                        />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                          Days
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {leadLimitToast && (
                  <div
                    role="status"
                    className={`flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg border text-[11px] font-medium transition-all ${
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
                      className="text-amber-500 hover:text-amber-400 cursor-pointer shrink-0"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label
                  className={`block text-xs font-medium mb-1.5 ${
                    darkMode ? "text-slate-300" : "text-slate-700"
                  }`}
                >
                  Notes
                </label>
                <input
                  type="text"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className={`w-full rounded-xl border px-3.5 py-2 text-base sm:text-sm focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 transition ${
                    darkMode
                      ? "border-slate-700 bg-slate-800 text-slate-100"
                      : "border-slate-200 bg-white text-slate-900"
                  }`}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setEditNotifyMobile((v) => !v)}
                  className={`flex items-center justify-between p-2.5 rounded-xl border text-xs font-medium transition cursor-pointer ${
                    editNotifyMobile
                      ? darkMode
                        ? "border-blue-500 bg-blue-950/40 text-slate-100"
                        : "border-blue-600 bg-blue-50/40 text-slate-900"
                      : darkMode
                        ? "border-slate-700 bg-slate-800 text-slate-300"
                        : "border-slate-200 bg-white text-slate-600"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Smartphone className="w-3.5 h-3.5 text-blue-500" />
                    iOS & Android Alert
                  </span>
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border ${
                      editNotifyMobile
                        ? "bg-blue-600 border-blue-600 text-white"
                        : darkMode
                          ? "border-slate-600 bg-slate-900"
                          : "border-slate-300 bg-white"
                    }`}
                  >
                    {editNotifyMobile && <Check className="w-3 h-3 stroke-[2.5]" />}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setEditNotifyEmail((v) => !v)}
                  className={`flex items-center justify-between p-2.5 rounded-xl border text-xs font-medium transition cursor-pointer ${
                    editNotifyEmail
                      ? darkMode
                        ? "border-blue-500 bg-blue-950/40 text-slate-100"
                        : "border-blue-600 bg-blue-50/40 text-slate-900"
                      : darkMode
                        ? "border-slate-700 bg-slate-800 text-slate-300"
                        : "border-slate-200 bg-white text-slate-600"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Mail className="w-3.5 h-3.5 text-blue-500" />
                    Gmail Alert
                  </span>
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border ${
                      editNotifyEmail
                        ? "bg-blue-600 border-blue-600 text-white"
                        : darkMode
                          ? "border-slate-600 bg-slate-900"
                          : "border-slate-300 bg-white"
                    }`}
                  >
                    {editNotifyEmail && <Check className="w-3 h-3 stroke-[2.5]" />}
                  </span>
                </button>
              </div>

              {editPreviewRemindDate && (
                <p
                  className={`text-xs border rounded-xl px-3.5 py-2.5 ${
                    darkMode
                      ? "text-blue-200 bg-blue-950/50 border-blue-900/80"
                      : "text-blue-900 bg-blue-50/70 border-blue-100"
                  }`}
                >
                  Updated alert date: <strong>{editPreviewRemindDate}</strong>
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingItem(null);
                    setLeadLimitToast(null);
                  }}
                  className={`px-4 py-2.5 sm:py-2 rounded-xl border text-xs font-medium transition cursor-pointer ${
                    darkMode
                      ? "border-slate-700 text-slate-300 hover:bg-slate-800"
                      : "border-slate-200 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 sm:py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm shadow-blue-600/15 transition cursor-pointer"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default function HomePage() {
  return (
    <SessionProvider>
      <Dashboard />
    </SessionProvider>
  );
}
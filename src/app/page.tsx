"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { SessionProvider, signIn, signOut, useSession } from "next-auth/react";
import {
  AlertCircle,
  ArrowUpRight,
  Bell,
  BellRing,
  Calendar,
  Check,
  ChevronDown,
  FileCheck2,
  FilePlus2,
  FileText,
  HardDrive,
  Loader2,
  LogOut,
  Mail,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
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

type FilterTab = "all" | "upcoming" | "overdue" | "completed";

const CACHE_KEY = "docreminder_items_cache_v1";
const STORAGE_CACHE_KEY = "docreminder_storage_cache_v1";
const DEV_FLAGS_KEY = "docreminder_dev_flags_v1";

const DEFAULT_DEV_FLAGS: DevFlags = {
  enableTestAlerts: true,
  showSidebarTestAlert: true,
  showHeaderBellDiagnostics: true,
  enableAudioChime: true,
  showStorageSync: true,
};

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

function getLocalTodayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function playNotificationChime() {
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

function calculateReminderDate(
  expiryDateStr: string,
  monthsBefore: number,
  daysBefore: number
): string {
  if (!expiryDateStr) return "";
  const [year, month, day] = expiryDateStr.split("-").map(Number);
  if (!year || !month || !day) return "";

  const targetMonthIndex = month - 1 - monthsBefore;
  const temp = new Date(Date.UTC(year, targetMonthIndex, 1));
  const maxDaysInMonth = new Date(
    Date.UTC(temp.getUTCFullYear(), temp.getUTCMonth() + 1, 0)
  ).getUTCDate();
  const clampedDay = Math.min(day, maxDaysInMonth);

  const result = new Date(
    Date.UTC(temp.getUTCFullYear(), temp.getUTCMonth(), clampedDay - daysBefore)
  );
  return result.toISOString().split("T")[0];
}

function formatLeadTime(months: number, days: number): string {
  const parts: string[] = [];
  if (months > 0) parts.push(`${months} mo`);
  if (days > 0) parts.push(`${days}d`);
  return parts.length > 0 ? `${parts.join(", ")} before expiry` : "On expiry date";
}

function getDueStatus(remindAt: string, expiryDate: string, completed: boolean) {
  if (completed) {
    return {
      label: "Renewed",
      badgeClass: "bg-blue-50 text-blue-700 border-blue-200/80",
      dotClass: "bg-blue-600",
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
      badgeClass: "bg-rose-50 text-rose-700 border-rose-200/80",
      dotClass: "bg-rose-500",
      isOverdue: true,
    };
  }
  if (diffRemindDays < 0) {
    return {
      label: `Due (${Math.abs(diffRemindDays)}d ago)`,
      badgeClass: "bg-rose-50 text-rose-700 border-rose-200/80",
      dotClass: "bg-rose-500",
      isOverdue: true,
    };
  }
  if (diffRemindDays === 0) {
    return {
      label: "Remind Today",
      badgeClass: "bg-blue-600 text-white border-blue-600",
      dotClass: "bg-blue-600",
      isOverdue: false,
    };
  }
  if (diffRemindDays <= 7) {
    return {
      label: `In ${diffRemindDays}d`,
      badgeClass: "bg-sky-50 text-sky-700 border-sky-200/80",
      dotClass: "bg-sky-500",
      isOverdue: false,
    };
  }
  return {
    label: `In ${diffRemindDays} days`,
    badgeClass: "bg-slate-50 text-slate-600 border-slate-200/80",
    dotClass: "bg-slate-400",
    isOverdue: false,
  };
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
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [storageQuota, setStorageQuota] = useState<DriveStorageQuota | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [bellOpen, setBellOpen] = useState(false);
  const [testingMobile, setTestingMobile] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const hydratedFromCache = useRef(false);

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
    function syncDevFlags() {
      try {
        const raw = localStorage.getItem(DEV_FLAGS_KEY);
        if (raw) {
          setDevFlags({ ...DEFAULT_DEV_FLAGS, ...JSON.parse(raw) });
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
          .map(({ localPreviewUrl: _unused, ...rest }) => rest);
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
    const m = Math.max(0, Number(remindBeforeMonths) || 0);
    const d = Math.max(0, Number(remindBeforeDays) || 0);
    return calculateReminderDate(expiryDate, m, d);
  }, [expiryDate, remindBeforeMonths, remindBeforeDays]);

  const triggersImmediately = useMemo(() => {
    if (!previewRemindDate) return false;
    return previewRemindDate <= getLocalTodayStr();
  }, [previewRemindDate]);

  const editPreviewRemindDate = useMemo(() => {
    const m = Math.max(0, Number(editMonths) || 0);
    const d = Math.max(0, Number(editDays) || 0);
    return calculateReminderDate(editExpiryDate, m, d);
  }, [editExpiryDate, editMonths, editDays]);

  useEffect(() => {
    if ((session as any)?.error === "RefreshAccessTokenError") {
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

        const todayStr = getLocalTodayStr();
        const hasDueToday = list.some(
          (r) => !r.completed && r.remindAt <= todayStr && r.notifyMobile
        );
        if (hasDueToday && devFlags.enableAudioChime) {
          playNotificationChime();
        }
      })
      .catch((err) => setError(err.message))
      .finally(() => setInitialLoading(false));
  }, [status, devFlags.enableAudioChime]);

  function openEditModal(item: ReminderItem) {
    setEditingItem(item);
    setEditTitle(item.title);
    setEditNotes(item.notes);
    setEditExpiryDate(item.expiryDate);
    setEditMonths(String(item.remindBeforeMonths));
    setEditDays(String(item.remindBeforeDays));
    setEditNotifyMobile(item.notifyMobile);
    setEditNotifyEmail(item.notifyEmail);
    setEditFile(null);
  }

  async function handleTestMobile() {
    setTestingMobile(true);
    setError(null);
    setNotice(null);
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const res = await fetch("/api/reminders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test-mobile", timeZone }),
      });
      const data = await parseApiResponse(res);
      if (!res.ok || data.error) throw new Error(data.error || "Test mobile alert failed");
      if (devFlags.enableAudioChime) playNotificationChime();
      setBellOpen(false);
      setNotice(
        `Mobile sound test scheduled for ${data.scheduledTimeDisplay} (in 3 minutes). Google Calendar on your phone will ring at ${data.scheduledTimeDisplay}.`
      );
    } catch (err: any) {
      setError(err.message);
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
      setBellOpen(false);
      setNotice(`Test email sent immediately to ${data.email}. Check your Gmail inbox.`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setTestingEmail(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !title || !expiryDate) return;

    setError(null);
    setNotice(null);

    const capturedFile = file;
    const capturedTitle = title.trim();
    const capturedNotes = notes.trim();
    const capturedExpiry = expiryDate;
    const capturedMonths = Math.max(0, Number(remindBeforeMonths) || 0);
    const capturedDays = Math.max(0, Number(remindBeforeDays) || 0);
    const capturedMobile = notifyMobile;
    const capturedEmail = notifyEmail;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const clientToday = getLocalTodayStr();
    const remindAt = calculateReminderDate(capturedExpiry, capturedMonths, capturedDays);
    const tempId = `temp-${Date.now()}`;
    const localBlobUrl = URL.createObjectURL(capturedFile);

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
    setSelectedId(tempId);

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
          parts.push(`Google Calendar will ring on your phone at ${data.scheduledTimeDisplay}`);
        }
        if (capturedEmail) {
          parts.push("email sent to Gmail");
        }
        setNotice(`Synced. ${parts.join(" and ")}.`);
      } else {
        const parts: string[] = [];
        if (capturedMobile) parts.push("Mobile Sound");
        if (capturedEmail) parts.push("Email");
        setNotice(
          `Synced. ${parts.join(" + ")} scheduled for ${data.reminder.remindAt} at 9:00 AM.`
        );
      }
    } catch (err: any) {
      setReminders((prev) => prev.filter((item) => item.id !== tempId));
      setSelectedId((curr) => (curr === tempId ? null : curr));
      setError(err.message);
    } finally {
      URL.revokeObjectURL(localBlobUrl);
    }
  }

  async function handleUpdateReupload(e: React.FormEvent) {
    e.preventDefault();
    if (!editingItem || !editTitle || !editExpiryDate) return;

    setError(null);
    setNotice(null);

    const targetItem = editingItem;
    const capturedFile = editFile;
    const capturedTitle = editTitle.trim();
    const capturedNotes = editNotes.trim();
    const capturedExpiry = editExpiryDate;
    const capturedMonths = Math.max(0, Number(editMonths) || 0);
    const capturedDays = Math.max(0, Number(editDays) || 0);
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
          ? "New document uploaded to Drive and synced with mobile Calendar."
          : "Updated and synced with mobile Calendar."
      );
    } catch (err: any) {
      updateRemindersAndCache(snapshot);
      setError(err.message);
    }
  }

  async function handleToggleComplete(item: ReminderItem) {
    if (item.syncing) return;
    setError(null);
    const snapshot = reminders;
    const nextCompleted = !item.completed;

    updateRemindersAndCache((prev) =>
      prev.map((r) => (r.id === item.id ? { ...r, completed: nextCompleted } : r))
    );

    try {
      const res = await fetch("/api/reminders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, completed: nextCompleted }),
      });
      const data = await parseApiResponse(res);
      if (!res.ok || data.error) throw new Error(data.error);
      updateRemindersAndCache(data.reminders);
    } catch (err: any) {
      updateRemindersAndCache(snapshot);
      setError(err.message);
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
    } catch (err: any) {
      updateRemindersAndCache(snapshot);
      setError(err.message);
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
      } else if (getDueStatus(item.remindAt, item.expiryDate, false).isOverdue) {
        overdue++;
      } else {
        upcoming++;
      }
    });

    return { overdue, upcoming, completed, total: reminders.length };
  }, [reminders]);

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
        const dueInfo = getDueStatus(item.remindAt, item.expiryDate, item.completed);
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
  }, [reminders, activeTab, globalSearch]);

  const selectedItem = useMemo(
    () => reminders.find((r) => r.id === selectedId) || null,
    [reminders, selectedId]
  );

  const showSidebarTestBtn = devFlags.enableTestAlerts && devFlags.showSidebarTestAlert;
  const showHeaderBell = devFlags.enableTestAlerts && devFlags.showHeaderBellDiagnostics;

  function toggleCheckItem(id: string) {
    setCheckedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  function handleSelectAllToggle() {
    if (
      filteredReminders.length > 0 &&
      checkedIds.length === filteredReminders.length
    ) {
      setCheckedIds([]);
    } else {
      setCheckedIds(filteredReminders.map((r) => r.id));
    }
  }

  if (status === "loading" && !hydratedFromCache.current) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white">
        <Loader2 className="w-7 h-7 animate-spin text-blue-600" />
      </div>
    );
  }

  if (!session && status === "unauthenticated") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-blue-50/60 via-white to-slate-50 px-4">
        <div className="max-w-md w-full bg-white rounded-3xl shadow-[0_8px_30px_rgb(15,23,42,0.04)] border border-slate-200/80 p-10 text-center">
          <div className="w-12 h-12 rounded-2xl bg-blue-600 text-white flex items-center justify-center mx-auto mb-5 shadow-sm shadow-blue-600/20">
            <FileText className="w-6 h-6" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">DocReminder</h1>
          <p className="text-slate-500 mt-2.5 text-sm leading-relaxed">
            Private document directory synced with your Google Drive, Calendar mobile alerts, and
            Gmail notifications.
          </p>
          <button
            onClick={() => signIn("google")}
            className="mt-8 w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium text-sm transition shadow-sm shadow-blue-600/15 cursor-pointer"
          >
            Continue with Google
          </button>
          <div className="mt-5 flex items-center justify-center gap-1.5 text-xs text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-blue-600" />
            <span>Stored directly in your personal Google account</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen md:h-screen md:overflow-hidden flex flex-col bg-white text-slate-900 antialiased">
      {/* Top Workspace Header */}
      <header className="h-16 bg-white border-b border-slate-200/80 px-4 sm:px-6 flex items-center justify-between gap-3 sm:gap-4 shrink-0 z-20">
        {/* Left Brand Identity */}
        <div className="flex items-center gap-3 shrink-0">
          <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs shadow-blue-600/20">
            <FileText className="w-5 h-5" />
          </div>
          <div className="hidden sm:block">
            <h1 className="text-[15px] font-bold tracking-tight text-slate-900 leading-tight">
              DocReminder
            </h1>
            <p className="text-[10px] font-semibold tracking-widest uppercase text-slate-400 mt-0.5">
              RENEWAL DIRECTORY
            </p>
          </div>
        </div>

        {/* Center Unified Search + Filter Pill */}
        <div className="flex items-center flex-1 max-w-xl mx-1 sm:mx-4">
          <div className="flex items-center w-full h-10 rounded-xl bg-slate-50/90 border border-slate-200/80 focus-within:bg-white focus-within:border-blue-600 focus-within:ring-3 focus-within:ring-blue-600/10 transition pl-3.5 pr-1">
            <Search className="w-4 h-4 text-slate-400 shrink-0" />
            <input
              type="text"
              placeholder="Search documents & notes..."
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
              className="w-full bg-transparent px-3 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none"
            />
            {globalSearch && (
              <button
                onClick={() => setGlobalSearch("")}
                className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            <div className="relative shrink-0">
              <select
                value={activeTab}
                onChange={(e) => setActiveTab(e.target.value as FilterTab)}
                aria-label="Filter status"
                className="appearance-none h-8 pl-3 pr-7 rounded-lg bg-white border border-slate-200/90 text-xs font-medium text-slate-700 hover:border-blue-300 focus:outline-none cursor-pointer"
              >
                <option value="all">All ({stats.total})</option>
                <option value="overdue">Due / Expired ({stats.overdue})</option>
                <option value="upcoming">Upcoming ({stats.upcoming})</option>
                <option value="completed">Renewed ({stats.completed})</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>
        </div>

        {/* Right Account + Conditional Alert Diagnostics Bell */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            onClick={() => signOut()}
            title={`Signed in as ${session?.user?.email || ""}`}
            className="inline-flex items-center gap-1.5 h-9 px-3 sm:px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold tracking-wide transition shadow-xs shadow-blue-600/15 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">SIGN OUT</span>
          </button>

          {showHeaderBell && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setBellOpen((v) => !v)}
                title="Test Mobile & Email Alerts"
                className="w-9 h-9 rounded-full bg-blue-600 hover:bg-blue-700 text-white flex items-center justify-center shadow-xs shadow-blue-600/20 transition cursor-pointer relative"
              >
                <Bell className="w-4 h-4" />
                {stats.overdue > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-rose-500 ring-2 ring-white" />
                )}
              </button>

              {bellOpen && (
                <div className="absolute right-0 mt-2 w-72 bg-white rounded-2xl border border-slate-200/90 shadow-xl p-4 z-50 space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                    <div>
                      <p className="text-xs font-semibold text-slate-900">Alert Diagnostics</p>
                      <p className="text-[11px] text-slate-400 truncate max-w-[190px]">
                        {session?.user?.email}
                      </p>
                    </div>
                    <button
                      onClick={() => setBellOpen(false)}
                      className="p-1 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={handleTestMobile}
                      disabled={testingMobile}
                      className="w-full flex items-center justify-between px-3 py-2 rounded-xl border border-slate-200 hover:border-blue-200 hover:bg-blue-50/50 text-xs font-medium text-slate-700 transition cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <Smartphone className="w-3.5 h-3.5 text-blue-600" />
                        {testingMobile ? "Scheduling..." : "Test Mobile Sound"}
                      </span>
                      <span className="text-[10px] text-blue-600 font-semibold">3 min</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleTestEmail}
                      disabled={testingEmail}
                      className="w-full flex items-center justify-between px-3 py-2 rounded-xl border border-slate-200 hover:border-blue-200 hover:bg-blue-50/50 text-xs font-medium text-slate-700 transition cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <Mail className="w-3.5 h-3.5 text-blue-600" />
                        {testingEmail ? "Sending..." : "Test Gmail Alert"}
                      </span>
                      <span className="text-[10px] text-blue-600 font-semibold">Instant</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex-1 flex flex-col md:flex-row overflow-hidden">
        {/* Left Directory Sidebar */}
        <aside className="w-full md:w-80 lg:w-[330px] bg-white border-b md:border-b-0 md:border-r border-slate-200/80 flex flex-col shrink-0">
          {/* Sidebar Top Controls */}
          <div className="p-4 space-y-3 border-b border-slate-100">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold tracking-wider uppercase text-slate-400">
                WORKSPACE ACTIONS
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleSelectAllToggle}
                  className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200/80 text-[10px] font-semibold tracking-wide uppercase text-slate-600 transition cursor-pointer"
                >
                  {checkedIds.length > 0 && checkedIds.length === filteredReminders.length
                    ? "DESELECT"
                    : "SELECT ALL"}
                </button>
                <span className="px-2 py-0.5 rounded-md bg-blue-50 text-[10px] font-semibold tracking-wide uppercase text-blue-600">
                  {activeTab === "all" ? "ROOT DIR" : activeTab}
                </span>
              </div>
            </div>

            {/* Action Buttons (Adapts automatically when Test Alert is disabled) */}
            {checkedIds.length > 0 ? (
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleBulkDelete}
                  className="h-9 px-3 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete ({checkedIds.length})
                </button>
                <button
                  type="button"
                  onClick={() => setCreateModalOpen(true)}
                  className="h-9 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-xs shadow-blue-600/15 transition cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Upload
                </button>
              </div>
            ) : showSidebarTestBtn ? (
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleTestMobile}
                  disabled={testingMobile}
                  className="h-9 px-3 rounded-xl border border-slate-200/90 bg-white hover:bg-blue-50/50 hover:border-blue-200 text-slate-700 hover:text-blue-700 text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer"
                >
                  <BellRing className="w-3.5 h-3.5 text-blue-600" />
                  {testingMobile ? "Syncing..." : "Test Alert"}
                </button>
                <button
                  type="button"
                  onClick={() => setCreateModalOpen(true)}
                  className="h-9 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-xs shadow-blue-600/15 transition cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Upload
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setCreateModalOpen(true)}
                className="w-full h-9 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-xs shadow-blue-600/15 transition cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Upload Document
              </button>
            )}
          </div>

          {/* Scrollable Directory File List */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1 max-h-72 md:max-h-none">
            {initialLoading ? (
              <div className="py-12 text-center">
                <Loader2 className="w-5 h-5 animate-spin text-blue-600 mx-auto" />
                <p className="text-[11px] text-slate-400 mt-2">Loading Drive directory...</p>
              </div>
            ) : filteredReminders.length === 0 ? (
              <div className="py-12 px-4 text-center">
                <p className="text-xs font-medium text-slate-500">No documents in view</p>
                <p className="text-[11px] text-slate-400 mt-1">
                  Click Upload above to add your first document.
                </p>
              </div>
            ) : (
              filteredReminders.map((item) => {
                const due = getDueStatus(item.remindAt, item.expiryDate, item.completed);
                const isSelected = selectedId === item.id;
                const isChecked = checkedIds.includes(item.id);

                return (
                  <div
                    key={item.id}
                    onClick={() => setSelectedId(item.id)}
                    className={`group flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl border transition cursor-pointer ${
                      isSelected
                        ? "bg-blue-50/80 border-blue-200/90 text-blue-950"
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
                            : "border-slate-300 bg-white group-hover:border-blue-400"
                        }`}
                      >
                        {isChecked && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                      </button>

                      <FileText
                        className={`w-4 h-4 shrink-0 ${
                          isSelected ? "text-blue-600" : "text-slate-400"
                        }`}
                      />

                      <div className="min-w-0">
                        <p
                          className={`text-xs font-medium truncate ${
                            item.completed ? "line-through text-slate-400" : ""
                          }`}
                        >
                          {item.title}
                        </p>
                        <p className="text-[10px] text-slate-400 truncate tabular-nums">
                          {item.syncing ? "Syncing..." : `Exp: ${item.expiryDate}`}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {item.syncing ? (
                        <Loader2 className="w-3 h-3 animate-spin text-blue-600" />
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
            <div className="p-4 bg-white border-t border-slate-200/80 shrink-0">
              <div className="flex items-center justify-between text-xs mb-2">
                <div className="flex items-center gap-2 font-medium text-slate-700">
                  <div className="w-6 h-6 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                    <HardDrive className="w-3.5 h-3.5" />
                  </div>
                  <span>Storage Sync</span>
                </div>
                <span className="text-[11px] font-semibold text-slate-700 tabular-nums">
                  {storageMetrics ? storageMetrics.summaryText : "Loading..."}
                </span>
              </div>

              <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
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
        <main className="flex-1 bg-[#F8FAFC]/60 flex flex-col overflow-y-auto relative">
          {/* Status / Error Toast Strip */}
          {(error || notice) && (
            <div className="px-6 pt-4 space-y-2 shrink-0">
              {error && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200/80 text-rose-700 text-xs font-medium flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    {error}
                  </span>
                  <button
                    onClick={() => setError(null)}
                    className="text-rose-500 hover:text-rose-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {notice && (
                <div className="p-3 rounded-xl bg-blue-50 border border-blue-200/80 text-blue-900 text-xs font-medium flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <Volume2 className="w-4 h-4 text-blue-600 shrink-0" />
                    {notice}
                  </span>
                  <button
                    onClick={() => setNotice(null)}
                    className="text-blue-500 hover:text-blue-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}

          {!selectedItem ? (
            /* Empty State Center Canvas */
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="w-16 h-16 rounded-2xl bg-white border border-slate-200/80 shadow-2xs flex items-center justify-center text-slate-400 mb-4">
                <FilePlus2 className="w-7 h-7 text-blue-600/80" />
              </div>
              <h2 className="text-lg font-semibold tracking-tight text-slate-900">
                Select a document
              </h2>
              <p className="text-xs text-slate-500 max-w-xs mt-1.5 leading-relaxed">
                Choose a file from the directory tree to preview it securely and manage renewal
                alerts.
              </p>

              <button
                type="button"
                onClick={() => setCreateModalOpen(true)}
                className="mt-6 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs shadow-blue-600/15 transition cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Upload New Document
              </button>

              {/* Subtle Workspace Summary Strip */}
              <div className="mt-8 flex flex-wrap items-center justify-center gap-3 text-[11px] text-slate-500">
                <span className="px-3 py-1 rounded-full bg-white border border-slate-200/80 tabular-nums">
                  <strong className="text-slate-800">{stats.total}</strong> Total
                </span>
                <span className="px-3 py-1 rounded-full bg-white border border-slate-200/80 tabular-nums">
                  <strong className="text-rose-600">{stats.overdue}</strong> Due / Expired
                </span>
                <span className="px-3 py-1 rounded-full bg-white border border-slate-200/80 tabular-nums">
                  <strong className="text-blue-600">{stats.upcoming}</strong> Upcoming
                </span>
                <span className="px-3 py-1 rounded-full bg-white border border-slate-200/80 tabular-nums">
                  <strong className="text-slate-700">{stats.completed}</strong> Renewed
                </span>
              </div>
            </div>
          ) : (
            /* Selected Document Workspace View */
            <div className="flex-1 flex flex-col p-6 space-y-5">
              {/* Document Header Bar */}
              <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-2xs space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h2 className="text-lg font-semibold tracking-tight text-slate-900">
                        {selectedItem.title}
                      </h2>
                      {(() => {
                        const due = getDueStatus(
                          selectedItem.remindAt,
                          selectedItem.expiryDate,
                          selectedItem.completed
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
                        <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-100">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Syncing to Drive...
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400">{selectedItem.fileName}</p>
                  </div>

                  {/* Action Toolbar */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleToggleComplete(selectedItem)}
                      disabled={selectedItem.syncing}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer disabled:opacity-40 ${
                        selectedItem.completed
                          ? "bg-blue-600 border-blue-600 text-white"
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
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-blue-200 hover:bg-blue-50/50 text-xs font-medium text-slate-700 hover:text-blue-700 transition cursor-pointer disabled:opacity-40"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Reupload / Edit
                    </button>

                    <a
                      href={selectedItem.webViewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100/80 border border-blue-100 text-xs font-medium text-blue-700 transition"
                    >
                      Open Drive
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </a>

                    {selectedItem.calendarEventLink && (
                      <a
                        href={selectedItem.calendarEventLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open in Google Calendar"
                        className="p-2 rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-blue-700 hover:border-blue-200 transition"
                      >
                        <Calendar className="w-3.5 h-3.5" />
                      </a>
                    )}

                    <button
                      type="button"
                      onClick={() => handleDelete(selectedItem.id)}
                      disabled={selectedItem.syncing}
                      title="Delete Document"
                      className="p-2 rounded-xl bg-white border border-slate-200 text-slate-400 hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50 transition cursor-pointer disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Metadata Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
                  <div className="p-3 rounded-xl bg-slate-50/80 border border-slate-100">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Document Expiry
                    </p>
                    <p className="text-sm font-semibold text-slate-900 mt-1 tabular-nums">
                      {selectedItem.expiryDate}
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-50/80 border border-slate-100">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Reminder Trigger
                    </p>
                    <p className="text-sm font-semibold text-blue-700 mt-1 tabular-nums">
                      {selectedItem.remindAt}{" "}
                      <span className="text-[11px] font-normal text-slate-500">
                        ({formatLeadTime(selectedItem.remindBeforeMonths, selectedItem.remindBeforeDays)})
                      </span>
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-50/80 border border-slate-100">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Active Channels
                    </p>
                    <div className="flex items-center gap-2 mt-1.5">
                      {selectedItem.notifyMobile && (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 bg-blue-50 px-2 py-0.5 rounded-md border border-blue-100">
                          <Smartphone className="w-3 h-3" />
                          Mobile Sound
                        </span>
                      )}
                      {selectedItem.notifyEmail && (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 bg-blue-50 px-2 py-0.5 rounded-md border border-blue-100">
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
                  <div className="text-xs text-slate-600 bg-blue-50/40 border border-blue-100/80 rounded-xl px-3.5 py-2.5">
                    <span className="font-semibold text-slate-800 mr-1.5">Notes:</span>
                    {selectedItem.notes}
                  </div>
                )}
              </div>

              {/* Secure Document Preview Frame */}
              <div className="flex-1 min-h-[380px] bg-white rounded-2xl border border-slate-200/80 overflow-hidden flex flex-col shadow-2xs">
                <div className="px-4 py-2.5 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
                  <span className="text-[11px] font-medium text-slate-500">
                    Secure Document Preview
                  </span>
                  <a
                    href={selectedItem.webViewLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] font-medium text-blue-600 hover:underline"
                  >
                    Open full screen
                  </a>
                </div>

                {selectedItem.driveFileId ? (
                  <iframe
                    src={`https://drive.google.com/file/d/${selectedItem.driveFileId}/preview`}
                    title={selectedItem.title}
                    className="w-full flex-1 border-0"
                  />
                ) : selectedItem.localPreviewUrl ? (
                  <iframe
                    src={selectedItem.localPreviewUrl}
                    title={selectedItem.title}
                    className="w-full flex-1 border-0"
                  />
                ) : (
                  <div className="flex-1 flex items-center justify-center text-xs text-slate-400 p-8">
                    Preview unavailable. Use Open Drive above to view the file.
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Create / Upload Document Modal */}
      {createModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/30 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xl max-w-lg w-full p-6 space-y-5 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
              <div>
                <h3 className="text-base font-semibold tracking-tight text-slate-900">
                  Upload Document & Renewal Reminder
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Stores in Google Drive and schedules mobile sound & Gmail alerts.
                </p>
              </div>
              <button
                onClick={() => setCreateModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-4.5 h-4.5" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Document Title *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g., Passport, Trade License, Insurance"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-3 focus:ring-blue-600/10 transition"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Document File *
                </label>
                <label
                  htmlFor="doc-file-input"
                  className={`flex items-center justify-between w-full rounded-xl border px-3.5 py-2.5 text-sm cursor-pointer transition ${
                    file
                      ? "border-blue-200 bg-blue-50/40 text-slate-900"
                      : "border-slate-200 bg-white text-slate-500 hover:border-blue-300 hover:bg-slate-50/50"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    {file ? (
                      <FileCheck2 className="w-4 h-4 text-blue-600 shrink-0" />
                    ) : (
                      <Upload className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <span className="truncate font-medium">
                      {file ? file.name : "Choose PDF, image, or document..."}
                    </span>
                  </span>
                  <span className="text-[11px] font-medium text-blue-600 ml-2 shrink-0">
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Expiry Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={expiryDate}
                    onChange={(e) => setExpiryDate(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-3 focus:ring-blue-600/10 transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Lead Time Before Expiry *
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="relative">
                      <input
                        type="number"
                        min={0}
                        max={60}
                        value={remindBeforeMonths}
                        onChange={(e) => setRemindBeforeMonths(e.target.value)}
                        placeholder="0"
                        className="w-full rounded-xl border border-slate-200 bg-white pl-3 pr-10 py-2 text-sm text-slate-900 tabular-nums focus:outline-none focus:border-blue-600 focus:ring-3 focus:ring-blue-600/10 transition"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                        Mo
                      </span>
                    </div>

                    <div className="relative">
                      <input
                        type="number"
                        min={0}
                        max={365}
                        value={remindBeforeDays}
                        onChange={(e) => setRemindBeforeDays(e.target.value)}
                        placeholder="0"
                        className="w-full rounded-xl border border-slate-200 bg-white pl-3 pr-11 py-2 text-sm text-slate-900 tabular-nums focus:outline-none focus:border-blue-600 focus:ring-3 focus:ring-blue-600/10 transition"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                        Days
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Notes <span className="text-slate-400 font-normal">(Optional)</span>
                </label>
                <input
                  type="text"
                  placeholder="Reference number, portal URL, or renewal notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-3 focus:ring-blue-600/10 transition"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setNotifyMobile((v) => !v)}
                  className={`flex items-center justify-between p-3 rounded-xl border text-left transition cursor-pointer ${
                    notifyMobile
                      ? "border-blue-600 bg-blue-50/40"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <span className="flex items-center gap-2 text-xs font-medium text-slate-800">
                    <Smartphone className="w-3.5 h-3.5 text-blue-600" />
                    Mobile Sound
                  </span>
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border ${
                      notifyMobile
                        ? "bg-blue-600 border-blue-600 text-white"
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
                      ? "border-blue-600 bg-blue-50/40"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <span className="flex items-center gap-2 text-xs font-medium text-slate-800">
                    <Mail className="w-3.5 h-3.5 text-blue-600" />
                    Gmail Alert
                  </span>
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border ${
                      notifyEmail
                        ? "bg-blue-600 border-blue-600 text-white"
                        : "border-slate-300 bg-white"
                    }`}
                  >
                    {notifyEmail && <Check className="w-3 h-3 stroke-[2.5]" />}
                  </span>
                </button>
              </div>

              {previewRemindDate && (
                <div className="flex items-center gap-2 text-xs bg-blue-50/70 text-blue-900 border border-blue-100 px-3.5 py-2.5 rounded-xl">
                  <BellRing className="w-4 h-4 text-blue-600 shrink-0" />
                  {!notifyMobile && !notifyEmail ? (
                    <span>Alerts disabled. Document saves to Google Drive only.</span>
                  ) : triggersImmediately ? (
                    <span>
                      <strong>Triggers Today ({previewRemindDate}):</strong> Gmail sends immediately
                      and mobile sound rings in 3 minutes.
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
                  onClick={() => setCreateModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs shadow-blue-600/15 transition cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Save Document
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit / Reupload Modal */}
      {editingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/30 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xl max-w-lg w-full p-6 space-y-5 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
              <div>
                <h3 className="text-base font-semibold tracking-tight text-slate-900">
                  Update Document & Reminder
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Changes sync directly with Google Drive and mobile Calendar.
                </p>
              </div>
              <button
                onClick={() => setEditingItem(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-4.5 h-4.5" />
              </button>
            </div>

            <form onSubmit={handleUpdateReupload} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Document Title *
                </label>
                <input
                  type="text"
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-3 focus:ring-blue-600/10 transition"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Replace File <span className="text-slate-400 font-normal">(Optional)</span>
                </label>
                <label
                  htmlFor="edit-doc-file-input"
                  className={`flex items-center justify-between w-full rounded-xl border px-3.5 py-2.5 text-xs cursor-pointer transition ${
                    editFile
                      ? "border-blue-200 bg-blue-50/40 text-slate-900"
                      : "border-slate-200 bg-white text-slate-500 hover:border-blue-300"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <Upload className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    <span className="truncate font-medium">
                      {editFile ? editFile.name : `Current: ${editingItem.fileName}`}
                    </span>
                  </span>
                  <span className="text-[11px] font-medium text-blue-600 ml-2 shrink-0">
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Expiry Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={editExpiryDate}
                    onChange={(e) => setEditExpiryDate(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-3 focus:ring-blue-600/10 transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Lead Time Before Expiry
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="relative">
                      <input
                        type="number"
                        min={0}
                        max={60}
                        value={editMonths}
                        onChange={(e) => setEditMonths(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 bg-white pl-3 pr-10 py-2 text-sm text-slate-900 tabular-nums focus:outline-none focus:border-blue-600 focus:ring-3 focus:ring-blue-600/10 transition"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                        Mo
                      </span>
                    </div>
                    <div className="relative">
                      <input
                        type="number"
                        min={0}
                        max={365}
                        value={editDays}
                        onChange={(e) => setEditDays(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 bg-white pl-3 pr-11 py-2 text-sm text-slate-900 tabular-nums focus:outline-none focus:border-blue-600 focus:ring-3 focus:ring-blue-600/10 transition"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-slate-400">
                        Days
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Notes</label>
                <input
                  type="text"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-3 focus:ring-blue-600/10 transition"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setEditNotifyMobile((v) => !v)}
                  className={`flex items-center justify-between p-2.5 rounded-xl border text-xs font-medium transition cursor-pointer ${
                    editNotifyMobile
                      ? "border-blue-600 bg-blue-50/40 text-slate-900"
                      : "border-slate-200 bg-white text-slate-600"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Smartphone className="w-3.5 h-3.5 text-blue-600" />
                    Mobile Sound
                  </span>
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border ${
                      editNotifyMobile
                        ? "bg-blue-600 border-blue-600 text-white"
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
                      ? "border-blue-600 bg-blue-50/40 text-slate-900"
                      : "border-slate-200 bg-white text-slate-600"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Mail className="w-3.5 h-3.5 text-blue-600" />
                    Gmail Alert
                  </span>
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border ${
                      editNotifyEmail
                        ? "bg-blue-600 border-blue-600 text-white"
                        : "border-slate-300 bg-white"
                    }`}
                  >
                    {editNotifyEmail && <Check className="w-3 h-3 stroke-[2.5]" />}
                  </span>
                </button>
              </div>

              {editPreviewRemindDate && (
                <p className="text-xs text-blue-900 bg-blue-50/70 border border-blue-100 rounded-xl px-3.5 py-2.5">
                  Updated alert date: <strong>{editPreviewRemindDate}</strong>
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingItem(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs shadow-blue-600/15 transition cursor-pointer"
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
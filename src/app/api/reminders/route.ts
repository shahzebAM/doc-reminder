import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { google } from "googleapis";
import { Readable } from "stream";

export interface ReminderItem {
  id: string;
  title: string;
  notes: string;
  expiryDate: string; // YYYY-MM-DD
  remindBeforeMonths: number;
  remindBeforeDays: number;
  remindAt: string; // YYYY-MM-DD
  notifyMobile: boolean;
  notifyEmail: boolean;
  fileName: string;
  driveFileId: string;
  webViewLink: string;
  calendarEventId?: string;
  calendarEventLink?: string;
  completed: boolean;
  createdAt: string;
}

export interface DriveStorageQuota {
  limit: number | null; // null on unlimited Workspace plans
  usage: number; // Total bytes used across Google Drive, Gmail & Photos
  usageInDrive: number; // Bytes used in Google Drive
  usageInDriveTrash: number; // Bytes used in Google Drive Trash
}

// Server-side cache to avoid redundant Drive files.list lookups on every action
const driveIdCache = new Map<string, { dbFileId?: string; folderId?: string }>();

function getUserCache(userKey: string) {
  let entry = driveIdCache.get(userKey);
  if (!entry) {
    entry = {};
    driveIdCache.set(userKey, entry);
  }
  return entry;
}

function formatGoogleError(err: any): string {
  const msg = err?.message || "Google API request failed";
  if (
    msg.includes("insufficient") ||
    msg.includes("Insufficient") ||
    err?.code === 403
  ) {
    return "Missing Calendar or Gmail permissions. Click 'Sign out' and sign in again to approve all Google permissions.";
  }
  return msg;
}

function calculateReminderDate(
  expiryDateStr: string,
  monthsBefore: number,
  daysBefore: number
): string {
  const [year, month, day] = expiryDateStr.split("-").map(Number);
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

function formatTimeInZone(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

async function sendDirectGmail(params: {
  gmail: ReturnType<typeof google.gmail>;
  to: string;
  subject: string;
  bodyText: string;
}) {
  const messageLines = [
    `To: ${params.to}`,
    `Subject: ${params.subject}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    params.bodyText,
  ];
  const raw = Buffer.from(messageLines.join("\r\n")).toString("base64url");

  await params.gmail.users.messages.send({
    userId: "me",
    requestBody: { raw },
  });
}

function buildCalendarEventPayload(params: {
  title: string;
  notes: string;
  expiryDate: string;
  remindAt: string;
  remindBeforeMonths: number;
  remindBeforeDays: number;
  fileName: string;
  webViewLink: string;
  notifyMobile: boolean;
  notifyEmail: boolean;
  isDueNowOrToday: boolean;
  userTimeZone: string;
  completed?: boolean;
}) {
  const overrides: Array<{ method: "popup" | "email"; minutes: number }> = [];
  if (params.notifyMobile) {
    overrides.push({ method: "popup", minutes: 0 });
  }
  if (params.notifyEmail && !params.isDueNowOrToday) {
    overrides.push({ method: "email", minutes: 0 });
  }

  const leadLabel = [
    params.remindBeforeMonths > 0 ? `${params.remindBeforeMonths} month(s)` : null,
    params.remindBeforeDays > 0 ? `${params.remindBeforeDays} day(s)` : null,
  ]
    .filter(Boolean)
    .join(", ");

  let eventStart: { dateTime: string; timeZone: string };
  let eventEnd: { dateTime: string; timeZone: string };
  let scheduledTimeDisplay = "9:00 AM";

  if (params.isDueNowOrToday && !params.completed) {
    const triggerAt = new Date(Date.now() + 3 * 60 * 1000);
    const endAt = new Date(triggerAt.getTime() + 15 * 60 * 1000);
    eventStart = { dateTime: triggerAt.toISOString(), timeZone: params.userTimeZone };
    eventEnd = { dateTime: endAt.toISOString(), timeZone: params.userTimeZone };
    scheduledTimeDisplay = formatTimeInZone(triggerAt, params.userTimeZone);
  } else {
    eventStart = { dateTime: `${params.remindAt}T09:00:00`, timeZone: params.userTimeZone };
    eventEnd = { dateTime: `${params.remindAt}T09:30:00`, timeZone: params.userTimeZone };
  }

  return {
    scheduledTimeDisplay,
    requestBody: {
      summary: `${params.completed ? "✅ [Renewed]" : "🔔 Renew Document:"} ${params.title} (Expires ${params.expiryDate})`,
      description: [
        `Document: ${params.title}`,
        `Expiry Date: ${params.expiryDate}`,
        `Reminder Lead Time: ${leadLabel || "On expiry date"} before expiry`,
        params.notes ? `Notes: ${params.notes}` : null,
        `File: ${params.fileName}`,
        `Open Document in Drive: ${params.webViewLink}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
      start: eventStart,
      end: eventEnd,
      reminders: {
        useDefault: false,
        overrides,
      },
    },
  };
}

function getGoogleClients(accessToken: string, refreshToken?: string) {
  const auth = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET
  );
  auth.setCredentials({
    access_token: accessToken,
    refresh_token: refreshToken,
  });

  return {
    drive: google.drive({ version: "v3", auth }),
    calendar: google.calendar({ version: "v3", auth }),
    gmail: google.gmail({ version: "v1", auth }),
  };
}

async function getStorageQuota(
  drive: ReturnType<typeof google.drive>
): Promise<DriveStorageQuota | null> {
  try {
    const about = await drive.about.get({ fields: "storageQuota" });
    const q = about.data.storageQuota;
    if (!q) return null;

    return {
      limit: q.limit ? Number(q.limit) : null,
      usage: Number(q.usage || 0),
      usageInDrive: Number(q.usageInDrive || 0),
      usageInDriveTrash: Number(q.usageInDriveTrash || 0),
    };
  } catch {
    return null;
  }
}

async function getOrCreateDbFileId(
  drive: ReturnType<typeof google.drive>,
  userKey: string
): Promise<string> {
  const cache = getUserCache(userKey);
  if (cache.dbFileId) return cache.dbFileId;

  const list = await drive.files.list({
    spaces: "appDataFolder",
    q: "name = 'reminders.json' and trashed = false",
    fields: "files(id)",
    pageSize: 1,
  });

  if (list.data.files && list.data.files.length > 0) {
    cache.dbFileId = list.data.files[0].id!;
    return cache.dbFileId;
  }

  const created = await drive.files.create({
    requestBody: {
      name: "reminders.json",
      parents: ["appDataFolder"],
    },
    media: {
      mimeType: "application/json",
      body: Readable.from([JSON.stringify({ reminders: [] })]),
    },
    fields: "id",
  });

  cache.dbFileId = created.data.id!;
  return cache.dbFileId;
}

async function getOrCreateUploadFolderId(
  drive: ReturnType<typeof google.drive>,
  userKey: string
): Promise<string> {
  const cache = getUserCache(userKey);
  if (cache.folderId) return cache.folderId;

  const list = await drive.files.list({
    q: "name = 'DocReminder Files' and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
    fields: "files(id)",
    pageSize: 1,
  });

  if (list.data.files && list.data.files.length > 0) {
    cache.folderId = list.data.files[0].id!;
    return cache.folderId;
  }

  const folder = await drive.files.create({
    requestBody: {
      name: "DocReminder Files",
      mimeType: "application/vnd.google-apps.folder",
    },
    fields: "id",
  });

  cache.folderId = folder.data.id!;
  return cache.folderId;
}

async function readReminders(
  drive: ReturnType<typeof google.drive>,
  userKey: string
): Promise<ReminderItem[]> {
  let fileId = await getOrCreateDbFileId(drive, userKey);
  let res;
  try {
    res = await drive.files.get({ fileId, alt: "media" }, { responseType: "json" });
  } catch (err: any) {
    if (err?.code === 404) {
      getUserCache(userKey).dbFileId = undefined;
      fileId = await getOrCreateDbFileId(drive, userKey);
      res = await drive.files.get({ fileId, alt: "media" }, { responseType: "json" });
    } else {
      throw err;
    }
  }

  const data = res.data as { reminders?: ReminderItem[] };
  return (data.reminders ?? []).map((item) => ({
    ...item,
    expiryDate: item.expiryDate || item.remindAt,
    remindBeforeMonths: item.remindBeforeMonths ?? 0,
    remindBeforeDays: item.remindBeforeDays ?? 0,
    notifyMobile: item.notifyMobile ?? true,
    notifyEmail: item.notifyEmail ?? true,
  }));
}

async function saveReminders(
  drive: ReturnType<typeof google.drive>,
  userKey: string,
  reminders: ReminderItem[]
) {
  let fileId = await getOrCreateDbFileId(drive, userKey);
  try {
    await drive.files.update({
      fileId,
      media: {
        mimeType: "application/json",
        body: Readable.from([JSON.stringify({ reminders })]),
      },
    });
  } catch (err: any) {
    if (err?.code === 404) {
      getUserCache(userKey).dbFileId = undefined;
      fileId = await getOrCreateDbFileId(drive, userKey);
      await drive.files.update({
        fileId,
        media: {
          mimeType: "application/json",
          body: Readable.from([JSON.stringify({ reminders })]),
        },
      });
    } else {
      throw err;
    }
  }
}

export async function GET(req: NextRequest) {
  const token: any = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  if (!token?.accessToken) {
    return NextResponse.json({ error: "Unauthorized. Please sign in again." }, { status: 401 });
  }

  try {
    const userKey = String(token.email || "default");
    const { drive } = getGoogleClients(token.accessToken, token.refreshToken);

    // Fetch reminders and Drive storage quota concurrently
    const [reminders, storageQuota] = await Promise.all([
      readReminders(drive, userKey),
      getStorageQuota(drive),
    ]);

    return NextResponse.json({ reminders, storageQuota });
  } catch (err: any) {
    return NextResponse.json({ error: formatGoogleError(err) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const token: any = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  if (!token?.accessToken) {
    return NextResponse.json({ error: "Unauthorized. Please sign in again." }, { status: 401 });
  }

  try {
    const userKey = String(token.email || "default");
    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    const title = String(formData.get("title") || "").trim();
    const notes = String(formData.get("notes") || "").trim();
    const expiryDate = String(formData.get("expiryDate") || "").trim();
    const remindBeforeMonths = Math.max(0, Number(formData.get("remindBeforeMonths") || 0));
    const remindBeforeDays = Math.max(0, Number(formData.get("remindBeforeDays") || 0));
    const notifyMobile = formData.get("notifyMobile") === "true";
    const notifyEmail = formData.get("notifyEmail") === "true";
    const clientToday =
      String(formData.get("clientToday") || "").trim() ||
      new Date().toISOString().split("T")[0];
    const userTimeZone = String(formData.get("timeZone") || "").trim() || "UTC";

    if (!file || !title || !expiryDate) {
      return NextResponse.json(
        { error: "Title, document file, and expiry date are required." },
        { status: 400 }
      );
    }

    const remindAt = calculateReminderDate(expiryDate, remindBeforeMonths, remindBeforeDays);
    const isDueNowOrToday = remindAt <= clientToday;

    const { drive, calendar, gmail } = getGoogleClients(token.accessToken, token.refreshToken);

    // Stage 1: Fetch folder ID, read existing DB, and read file buffer in parallel
    const [folderId, existing, arrayBuf] = await Promise.all([
      getOrCreateUploadFolderId(drive, userKey),
      readReminders(drive, userKey),
      file.arrayBuffer(),
    ]);

    // Stage 2: Upload document to Drive
    let uploaded;
    try {
      uploaded = await drive.files.create({
        requestBody: {
          name: `${expiryDate}_EXP_${file.name}`,
          parents: [folderId],
        },
        media: {
          mimeType: file.type || "application/octet-stream",
          body: Readable.from([Buffer.from(arrayBuf)]),
        },
        fields: "id, webViewLink",
      });
    } catch (err: any) {
      if (err?.code === 404) {
        getUserCache(userKey).folderId = undefined;
        const freshFolderId = await getOrCreateUploadFolderId(drive, userKey);
        uploaded = await drive.files.create({
          requestBody: {
            name: `${expiryDate}_EXP_${file.name}`,
            parents: [freshFolderId],
          },
          media: {
            mimeType: file.type || "application/octet-stream",
            body: Readable.from([Buffer.from(arrayBuf)]),
          },
          fields: "id, webViewLink",
        });
      } else {
        throw err;
      }
    }

    const driveFileId = uploaded.data.id!;
    const webViewLink = uploaded.data.webViewLink!;

    // Stage 3: Run Calendar creation and direct Gmail send in parallel
    const needsCalendarEvent = notifyMobile || (notifyEmail && !isDueNowOrToday);
    let scheduledTimeDisplay = "9:00 AM";

    const calendarPromise = needsCalendarEvent
      ? (() => {
          const built = buildCalendarEventPayload({
            title,
            notes,
            expiryDate,
            remindAt,
            remindBeforeMonths,
            remindBeforeDays,
            fileName: file.name,
            webViewLink,
            notifyMobile,
            notifyEmail,
            isDueNowOrToday,
            userTimeZone,
            completed: false,
          });
          scheduledTimeDisplay = built.scheduledTimeDisplay;
          return calendar.events.insert({
            calendarId: "primary",
            requestBody: built.requestBody,
          });
        })()
      : Promise.resolve(null);

    const gmailPromise =
      notifyEmail && isDueNowOrToday && token.email
        ? sendDirectGmail({
            gmail,
            to: String(token.email),
            subject: `📄 Document Renewal Due: ${title} (Expires ${expiryDate})`,
            bodyText: [
              `Your document "${title}" is due for renewal.`,
              `Expiry Date: ${expiryDate}`,
              notes ? `Notes: ${notes}` : null,
              `File Name: ${file.name}`,
              `View Document in Google Drive: ${webViewLink}`,
            ]
              .filter(Boolean)
              .join("\n\n"),
          })
        : Promise.resolve(null);

    const [calendarRes] = await Promise.all([calendarPromise, gmailPromise]);

    const newItem: ReminderItem = {
      id: crypto.randomUUID(),
      title,
      notes,
      expiryDate,
      remindBeforeMonths,
      remindBeforeDays,
      remindAt,
      notifyMobile,
      notifyEmail,
      fileName: file.name,
      driveFileId,
      webViewLink,
      calendarEventId: calendarRes?.data.id ?? undefined,
      calendarEventLink: calendarRes?.data.htmlLink ?? undefined,
      completed: false,
      createdAt: new Date().toISOString(),
    };

    // Stage 4: Save updated JSON database & refresh storage quota in parallel
    const [, storageQuota] = await Promise.all([
      saveReminders(drive, userKey, [newItem, ...existing]),
      getStorageQuota(drive),
    ]);

    return NextResponse.json({
      reminder: newItem,
      storageQuota,
      triggeredNow: isDueNowOrToday && (notifyMobile || notifyEmail),
      scheduledTimeDisplay,
    });
  } catch (err: any) {
    return NextResponse.json({ error: formatGoogleError(err) }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  const token: any = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  if (!token?.accessToken) {
    return NextResponse.json({ error: "Unauthorized. Please sign in again." }, { status: 401 });
  }

  try {
    const userKey = String(token.email || "default");
    const formData = await req.formData();
    const id = String(formData.get("id") || "").trim();
    const file = formData.get("file") as File | null;
    const title = String(formData.get("title") || "").trim();
    const notes = String(formData.get("notes") || "").trim();
    const expiryDate = String(formData.get("expiryDate") || "").trim();
    const remindBeforeMonths = Math.max(0, Number(formData.get("remindBeforeMonths") || 0));
    const remindBeforeDays = Math.max(0, Number(formData.get("remindBeforeDays") || 0));
    const notifyMobile = formData.get("notifyMobile") === "true";
    const notifyEmail = formData.get("notifyEmail") === "true";
    const clientToday =
      String(formData.get("clientToday") || "").trim() ||
      new Date().toISOString().split("T")[0];
    const userTimeZone = String(formData.get("timeZone") || "").trim() || "UTC";

    if (!id || !title || !expiryDate) {
      return NextResponse.json(
        { error: "Reminder ID, title, and expiry date are required." },
        { status: 400 }
      );
    }

    const { drive, calendar, gmail } = getGoogleClients(token.accessToken, token.refreshToken);

    const hasNewFile = Boolean(file && file.size > 0);
    const [existing, folderId, newFileBuffer] = await Promise.all([
      readReminders(drive, userKey),
      hasNewFile ? getOrCreateUploadFolderId(drive, userKey) : Promise.resolve(""),
      hasNewFile && file ? file.arrayBuffer() : Promise.resolve(null),
    ]);

    const target = existing.find((item) => item.id === id);
    if (!target) {
      return NextResponse.json({ error: "Reminder not found" }, { status: 404 });
    }

    let driveFileId = target.driveFileId;
    let webViewLink = target.webViewLink;
    let fileName = target.fileName;
    let completed = target.completed;

    // Upload replacement file and delete old file in parallel
    if (hasNewFile && file && newFileBuffer) {
      const [uploaded] = await Promise.all([
        drive.files.create({
          requestBody: {
            name: `${expiryDate}_EXP_${file.name}`,
            parents: [folderId],
          },
          media: {
            mimeType: file.type || "application/octet-stream",
            body: Readable.from([Buffer.from(newFileBuffer)]),
          },
          fields: "id, webViewLink",
        }),
        drive.files.delete({ fileId: target.driveFileId }).catch(() => null),
      ]);

      driveFileId = uploaded.data.id!;
      webViewLink = uploaded.data.webViewLink!;
      fileName = file.name;
      completed = false;
    } else if (expiryDate !== target.expiryDate) {
      await drive.files
        .update({
          fileId: driveFileId,
          requestBody: { name: `${expiryDate}_EXP_${fileName}` },
        })
        .catch(() => null);
    }

    const remindAt = calculateReminderDate(expiryDate, remindBeforeMonths, remindBeforeDays);
    const isDueNowOrToday = remindAt <= clientToday;

    let calendarEventId = target.calendarEventId;
    let calendarEventLink = target.calendarEventLink;
    let scheduledTimeDisplay = "9:00 AM";

    const needsCalendarEvent = notifyMobile || (notifyEmail && !isDueNowOrToday);

    const calendarSyncPromise = (async () => {
      if (!needsCalendarEvent) {
        if (calendarEventId) {
          await calendar.events
            .delete({ calendarId: "primary", eventId: calendarEventId })
            .catch(() => null);
          calendarEventId = undefined;
          calendarEventLink = undefined;
        }
        return;
      }

      const built = buildCalendarEventPayload({
        title,
        notes,
        expiryDate,
        remindAt,
        remindBeforeMonths,
        remindBeforeDays,
        fileName,
        webViewLink,
        notifyMobile,
        notifyEmail,
        isDueNowOrToday,
        userTimeZone,
        completed,
      });

      scheduledTimeDisplay = built.scheduledTimeDisplay;

      if (calendarEventId) {
        try {
          const updatedEvent = await calendar.events.update({
            calendarId: "primary",
            eventId: calendarEventId,
            requestBody: built.requestBody,
          });
          calendarEventLink = updatedEvent.data.htmlLink ?? calendarEventLink;
        } catch {
          const recreated = await calendar.events.insert({
            calendarId: "primary",
            requestBody: built.requestBody,
          });
          calendarEventId = recreated.data.id ?? undefined;
          calendarEventLink = recreated.data.htmlLink ?? undefined;
        }
      } else {
        const createdEvent = await calendar.events.insert({
          calendarId: "primary",
          requestBody: built.requestBody,
        });
        calendarEventId = createdEvent.data.id ?? undefined;
        calendarEventLink = createdEvent.data.htmlLink ?? undefined;
      }
    })();

    const gmailPromise =
      notifyEmail && isDueNowOrToday && !completed && token.email
        ? sendDirectGmail({
            gmail,
            to: String(token.email),
            subject: `📄 Updated Document Renewal Due: ${title} (Expires ${expiryDate})`,
            bodyText: [
              `Your document "${title}" has been updated and is due for renewal.`,
              `Expiry Date: ${expiryDate}`,
              notes ? `Notes: ${notes}` : null,
              `File Name: ${fileName}`,
              `View Document in Google Drive: ${webViewLink}`,
            ]
              .filter(Boolean)
              .join("\n\n"),
          })
        : Promise.resolve(null);

    await Promise.all([calendarSyncPromise, gmailPromise]);

    const updatedItem: ReminderItem = {
      ...target,
      title,
      notes,
      expiryDate,
      remindBeforeMonths,
      remindBeforeDays,
      remindAt,
      notifyMobile,
      notifyEmail,
      fileName,
      driveFileId,
      webViewLink,
      calendarEventId,
      calendarEventLink,
      completed,
    };

    const updatedList = existing.map((item) => (item.id === id ? updatedItem : item));

    const [, storageQuota] = await Promise.all([
      saveReminders(drive, userKey, updatedList),
      hasNewFile ? getStorageQuota(drive) : Promise.resolve(null),
    ]);

    return NextResponse.json({
      reminder: updatedItem,
      reminders: updatedList,
      ...(storageQuota ? { storageQuota } : {}),
      triggeredNow: isDueNowOrToday && !completed && (notifyMobile || notifyEmail),
      scheduledTimeDisplay,
    });
  } catch (err: any) {
    return NextResponse.json({ error: formatGoogleError(err) }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const token: any = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  if (!token?.accessToken) {
    return NextResponse.json({ error: "Unauthorized. Please sign in again." }, { status: 401 });
  }

  try {
    const userKey = String(token.email || "default");
    const body = await req.json();
    const { drive, calendar, gmail } = getGoogleClients(token.accessToken, token.refreshToken);

    if (body.action === "test-mobile") {
      const userTimeZone = String(body.timeZone || "UTC");
      const triggerAt = new Date(Date.now() + 3 * 60 * 1000);
      const endAt = new Date(triggerAt.getTime() + 10 * 60 * 1000);
      const scheduledTimeDisplay = formatTimeInZone(triggerAt, userTimeZone);

      const event = await calendar.events.insert({
        calendarId: "primary",
        requestBody: {
          summary: "🔔 DocReminder Mobile Sound Test",
          description:
            "This test event verifies that your phone's Google Calendar app rings with sound.",
          start: { dateTime: triggerAt.toISOString(), timeZone: userTimeZone },
          end: { dateTime: endAt.toISOString(), timeZone: userTimeZone },
          reminders: {
            useDefault: false,
            overrides: [{ method: "popup", minutes: 0 }],
          },
        },
      });

      return NextResponse.json({
        ok: true,
        scheduledTimeDisplay,
        eventLink: event.data.htmlLink,
      });
    }

    if (body.action === "test-email") {
      if (!token.email) {
        return NextResponse.json({ error: "No email found on session." }, { status: 400 });
      }
      await sendDirectGmail({
        gmail,
        to: String(token.email),
        subject: "📄 DocReminder Email Notification Test",
        bodyText:
          "Your Gmail notifications for DocReminder are connected and working properly.",
      });
      return NextResponse.json({ ok: true, email: token.email });
    }

    const { id, completed } = body;
    const existing = await readReminders(drive, userKey);
    const target = existing.find((item) => item.id === id);

    if (!target) {
      return NextResponse.json({ error: "Reminder not found" }, { status: 404 });
    }

    const updated = existing.map((item) =>
      item.id === id ? { ...item, completed } : item
    );

    await Promise.all([
      target.calendarEventId
        ? calendar.events
            .patch({
              calendarId: "primary",
              eventId: target.calendarEventId,
              requestBody: {
                summary: `${completed ? "✅ [Renewed]" : "🔔 Renew Document:"} ${target.title} (Expires ${target.expiryDate})`,
              },
            })
            .catch(() => null)
        : Promise.resolve(null),
      saveReminders(drive, userKey, updated),
    ]);

    return NextResponse.json({ reminders: updated });
  } catch (err: any) {
    return NextResponse.json({ error: formatGoogleError(err) }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const token: any = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  if (!token?.accessToken) {
    return NextResponse.json({ error: "Unauthorized. Please sign in again." }, { status: 401 });
  }

  try {
    const userKey = String(token.email || "default");
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    const { drive, calendar } = getGoogleClients(token.accessToken, token.refreshToken);

    const existing = await readReminders(drive, userKey);
    const target = existing.find((item) => item.id === id);

    if (!target) {
      return NextResponse.json({ error: "Reminder not found" }, { status: 404 });
    }

    const updated = existing.filter((item) => item.id !== id);

    // Delete Drive file, delete Calendar event, update JSON DB, and refresh quota in parallel
    const [, , , storageQuota] = await Promise.all([
      drive.files.delete({ fileId: target.driveFileId }).catch(() => null),
      target.calendarEventId
        ? calendar.events
            .delete({ calendarId: "primary", eventId: target.calendarEventId })
            .catch(() => null)
        : Promise.resolve(null),
      saveReminders(drive, userKey, updated),
      getStorageQuota(drive),
    ]);

    return NextResponse.json({ reminders: updated, storageQuota });
  } catch (err: any) {
    return NextResponse.json({ error: formatGoogleError(err) }, { status: 500 });
  }
}
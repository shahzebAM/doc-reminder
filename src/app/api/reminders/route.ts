import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { google } from "googleapis";
import { authOptions } from "../auth/[...nextauth]/route";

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
  emailSentForDate?: string;
}

interface SessionWithToken {
  accessToken?: string;
  user?: {
    email?: string | null;
  };
}

const FOLDER_NAME = "DocReminder";
const METADATA_FILE_NAME = "reminders.json";

function getErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "Unexpected server error";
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

function getGoogleClients(accessToken: string) {
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: accessToken });
  return {
    drive: google.drive({ version: "v3", auth }),
    calendar: google.calendar({ version: "v3", auth }),
    gmail: google.gmail({ version: "v1", auth }),
  };
}

async function getOrCreateAppFolder(drive: ReturnType<typeof google.drive>): Promise<string> {
  const res = await drive.files.list({
    q: `name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    fields: "files(id, name)",
    spaces: "drive",
  });

  if (res.data.files && res.data.files.length > 0 && res.data.files[0].id) {
    return res.data.files[0].id;
  }

  const created = await drive.files.create({
    requestBody: {
      name: FOLDER_NAME,
      mimeType: "application/vnd.google-apps.folder",
    },
    fields: "id",
  });

  if (!created.data.id) {
    throw new Error("Failed to create DocReminder folder in Google Drive");
  }
  return created.data.id;
}

async function readRemindersMetadata(
  drive: ReturnType<typeof google.drive>,
  folderId: string
): Promise<{ fileId: string | null; reminders: ReminderItem[] }> {
  const listRes = await drive.files.list({
    q: `name='${METADATA_FILE_NAME}' and '${folderId}' in parents and trashed=false`,
    fields: "files(id, name)",
    spaces: "drive",
  });

  const existing = listRes.data.files?.[0];
  if (!existing?.id) {
    return { fileId: null, reminders: [] };
  }

  const fileRes = await drive.files.get(
    { fileId: existing.id, alt: "media" },
    { responseType: "text" }
  );

  try {
    const parsed =
      typeof fileRes.data === "string" ? JSON.parse(fileRes.data) : fileRes.data;
    return {
      fileId: existing.id,
      reminders: Array.isArray(parsed) ? parsed : [],
    };
  } catch {
    return { fileId: existing.id, reminders: [] };
  }
}

async function writeRemindersMetadata(
  drive: ReturnType<typeof google.drive>,
  folderId: string,
  metadataFileId: string | null,
  reminders: ReminderItem[]
): Promise<void> {
  const media = {
    mimeType: "application/json",
    body: JSON.stringify(reminders, null, 2),
  };

  if (metadataFileId) {
    await drive.files.update({
      fileId: metadataFileId,
      media,
    });
  } else {
    await drive.files.create({
      requestBody: {
        name: METADATA_FILE_NAME,
        parents: [folderId],
        mimeType: "application/json",
      },
      media,
    });
  }
}

async function fetchDriveStorageQuota(drive: ReturnType<typeof google.drive>) {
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

function encodeMimeSubject(subject: string): string {
  const clean = subject.replace(/[\r\n]+/g, " ").trim();
  return `=?UTF-8?B?${Buffer.from(clean, "utf-8").toString("base64")}?=`;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function sendProfessionalEmail(params: {
  gmail: ReturnType<typeof google.gmail>;
  to: string;
  subject: string;
  heading: string;
  intro: string;
  details: { label: string; value: string }[];
  actionUrl?: string;
  actionLabel?: string;
}) {
  const { gmail, to, subject, heading, intro, details, actionUrl, actionLabel } = params;
  const boundary = `docreminder_${Date.now().toString(36)}`;

  const plainLines = [
    heading,
    "",
    intro,
    "",
    ...details.map((d) => `${d.label}: ${d.value}`),
    ...(actionUrl ? ["", `${actionLabel || "View Document"}: ${actionUrl}`] : []),
    "",
    "--",
    "DocReminder Automated Renewal Service",
  ];
  const plainBody = plainLines.join("\r\n");

  const detailRowsHtml = details
    .map(
      (d) => `
      <tr>
        <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;color:#64748b;font-size:13px;width:36%;font-weight:500;">
          ${escapeHtml(d.label)}
        </td>
        <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;color:#0f172a;font-size:13px;font-weight:600;">
          ${escapeHtml(d.value)}
        </td>
      </tr>`
    )
    .join("");

  const htmlBody = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8" /></head>
<body style="margin:0;padding:24px;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
    <tr>
      <td style="background:#2563eb;padding:18px 24px;">
        <span style="color:#ffffff;font-size:15px;font-weight:700;letter-spacing:0.2px;">DocReminder</span>
        <span style="color:#dbeafe;font-size:12px;margin-left:8px;">Renewal Management</span>
      </td>
    </tr>
    <tr>
      <td style="padding:24px;">
        <h2 style="margin:0 0 8px 0;font-size:18px;font-weight:600;color:#0f172a;">${escapeHtml(heading)}</h2>
        <p style="margin:0 0 18px 0;font-size:14px;line-height:1.55;color:#475569;">${escapeHtml(intro)}</p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e2e8f0;border-radius:10px;border-collapse:collapse;overflow:hidden;">
          ${detailRowsHtml}
        </table>
        ${
          actionUrl
            ? `<div style="margin-top:22px;">
                <a href="${escapeHtml(actionUrl)}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-size:13px;font-weight:600;padding:10px 18px;border-radius:8px;">
                  ${escapeHtml(actionLabel || "Open Document in Google Drive")}
                </a>
              </div>`
            : ""
        }
      </td>
    </tr>
    <tr>
      <td style="padding:14px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:11px;color:#94a3b8;">
        Automated notification from your DocReminder Google Drive workspace.
      </td>
    </tr>
  </table>
</body>
</html>`;

  const mimeMessage = [
    `To: ${to}`,
    `Subject: ${encodeMimeSubject(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    plainBody,
    "",
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    htmlBody,
    "",
    `--${boundary}--`,
  ].join("\r\n");

  const encodedMessage = Buffer.from(mimeMessage, "utf-8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  await gmail.users.messages.send({
    userId: "me",
    requestBody: { raw: encodedMessage },
  });
}

function buildCalendarSchedule(remindAt: string, triggerNow: boolean, timeZone: string) {
  if (triggerNow) {
    const start = new Date(Date.now() + 3 * 60 * 1000);
    const end = new Date(start.getTime() + 15 * 60 * 1000);
    const display = start.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    });
    return {
      start: { dateTime: start.toISOString(), timeZone },
      end: { dateTime: end.toISOString(), timeZone },
      scheduledTimeDisplay: display,
    };
  }

  return {
    start: { dateTime: `${remindAt}T09:00:00`, timeZone },
    end: { dateTime: `${remindAt}T09:15:00`, timeZone },
    scheduledTimeDisplay: "9:00 AM",
  };
}

async function upsertCalendarReminder(params: {
  calendar: ReturnType<typeof google.calendar>;
  existingEventId?: string;
  title: string;
  expiryDate: string;
  fileName: string;
  notes: string;
  webViewLink: string;
  remindAt: string;
  triggerNow: boolean;
  timeZone: string;
}) {
  const {
    calendar,
    existingEventId,
    title,
    expiryDate,
    fileName,
    notes,
    webViewLink,
    remindAt,
    triggerNow,
    timeZone,
  } = params;

  const schedule = buildCalendarSchedule(remindAt, triggerNow, timeZone);
  const descriptionLines = [
    `Document Renewal Due: ${title}`,
    `Expiry Date: ${expiryDate}`,
    `File: ${fileName}`,
    ...(notes ? [`Notes: ${notes}`] : []),
    `Drive Link: ${webViewLink}`,
  ];

  const eventBody = {
    summary: `Document Renewal: ${title} (Expires ${expiryDate})`,
    description: descriptionLines.join("\n"),
    start: schedule.start,
    end: schedule.end,
    reminders: {
      useDefault: false,
      overrides: [
        { method: "popup", minutes: 0 },
        { method: "popup", minutes: 10 },
      ],
    },
  };

  if (existingEventId) {
    try {
      const updated = await calendar.events.patch({
        calendarId: "primary",
        eventId: existingEventId,
        requestBody: eventBody,
      });
      return {
        calendarEventId: updated.data.id || existingEventId,
        calendarEventLink: updated.data.htmlLink || undefined,
        scheduledTimeDisplay: schedule.scheduledTimeDisplay,
      };
    } catch {
      // Event may have been deleted externally; fall back to insert
    }
  }

  const created = await calendar.events.insert({
    calendarId: "primary",
    requestBody: eventBody,
  });

  return {
    calendarEventId: created.data.id || undefined,
    calendarEventLink: created.data.htmlLink || undefined,
    scheduledTimeDisplay: schedule.scheduledTimeDisplay,
  };
}

async function removeCalendarEventQuietly(
  calendar: ReturnType<typeof google.calendar>,
  eventId?: string
) {
  if (!eventId) return;
  try {
    await calendar.events.delete({
      calendarId: "primary",
      eventId,
    });
  } catch {
    // Ignore 404/410 if event was already removed
  }
}

export async function GET() {
  const session = (await getServerSession(authOptions)) as SessionWithToken | null;
  const accessToken = session?.accessToken;
  if (!accessToken) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { drive } = getGoogleClients(accessToken);
    const folderId = await getOrCreateAppFolder(drive);
    const [{ reminders }, storageQuota] = await Promise.all([
      readRemindersMetadata(drive, folderId),
      fetchDriveStorageQuota(drive),
    ]);

    return NextResponse.json({ reminders, storageQuota });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: getErrorMessage(err) },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const session = (await getServerSession(authOptions)) as SessionWithToken | null;
  const accessToken = session?.accessToken;
  const userEmail = session?.user?.email;
  if (!accessToken || !userEmail) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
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
    const timeZone = String(formData.get("timeZone") || "UTC").trim() || "UTC";

    if (!file || !title || !expiryDate) {
      return NextResponse.json(
        { error: "Title, expiry date, and document file are required" },
        { status: 400 }
      );
    }

    const { drive, calendar, gmail } = getGoogleClients(accessToken);
    const folderId = await getOrCreateAppFolder(drive);
    const { fileId: metadataFileId, reminders } = await readRemindersMetadata(drive, folderId);

    const buffer = Buffer.from(await file.arrayBuffer());
    const { Readable } = await import("stream");
    const uploadRes = await drive.files.create({
      requestBody: {
        name: file.name,
        parents: [folderId],
      },
      media: {
        mimeType: file.type || "application/octet-stream",
        body: Readable.from(buffer),
      },
      fields: "id, webViewLink",
    });

    const driveFileId = uploadRes.data.id || "";
    const webViewLink =
      uploadRes.data.webViewLink || `https://drive.google.com/file/d/${driveFileId}/view`;
    const remindAt = calculateReminderDate(expiryDate, remindBeforeMonths, remindBeforeDays);
    const triggeredNow = remindAt <= clientToday;

    let calendarEventId: string | undefined;
    let calendarEventLink: string | undefined;
    let scheduledTimeDisplay = "9:00 AM";

    if (notifyMobile) {
      const calRes = await upsertCalendarReminder({
        calendar,
        title,
        expiryDate,
        fileName: file.name,
        notes,
        webViewLink,
        remindAt,
        triggerNow: triggeredNow,
        timeZone,
      });
      calendarEventId = calRes.calendarEventId;
      calendarEventLink = calRes.calendarEventLink;
      scheduledTimeDisplay = calRes.scheduledTimeDisplay;
    }

    let emailSentForDate: string | undefined;
    if (notifyEmail && triggeredNow) {
      await sendProfessionalEmail({
        gmail,
        to: userEmail,
        subject: `Document Renewal Due: ${title} (Expires ${expiryDate})`,
        heading: `Document Renewal Notice: ${title}`,
        intro: `Your document "${title}" has reached its scheduled renewal reminder date.`,
        details: [
          { label: "Document Title", value: title },
          { label: "Expiry Date", value: expiryDate },
          { label: "File Name", value: file.name },
          ...(notes ? [{ label: "Notes", value: notes }] : []),
        ],
        actionUrl: webViewLink,
        actionLabel: "View Document in Google Drive",
      });
      emailSentForDate = clientToday;
    }

    const newItem: ReminderItem = {
      id: `rem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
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
      calendarEventId,
      calendarEventLink,
      completed: false,
      createdAt: new Date().toISOString(),
      emailSentForDate,
    };

    const updatedReminders = [newItem, ...reminders];
    await writeRemindersMetadata(drive, folderId, metadataFileId, updatedReminders);
    const storageQuota = await fetchDriveStorageQuota(drive);

    return NextResponse.json({
      reminder: newItem,
      reminders: updatedReminders,
      storageQuota,
      triggeredNow,
      scheduledTimeDisplay,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: getErrorMessage(err) },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  const session = (await getServerSession(authOptions)) as SessionWithToken | null;
  const accessToken = session?.accessToken;
  const userEmail = session?.user?.email;
  if (!accessToken || !userEmail) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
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
    const timeZone = String(formData.get("timeZone") || "UTC").trim() || "UTC";

    if (!id || !title || !expiryDate) {
      return NextResponse.json(
        { error: "ID, title, and expiry date are required" },
        { status: 400 }
      );
    }

    const { drive, calendar, gmail } = getGoogleClients(accessToken);
    const folderId = await getOrCreateAppFolder(drive);
    const { fileId: metadataFileId, reminders } = await readRemindersMetadata(drive, folderId);

    const target = reminders.find((r) => r.id === id);
    if (!target) {
      return NextResponse.json({ error: "Reminder not found" }, { status: 404 });
    }

    let driveFileId = target.driveFileId;
    let webViewLink = target.webViewLink;
    let fileName = target.fileName;
    let completed = target.completed;

    if (file && file.size > 0) {
      const buffer = Buffer.from(await file.arrayBuffer());
      const { Readable } = await import("stream");
      const uploadRes = await drive.files.create({
        requestBody: {
          name: file.name,
          parents: [folderId],
        },
        media: {
          mimeType: file.type || "application/octet-stream",
          body: Readable.from(buffer),
        },
        fields: "id, webViewLink",
      });

      if (driveFileId) {
        try {
          await drive.files.delete({ fileId: driveFileId });
        } catch {
          // Ignore missing file
        }
      }

      driveFileId = uploadRes.data.id || "";
      webViewLink =
        uploadRes.data.webViewLink || `https://drive.google.com/file/d/${driveFileId}/view`;
      fileName = file.name;
      completed = false;
    }

    const remindAt = calculateReminderDate(expiryDate, remindBeforeMonths, remindBeforeDays);
    const triggeredNow = remindAt <= clientToday;

    let calendarEventId = target.calendarEventId;
    let calendarEventLink = target.calendarEventLink;

    if (!notifyMobile || completed) {
      await removeCalendarEventQuietly(calendar, calendarEventId);
      calendarEventId = undefined;
      calendarEventLink = undefined;
    } else {
      const calRes = await upsertCalendarReminder({
        calendar,
        existingEventId: calendarEventId,
        title,
        expiryDate,
        fileName,
        notes,
        webViewLink,
        remindAt,
        triggerNow: triggeredNow,
        timeZone,
      });
      calendarEventId = calRes.calendarEventId;
      calendarEventLink = calRes.calendarEventLink;
    }

    let emailSentForDate = target.emailSentForDate;
    if (notifyEmail && triggeredNow && !completed) {
      await sendProfessionalEmail({
        gmail,
        to: userEmail,
        subject: `Updated Document Renewal Due: ${title} (Expires ${expiryDate})`,
        heading: `Updated Document Renewal Notice: ${title}`,
        intro: `Your document "${title}" has been updated and is due for renewal.`,
        details: [
          { label: "Document Title", value: title },
          { label: "Expiry Date", value: expiryDate },
          { label: "File Name", value: fileName },
          ...(notes ? [{ label: "Notes", value: notes }] : []),
        ],
        actionUrl: webViewLink,
        actionLabel: "View Document in Google Drive",
      });
      emailSentForDate = clientToday;
    }

    const updatedReminders = reminders.map((r) =>
      r.id === id
        ? {
            ...r,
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
            emailSentForDate,
          }
        : r
    );

    await writeRemindersMetadata(drive, folderId, metadataFileId, updatedReminders);
    const storageQuota = await fetchDriveStorageQuota(drive);

    return NextResponse.json({ reminders: updatedReminders, storageQuota });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: getErrorMessage(err) },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const session = (await getServerSession(authOptions)) as SessionWithToken | null;
  const accessToken = session?.accessToken;
  const userEmail = session?.user?.email;
  if (!accessToken || !userEmail) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { drive, calendar, gmail } = getGoogleClients(accessToken);

    if (body.action === "test-mobile") {
      const timeZone = String(body.timeZone || "UTC");
      const calRes = await upsertCalendarReminder({
        calendar,
        title: "DocReminder Mobile Alert Test",
        expiryDate: new Date().toISOString().split("T")[0],
        fileName: "Diagnostic Verification",
        notes: "Verifies iOS and Android Google Calendar push & sound sync.",
        webViewLink: "https://calendar.google.com",
        remindAt: new Date().toISOString().split("T")[0],
        triggerNow: true,
        timeZone,
      });

      return NextResponse.json({
        ok: true,
        scheduledTimeDisplay: calRes.scheduledTimeDisplay,
      });
    }

    if (body.action === "test-email") {
      await sendProfessionalEmail({
        gmail,
        to: userEmail,
        subject: "DocReminder Email Notification Verification",
        heading: "Email Notification Verification",
        intro:
          "This diagnostic message confirms that Gmail alerts are properly configured for your DocReminder workspace.",
        details: [
          { label: "Recipient Account", value: userEmail },
          { label: "Delivery Channel", value: "Gmail API (UTF-8 MIME)" },
          { label: "Status", value: "Active" },
        ],
      });

      return NextResponse.json({ ok: true, email: userEmail });
    }

    const id = String(body.id || "").trim();
    const completed = Boolean(body.completed);
    const timeZone = String(body.timeZone || "UTC");
    if (!id) {
      return NextResponse.json({ error: "Reminder ID is required" }, { status: 400 });
    }

    const folderId = await getOrCreateAppFolder(drive);
    const { fileId: metadataFileId, reminders } = await readRemindersMetadata(drive, folderId);
    const target = reminders.find((r) => r.id === id);
    if (!target) {
      return NextResponse.json({ error: "Reminder not found" }, { status: 404 });
    }

    let calendarEventId = target.calendarEventId;
    let calendarEventLink = target.calendarEventLink;

    if (completed) {
      await removeCalendarEventQuietly(calendar, calendarEventId);
      calendarEventId = undefined;
      calendarEventLink = undefined;
    } else if (target.notifyMobile && !calendarEventId) {
      const todayStr = new Date().toISOString().split("T")[0];
      const calRes = await upsertCalendarReminder({
        calendar,
        title: target.title,
        expiryDate: target.expiryDate,
        fileName: target.fileName,
        notes: target.notes,
        webViewLink: target.webViewLink,
        remindAt: target.remindAt,
        triggerNow: target.remindAt <= todayStr,
        timeZone,
      });
      calendarEventId = calRes.calendarEventId;
      calendarEventLink = calRes.calendarEventLink;
    }

    const updatedReminders = reminders.map((r) =>
      r.id === id
        ? {
            ...r,
            completed,
            calendarEventId,
            calendarEventLink,
          }
        : r
    );

    await writeRemindersMetadata(drive, folderId, metadataFileId, updatedReminders);
    return NextResponse.json({ reminders: updatedReminders });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: getErrorMessage(err) },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const session = (await getServerSession(authOptions)) as SessionWithToken | null;
  const accessToken = session?.accessToken;
  if (!accessToken) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const id = req.nextUrl.searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "Reminder ID is required" }, { status: 400 });
    }

    const { drive, calendar } = getGoogleClients(accessToken);
    const folderId = await getOrCreateAppFolder(drive);
    const { fileId: metadataFileId, reminders } = await readRemindersMetadata(drive, folderId);

    const target = reminders.find((r) => r.id === id);
    if (target) {
      if (target.driveFileId) {
        try {
          await drive.files.delete({ fileId: target.driveFileId });
        } catch {
          // Ignore missing Drive file
        }
      }
      await removeCalendarEventQuietly(calendar, target.calendarEventId);
    }

    const updatedReminders = reminders.filter((r) => r.id !== id);
    await writeRemindersMetadata(drive, folderId, metadataFileId, updatedReminders);
    const storageQuota = await fetchDriveStorageQuota(drive);

    return NextResponse.json({ reminders: updatedReminders, storageQuota });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: getErrorMessage(err) },
      { status: 500 }
    );
  }
}
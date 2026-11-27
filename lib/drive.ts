import { JWT } from "google-auth-library";
import { requireEnv } from "./config";

const DRIVE_API = "https://www.googleapis.com/drive/v3/files";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const SHORTCUT_MIME = "application/vnd.google-apps.shortcut";
const FILE_FIELDS = "id, name, mimeType, modifiedTime, size";

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  /** Bytes; Google Docs/Sheets/Slides don't report a size. */
  size?: string;
  /** Set for a shortcut whose original file the assistant's account can't open. */
  unreachableShortcut?: boolean;
};

type DriveListItem = DriveFile & {
  shortcutDetails?: { targetId: string; targetMimeType: string };
};

// Larger files are skipped: they would not fit comfortably in the sync function's memory.
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

// Google Workspace files can't be downloaded directly; they are exported instead.
const EXPORTS: Record<string, string> = {
  "application/vnd.google-apps.document": "application/pdf",
  "application/vnd.google-apps.presentation": "application/pdf",
  "application/vnd.google-apps.spreadsheet": "text/csv",
};

const SUPPORTED_UPLOADS = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain",
  "text/markdown",
  "text/html",
  "text/csv",
]);

let auth: JWT | null = null;

function driveAuth(): JWT {
  if (!auth) {
    const creds = JSON.parse(requireEnv("GOOGLE_SERVICE_ACCOUNT_JSON"));
    auth = new JWT({
      email: creds.client_email,
      key: creds.private_key,
      scopes: ["https://www.googleapis.com/auth/drive.readonly"],
    });
  }
  return auth;
}

export function isSupported(file: DriveFile): boolean {
  return file.mimeType in EXPORTS || SUPPORTED_UPLOADS.has(file.mimeType);
}

export function isTooLarge(file: DriveFile): boolean {
  return Number(file.size ?? 0) > MAX_FILE_BYTES;
}

/** Explains, in plain Portuguese, why a file type can't be read. */
export function describeUnsupported(file: DriveFile): string {
  if (file.unreachableShortcut) {
    return "atalho para um ficheiro que não está partilhado com o assistente; coloque na pasta uma cópia do ficheiro em vez do atalho";
  }
  if (file.mimeType.startsWith("image/")) return "imagem; o assistente só lê texto";
  if (file.mimeType.startsWith("video/") || file.mimeType.startsWith("audio/")) {
    return "vídeo ou áudio; o assistente só lê texto";
  }
  if (file.mimeType === "application/msword") {
    return "formato Word antigo (.doc); guarde como .docx ou Google Doc";
  }
  return `formato não suportado: ${file.mimeType}`;
}

async function getFile(id: string): Promise<DriveFile | null> {
  const params = new URLSearchParams({ fields: FILE_FIELDS, supportsAllDrives: "true" });
  try {
    const res = await driveAuth().request<DriveFile>({ url: `${DRIVE_API}/${id}?${params}` });
    return res.data;
  } catch {
    return null; // not shared with the assistant's account, or deleted
  }
}

/**
 * Lists every file in the folder and its subfolders (trashed files excluded).
 * Shortcuts are followed to the original file or folder when the assistant's
 * account can open it; otherwise they are returned marked `unreachableShortcut`.
 */
export async function listFolderRecursive(folderId: string): Promise<DriveFile[]> {
  const files = new Map<string, DriveFile>();
  const pending = [folderId];
  const seenFolders = new Set<string>();

  while (pending.length > 0) {
    const parent = pending.pop()!;
    if (seenFolders.has(parent)) continue;
    seenFolders.add(parent);

    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q: `'${parent.replace(/['\\]/g, "\\$&")}' in parents and trashed = false`,
        fields: `nextPageToken, files(${FILE_FIELDS}, shortcutDetails(targetId, targetMimeType))`,
        pageSize: "200",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
      });
      if (pageToken) params.set("pageToken", pageToken);

      const res = await driveAuth().request<{ files: DriveListItem[]; nextPageToken?: string }>({
        url: `${DRIVE_API}?${params}`,
      });
      for (const { shortcutDetails, ...file } of res.data.files ?? []) {
        if (file.mimeType === FOLDER_MIME) {
          pending.push(file.id);
        } else if (file.mimeType === SHORTCUT_MIME && shortcutDetails) {
          if (shortcutDetails.targetMimeType === FOLDER_MIME) {
            pending.push(shortcutDetails.targetId);
            continue;
          }
          const target = await getFile(shortcutDetails.targetId);
          if (target) files.set(target.id, target);
          else files.set(file.id, { ...file, unreachableShortcut: true });
        } else {
          files.set(file.id, file);
        }
      }
      pageToken = res.data.nextPageToken;
    } while (pageToken);
  }

  return [...files.values()];
}

/** Downloads (or exports) a Drive file and returns it as a Blob ready for upload. */
export async function downloadFile(file: DriveFile): Promise<Blob> {
  const exportMime = EXPORTS[file.mimeType];
  const url = exportMime
    ? `${DRIVE_API}/${file.id}/export?mimeType=${encodeURIComponent(exportMime)}`
    : `${DRIVE_API}/${file.id}?alt=media&supportsAllDrives=true`;

  const res = await driveAuth().request<ArrayBuffer>({ url, responseType: "arraybuffer" });
  return new Blob([res.data], { type: exportMime ?? file.mimeType });
}

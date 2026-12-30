import { audioExtForMime, downloadBlob } from "./download.ts";

const DOWNLOAD_PREFIX = "conversation-backup";

export function saveAudioBackup(blob: Blob, conversationId?: string) {
  const timestamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-");
  const suffix = conversationId ? `-${conversationId}` : "";
  const extension = audioExtForMime(blob.type);
  downloadBlob(blob, `${DOWNLOAD_PREFIX}${suffix}-${timestamp}.${extension}`);
}

/**
 * Zero-Gap Live Stream Handoff (Porch UploadIsland → Header AudioRecorder)
 *
 * When a recording on the Home Porch crosses the ~20-second meeting threshold,
 * UploadIsland seals the opening audio to seed the board via `/api/process` and
 * immediately parks the open `MediaStream` on a bridge `MediaRecorder` here so
 * zero spoken words are lost during the ~2s transition while the Dashboard mounts.
 */

export interface LiveStreamHandoff {
  stream: MediaStream;
  recorder: MediaRecorder;
  chunks: Blob[];
  startedAt: number;
}

let pendingHandoff: LiveStreamHandoff | null = null;

export function beginLiveStreamHandoff(
  stream: MediaStream,
  startedAt: number,
  mimeType = "",
): LiveStreamHandoff {
  // Clean up any stale unclaimed handoff first.
  if (pendingHandoff && pendingHandoff.stream !== stream) {
    void cancelLiveStreamHandoff(true);
  }

  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) {
      chunks.push(event.data);
    }
  };
  recorder.start(1000);

  const handoff: LiveStreamHandoff = {
    stream,
    recorder,
    chunks,
    startedAt,
  };
  pendingHandoff = handoff;
  return handoff;
}

export function hasLiveStreamHandoff(): boolean {
  return pendingHandoff !== null;
}

export function claimLiveStreamHandoff(): LiveStreamHandoff | null {
  const claimed = pendingHandoff;
  pendingHandoff = null;
  return claimed;
}

export async function cancelLiveStreamHandoff(
  stopTracks = true,
): Promise<Blob | null> {
  const current = pendingHandoff;
  pendingHandoff = null;
  if (!current) return null;

  const { recorder, stream, chunks } = current;
  const mimeType = recorder.mimeType || "audio/webm";
  if (recorder.state !== "inactive") {
    await Promise.race([
      new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
        try {
          recorder.stop();
        } catch {
          resolve();
        }
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);
  }
  if (stopTracks) {
    stream.getTracks().forEach((t) => t.stop());
  }
  return chunks.length > 0 ? new Blob(chunks, { type: mimeType }) : null;
}

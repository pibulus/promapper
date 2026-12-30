import { signal, useComputed, useSignal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import {
  conversationData,
  openStoredConversation,
  pendingAudio,
  processingConversation,
} from "@signals/conversationStore.ts";
import { saveConversation } from "@core/storage/localStorage.ts";
import { getRandomDemo } from "../utils/demoPresets.ts";
import TactileLoader from "../components/TactileLoader.tsx";
import { startJournal, type TakeJournal } from "@core/storage/takeJournal.ts";
import {
  letGoOfPendingAudio,
  linkPendingJournal,
  showPendingAudioFailure,
} from "@utils/takeRecovery.ts";
import { resetModules } from "@signals/moduleStore.ts";
import { ensureApiSession } from "../utils/apiAuth.ts";
import { enqueueApiRequest } from "../utils/requestQueue.ts";
import { coerceFlowResult } from "../utils/coerceFlowResult.ts";
import { soundBloom } from "@utils/sound.ts";
import AudioVisualizer from "./AudioVisualizer.tsx";
import { showErrorToast, showToast } from "../utils/toast.ts";
import { describeMicError, formatTime } from "@utils/useRecorder.ts";
import {
  acquireAudioCapture,
  CaptureCancelledError,
  supportsSystemAudioCapture,
  SystemAudioMissingError,
} from "@utils/audioCapture.ts";
import {
  captureModeSignal,
  type ExpectedSpeakers,
  expectedSpeakersSignal,
  setCaptureMode,
  setExpectedSpeakers,
  shouldPreferDiarization,
} from "@signals/recorderSettingsStore.ts";
import {
  createDeepgramLiveClient,
  type DeepgramLiveClient,
} from "../utils/deepgramLive.ts";
import { hasProAccess, localWhisperSignal } from "@signals/supporterStore.ts";
import {
  hasCachedOfflineWhisper,
  transcribeWithOfflineWhisper,
} from "../utils/offlineWhisper.ts";
import { cancelLiveStreamHandoff } from "../utils/liveStreamHandoff.ts";
import { t } from "../utils/i18n.ts";

// Module-level so pasted text survives the hero unmounting during processing
// (an error remounts the hero — losing the paste would sting).
const textInput = signal("");

export default function UploadIsland(
  { children }: { children?: ComponentChildren },
) {
  const i18n = t();
  const isProcessing = processingConversation;
  const isRecording = useSignal(false);
  const recordingTime = useSignal(0);
  const showTimeWarning = useSignal(false);
  const lastUploadName = useSignal("");
  const selectedFile = useSignal<File | null>(null);
  const isDragActive = useSignal(false);
  const isRollingDemo = useSignal(false);

  // Live Deepgram transcription signals
  const liveTranscript = useSignal("");
  const liveInterim = useSignal("");
  const isLiveConnected = useSignal(false);
  const activeSystemAudio = useSignal(false);
  const isTouchPhone = typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(pointer: coarse)").matches;
  const canCaptureSystemAudio = supportsSystemAudioCapture() && !isTouchPhone;

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const captureCleanupRef = useRef<(() => void) | null>(null);
  const recordingTimerRef = useRef<number | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const streamBoxRef = useRef<HTMLDivElement | null>(null);
  const deepgramClientRef = useRef<DeepgramLiveClient | null>(null);
  const journalRef = useRef<TakeJournal | null>(null);
  const unsubsRef = useRef<Array<() => void>>([]);
  const recordingStartedAtRef = useRef<number>(0);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  // 40kbps Opus keeps a full 60-minute call under ~18MB (well inside the
  // 25MB upload cap) so the Porch never cuts off a conversation early.
  const MAX_RECORDING_TIME = hasProAccess.value ? 75 * 60 : 60 * 60;
  const WARNING_TIME = 120;

  const timeRemaining = useComputed(() =>
    MAX_RECORDING_TIME - recordingTime.value
  );
  const hasText = useComputed(() => textInput.value.trim().length > 0);
  const primaryLabel = useComputed(() => {
    if (isRecording.value) return i18n.btnStopAndMap;
    if (hasText.value) return i18n.btnMapIt;
    if (selectedFile.value) return i18n.btnMapAudio;
    if (pendingAudio.value) return i18n.btnTryAgain;
    return i18n.btnStartRecording;
  });
  const primaryDisabled = useComputed(() =>
    isProcessing.value && !isRecording.value
  );

  // Auto-scroll the live stream box as words come in
  useEffect(() => {
    if (streamBoxRef.current && (liveTranscript.value || liveInterim.value)) {
      streamBoxRef.current.scrollTop = streamBoxRef.current.scrollHeight;
    }
  }, [liveTranscript.value, liveInterim.value]);

  // Read incoming transcript text passed via URL query parameter (e.g. from TalkType)
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const params = new URLSearchParams(window.location.search);
      const incomingText = params.get("text") || params.get("transcript");
      if (incomingText && !textInput.value) {
        textInput.value = incomingText;
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete("text");
        cleanUrl.searchParams.delete("transcript");
        window.history.replaceState(
          {},
          "",
          cleanUrl.pathname + (cleanUrl.search ? cleanUrl.search : "") +
            cleanUrl.hash,
        );
      }
    } catch {
      // Ignore URL parsing errors
    }
  }, []);

  async function requestWakeLock() {
    if (wakeLockRef.current || !("wakeLock" in navigator)) return;
    if (document.visibilityState !== "visible") return;
    try {
      wakeLockRef.current = await navigator.wakeLock.request("screen");
      wakeLockRef.current?.addEventListener("release", () => {
        wakeLockRef.current = null;
      });
    } catch {
      // Screen may sleep; recording continues.
    }
  }

  function releaseWakeLock() {
    wakeLockRef.current?.release().catch(() => {});
    wakeLockRef.current = null;
  }

  // Re-arm wake lock when returning to this tab during a long call recording.
  useEffect(() => {
    const onVisible = () => {
      if (isRecording.value) void requestWakeLock();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  // Clean up Porch audio streams, sockets, and wake lock on unmount.
  useEffect(() => {
    return () => {
      deepgramClientRef.current?.disconnect();
      deepgramClientRef.current = null;
      cleanup();
    };
  }, []);

  async function startRecording() {
    if (deepgramClientRef.current) {
      deepgramClientRef.current.disconnect();
      deepgramClientRef.current = null;
    }
    void cancelLiveStreamHandoff(true);
    cleanup();

    const selectedMode = captureModeSignal.value;

    try {
      // Acquire capture stream FIRST while the user click gesture is live so
      // getDisplayMedia() is never blocked by an expired transient activation.
      const capture = await acquireAudioCapture({
        mode: selectedMode,
        audioConstraints: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        onSystemAudioEnded: () => {
          activeSystemAudio.value = false;
          showToast(i18n.systemAudioEnded, "info", 5000);
        },
        onMicReconnected: () => {
          showToast("Mic reconnected — recording kept going.", "info", 3500);
        },
        onMicLost: () => {
          showToast(
            "Your microphone disconnected — check your audio input.",
            "warning",
            5000,
          );
        },
      });
      const stream = capture.stream;
      captureCleanupRef.current = capture.cleanup;
      activeSystemAudio.value = capture.hasSystemAudio;

      if (selectedMode === "mic+system" && !capture.hasMicAudio) {
        showToast(
          "Couldn't grab your mic — recording computer audio only.",
          "warning",
          5000,
        );
      }

      const mimeTypes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/ogg",
        "audio/mp4",
        "",
      ];
      let chosenMime = "";
      for (const mimeType of mimeTypes) {
        if (!mimeType || MediaRecorder.isTypeSupported(mimeType)) {
          chosenMime = mimeType;
          break;
        }
      }

      // Initialize Deepgram live streaming client unless Strict Local Audio
      // (On-Device Whisper) mode is active.
      liveTranscript.value = "";
      liveInterim.value = "";
      isLiveConnected.value = false;

      let liveClient: DeepgramLiveClient | null = null;
      if (!localWhisperSignal.value) {
        liveClient = createDeepgramLiveClient(expectedSpeakersSignal.value);
        deepgramClientRef.current = liveClient;

        const unsubTranscript = liveClient.state.transcript.subscribe((val) => {
          liveTranscript.value = val;
        });
        const unsubInterim = liveClient.state.interim.subscribe((val) => {
          liveInterim.value = val;
        });
        const unsubConnected = liveClient.state.connected.subscribe((val) => {
          isLiveConnected.value = val;
        });
        unsubsRef.current = [unsubTranscript, unsubInterim, unsubConnected];

        liveClient.connect().catch((err) => {
          console.warn("Live transcription fallback to batch:", err);
        });
      }

      let mediaRecorder: MediaRecorder;
      try {
        mediaRecorder = new MediaRecorder(stream, {
          ...(chosenMime ? { mimeType: chosenMime } : {}),
          audioBitsPerSecond: 40_000,
        });
      } catch {
        mediaRecorder = new MediaRecorder(
          stream,
          chosenMime ? { mimeType: chosenMime } : undefined,
        );
      }
      journalRef.current = startJournal(mediaRecorder);
      audioChunksRef.current = [];

      mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
          liveClient?.send(event.data);
        }
      };

      try {
        if (
          audioContextRef.current && audioContextRef.current.state !== "closed"
        ) {
          audioContextRef.current.close();
        }
        const audioContext = new AudioContext();
        const source = audioContext.createMediaStreamSource(stream);
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);

        audioContextRef.current = audioContext;
        analyserRef.current = analyser;
      } catch (error) {
        console.warn("Failed to initialize Web Audio API:", error);
      }

      // Stream chunks every 250ms for snappy live display
      mediaRecorder.start(250);
      mediaRecorderRef.current = mediaRecorder;
      streamRef.current = stream;
      recordingStartedAtRef.current = Date.now();
      isRecording.value = true;
      recordingTime.value = 0;
      showTimeWarning.value = false;
      void requestWakeLock();

      recordingTimerRef.current = setInterval(() => {
        recordingTime.value = Math.floor(
          (Date.now() - recordingStartedAtRef.current) / 1000,
        );

        if (timeRemaining.value <= WARNING_TIME && !showTimeWarning.value) {
          showTimeWarning.value = true;
        }

        if (recordingTime.value >= MAX_RECORDING_TIME) {
          stopRecording();
        }
      }, 1000) as unknown as number;
    } catch (error) {
      cleanup();
      if (error instanceof CaptureCancelledError) {
        return;
      }
      if (error instanceof SystemAudioMissingError) {
        showToast(error.message, "warning", 7000);
        return;
      }
      console.error("Error starting recording:", error);
      showToast(describeMicError(error), "error");
    }
  }

  function stopRecording() {
    if (!mediaRecorderRef.current) return;

    const hadSystemAudio = activeSystemAudio.value;

    return new Promise<void>((resolve) => {
      const mediaRecorder = mediaRecorderRef.current!;
      mediaRecorderRef.current = null;

      mediaRecorder.onstop = async () => {
        let finalLiveText = "";
        const client = deepgramClientRef.current;
        const wasConnected = isLiveConnected.value;
        const wasHibernated = client ? client.state.hibernated.value : false;
        const hadError = client ? client.state.error.value !== null : false;

        if (client) {
          try {
            if (!wasHibernated) {
              finalLiveText = await client.finish(1500);
            }
          } catch (e) {
            console.warn("Error finalizing live stream:", e);
          } finally {
            client.disconnect();
            if (deepgramClientRef.current === client) {
              deepgramClientRef.current = null;
            }
          }
        }

        const audioBlob = new Blob(audioChunksRef.current, {
          type: mediaRecorder.mimeType || "audio/webm",
        });
        if (journalRef.current) {
          linkPendingJournal(audioBlob, journalRef.current.takeId);
        }

        // If we captured live transcript words AND client stayed awake & healthy throughout, process directly via text for instant mapping!
        // If socket hibernated on silence, dropped mid-way, or errored, settle the full MediaRecorder blob via Groq/Deepgram cascade so zero words are lost.
        if (
          wasConnected && !wasHibernated && !hadError && finalLiveText &&
          finalLiveText.trim().length > 0
        ) {
          await processLiveTranscript(finalLiveText.trim(), audioBlob);
        } else if (audioBlob.size > 0) {
          await processRecordedAudio(audioBlob, hadSystemAudio);
        } else {
          journalRef.current?.discard();
          showToast(i18n.noSpeechWarning, "warning");
        }
        resolve();
      };

      mediaRecorder.stop();
      cleanup();
    });
  }

  function cancelRecording() {
    if (deepgramClientRef.current) {
      deepgramClientRef.current.disconnect();
      deepgramClientRef.current = null;
    }
    liveTranscript.value = "";
    liveInterim.value = "";
    isLiveConnected.value = false;
    audioChunksRef.current = [];
    journalRef.current?.discard();
    cleanup();
    showToast(i18n.cancelledToast, "info");
  }

  function cleanup() {
    isRecording.value = false;
    activeSystemAudio.value = false;
    releaseWakeLock();
    if (mediaRecorderRef.current) {
      mediaRecorderRef.current.onstop = null;
      if (mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
      mediaRecorderRef.current = null;
    }
    if (captureCleanupRef.current) {
      captureCleanupRef.current();
      captureCleanupRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (audioContextRef.current && audioContextRef.current.state !== "closed") {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    analyserRef.current = null;
    unsubsRef.current.forEach((fn) => fn());
    unsubsRef.current = [];
  }

  function handleRollDemo() {
    if (isRollingDemo.value || isProcessing.value) return;
    isRollingDemo.value = true;
    soundBloom();
    const demo = getRandomDemo();
    saveConversation(demo);
    setTimeout(() => {
      openStoredConversation(demo.conversation.id, {
        resetOptionalModules: true,
      });
      isRollingDemo.value = false;
      showToast(`Rolled: ${demo.conversation.title}`);
    }, 1200);
  }

  async function processLiveTranscript(text: string, audioBlob?: Blob) {
    if (isProcessing.value) return;
    isProcessing.value = true;
    if (audioBlob) pendingAudio.value = audioBlob;

    try {
      await ensureApiSession();
      const result = await enqueueApiRequest(async ({ signal }) => {
        const response = await fetch("/api/process", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
          signal,
        });

        if (!response.ok) {
          const error = await response.json();
          console.error("❌ API error:", error);
          throw new Error(error.error || "Processing failed");
        }

        return response.json();
      });

      const flowResult = coerceFlowResult(result);
      if (!flowResult) {
        throw new Error("Server returned an unexpected response — try again.");
      }

      // If no speech/topics came out of the text
      if (!flowResult.transcript?.text && flowResult.nodes.length === 0) {
        showToast(i18n.noSpeechWarning, "warning");
        letGoOfPendingAudio();
        return;
      }

      resetModules();
      conversationData.value = flowResult;
      letGoOfPendingAudio();
      liveTranscript.value = "";
      liveInterim.value = "";

      if (flowResult.warnings.length) {
        for (const warning of flowResult.warnings) {
          showToast(warning, "warning");
        }
      }
      soundBloom();
      showToast(
        i18n.mappedSuccess(
          flowResult.actionItems.length,
          flowResult.nodes.length,
        ),
        "success",
      );
    } catch (error) {
      console.error("❌ Error processing live transcript:", error);
      showPendingAudioFailure(error, i18n.processFailed);
    } finally {
      isProcessing.value = false;
    }
  }

  async function processRecordedAudio(audioBlob: Blob, diarize = false) {
    if (isProcessing.value) return; // guard double-submit
    isProcessing.value = true;
    pendingAudio.value = audioBlob;

    try {
      await ensureApiSession();
      const result = await enqueueApiRequest(async ({ signal }) => {
        if (localWhisperSignal.value) {
          showToast("Transcribing locally with On-Device Whisper…", "info");
          const localText = await transcribeWithOfflineWhisper(audioBlob);
          if (!localText.trim()) {
            throw new Error(i18n.noSpeechWarning);
          }
          const localRes = await fetch("/api/process", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: localText }),
            signal,
          });
          if (!localRes.ok) {
            const err = await localRes.json();
            throw new Error(err.error || "Processing failed");
          }
          return localRes.json();
        }

        const ext = audioBlob.type.includes("mp4")
          ? "m4a"
          : audioBlob.type.includes("ogg")
          ? "ogg"
          : "webm";
        const formData = new FormData();
        formData.append("audio", audioBlob, `recording.${ext}`);
        const speakerCount = expectedSpeakersSignal.value;
        formData.append("speakerCount", speakerCount);
        if (shouldPreferDiarization(diarize, speakerCount)) {
          formData.append("diarize", "1");
        }

        const response = await fetch("/api/process", {
          method: "POST",
          body: formData,
          signal,
        });

        if (!response.ok) {
          const error = await response.json().catch(() => ({}));
          const canRescueWithLocalWhisper =
            (response.status === 429 && Boolean(error.use_local_whisper)) ||
            (response.status >= 500 && (await hasCachedOfflineWhisper()));
          if (canRescueWithLocalWhisper) {
            showToast(
              response.status === 429
                ? "Cloud audio allowance reached — finishing take on-device…"
                : "Cloud speech busy — rescuing take on-device…",
              "info",
            );
            const localText = await transcribeWithOfflineWhisper(audioBlob);
            if (!localText.trim()) {
              throw new Error(i18n.noSpeechWarning);
            }
            const fallbackRes = await fetch("/api/process", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ text: localText }),
              signal,
            });
            if (!fallbackRes.ok) {
              const fallbackErr = await fallbackRes.json().catch(() => ({}));
              throw new Error(fallbackErr.error || "Processing failed");
            }
            return fallbackRes.json();
          }
          console.error("❌ API error:", error);
          throw new Error(error.error || "Processing failed");
        }

        return response.json();
      });

      const flowResult = coerceFlowResult(result);
      if (!flowResult) {
        throw new Error("Server returned an unexpected response — try again.");
      }

      // Check if it was empty / silence
      if (!flowResult.transcript?.text && flowResult.nodes.length === 0) {
        showToast(i18n.noSpeechWarning, "warning");
        letGoOfPendingAudio();
        return;
      }

      resetModules();
      conversationData.value = flowResult;
      letGoOfPendingAudio(); // it landed — the net can let go
      if (flowResult.warnings.length) {
        for (const warning of flowResult.warnings) {
          showToast(warning, "warning");
        }
      }
      soundBloom();
      showToast(
        i18n.mappedSuccess(
          flowResult.actionItems.length,
          flowResult.nodes.length,
        ),
        "success",
      );
    } catch (error) {
      console.error("❌ Error processing audio:", error);
      showPendingAudioFailure(error, i18n.processFailed);
    } finally {
      isProcessing.value = false;
    }
  }

  async function handleTextSubmit() {
    if (!hasText.value || isProcessing.value) return;

    isProcessing.value = true;

    try {
      await ensureApiSession();
      const result = await enqueueApiRequest(async ({ signal }) => {
        const response = await fetch("/api/process", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: textInput.value }),
          signal,
        });

        if (!response.ok) {
          const error = await response.json();
          console.error("❌ API error:", error);
          throw new Error(error.error || "Processing failed");
        }

        return response.json();
      });
      const flowResult = coerceFlowResult(result);
      if (!flowResult) {
        throw new Error("Server returned an unexpected response — try again.");
      }
      resetModules();
      conversationData.value = flowResult;
      if (flowResult.warnings.length) {
        for (const warning of flowResult.warnings) {
          showToast(warning, "warning");
        }
      }
      soundBloom();
      textInput.value = "";
      showToast(
        i18n.mappedSuccess(
          flowResult.actionItems.length,
          flowResult.nodes.length,
        ),
        "success",
      );
    } catch (error) {
      console.error("❌ Error processing text:", error);
      showErrorToast(error, i18n.processFailed);
    } finally {
      isProcessing.value = false;
    }
  }

  const TEXT_FILE = /\.(txt|md|markdown|srt|vtt)$/i;

  const stageFile = (file: File) => {
    isDragActive.value = false;
    if (file.type === "application/pdf") {
      showToast(i18n.pdfWarning, "warning");
      return;
    }
    if (file.type.startsWith("text/") || TEXT_FILE.test(file.name)) {
      file.text().then((content) => {
        textInput.value = content;
        selectedFile.value = null;
      });
      return;
    }
    if (!file.type.startsWith("audio/")) {
      showToast(i18n.unsupportedFile, "warning");
      return;
    }
    selectedFile.value = file;
    textInput.value = "";
  };

  const handleAudioUpload = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    stageFile(file);
    input.value = "";
  };

  async function processAudioFile(file: File) {
    if (isProcessing.value) return; // guard double-submit
    isProcessing.value = true;

    try {
      const formData = new FormData();
      formData.append("audio", file);
      const speakerCount = expectedSpeakersSignal.value;
      formData.append("speakerCount", speakerCount);
      if (shouldPreferDiarization(false, speakerCount)) {
        formData.append("diarize", "1");
      }

      await ensureApiSession();
      const result = await enqueueApiRequest(async ({ signal }) => {
        const response = await fetch("/api/process", {
          method: "POST",
          body: formData,
          signal,
        });

        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.error || "Processing failed");
        }

        return response.json();
      });
      const flowResult = coerceFlowResult(result);
      if (!flowResult) {
        throw new Error("Server returned an unexpected response — try again.");
      }

      if (!flowResult.transcript?.text && flowResult.nodes.length === 0) {
        showToast(i18n.noSpeechInFile, "warning");
        return;
      }

      resetModules();
      conversationData.value = flowResult;
      if (flowResult.warnings.length) {
        for (const warning of flowResult.warnings) {
          showToast(warning, "warning");
        }
      }
      soundBloom();
      lastUploadName.value = file.name;
      showToast(
        i18n.mappedSuccess(
          flowResult.actionItems.length,
          flowResult.nodes.length,
        ),
        "success",
      );
    } catch (error) {
      console.error("❌ Error processing audio:", error);
      showErrorToast(error, i18n.processFailed);
    } finally {
      isProcessing.value = false;
      selectedFile.value = null;
    }
  }

  const handlePrimaryAction = async () => {
    if (isRecording.value) {
      await stopRecording();
      return;
    }

    if (hasText.value) {
      await handleTextSubmit();
      return;
    }

    if (selectedFile.value) {
      await processAudioFile(selectedFile.value);
      return;
    }

    if (pendingAudio.value) {
      await processRecordedAudio(pendingAudio.value);
      return;
    }

    if (!isProcessing.value) {
      await startRecording();
    }
  };

  const handleDragOver = (event: DragEvent) => {
    event.preventDefault();
    isDragActive.value = true;
  };

  const handleDragLeave = (event: DragEvent) => {
    event.preventDefault();
    if (
      !(event.currentTarget as HTMLElement).contains(
        event.relatedTarget as Node,
      )
    ) {
      isDragActive.value = false;
    }
  };

  const handleDrop = (event: DragEvent) => {
    event.preventDefault();
    isDragActive.value = false;
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      stageFile(file);
    }
  };

  const clearSelectedFile = () => {
    selectedFile.value = null;
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  return (
    <div class="mapper-input-lab">
      <section
        class="mapper-capture-block"
        aria-label="Conversation input"
      >
        {
          /* The mic comes FIRST — hit record and go — level with the hero's
            two subtitle lines (passed in as children), with the paste tray
            under both as the other door. Still ONE morphing button (Map it /
            Map audio / Try that again). */
        }
        <div class="mapper-capture-actions">
          {children && <div class="mapper-hero-lede">{children}</div>}
          <div class="mapper-capture-controls">
            {isRecording.value
              ? (
                // Stop lands exactly where Start was (same slab, same spot),
                // with a quiet Cancel tucked under it — the row never reflows
                // when a take starts.
                <div class="mapper-record-actions-row">
                  <button
                    class="mapper-slab-button mapper-slab-button--record"
                    disabled={primaryDisabled.value}
                    onClick={handlePrimaryAction}
                  >
                    <i
                      class="fa fa-check"
                      aria-hidden="true"
                      style={{ marginRight: "0.45rem" }}
                    >
                    </i>
                    {i18n.btnStopAndMap}
                  </button>
                  <button
                    type="button"
                    class="mapper-cancel-btn"
                    onClick={cancelRecording}
                  >
                    {i18n.btnCancel}
                  </button>
                </div>
              )
              : (
                <>
                  <button
                    class="mapper-slab-button mapper-slab-button--record"
                    disabled={primaryDisabled.value}
                    onClick={handlePrimaryAction}
                  >
                    {primaryLabel.value === i18n.btnStartRecording && (
                      <i
                        class="fa fa-microphone"
                        aria-hidden="true"
                        style={{ marginRight: "0.5rem" }}
                      >
                      </i>
                    )}
                    {primaryLabel.value}
                  </button>

                  {lastUploadName.value && !selectedFile.value &&
                    !hasText.value && (
                    <span class="mapper-block-meta">
                      {i18n.lastUpload} {lastUploadName.value}
                    </span>
                  )}
                </>
              )}
          </div>
        </div>

        {!isRecording.value && (
          <div class="porch-setup-bar" aria-label="Capture setup">
            {canCaptureSystemAudio && (
              <div
                class="capture-source-toggle"
                role="group"
                aria-label="Audio source"
              >
                <button
                  type="button"
                  class={`capture-source-toggle__btn${
                    captureModeSignal.value === "mic" ? " is-active" : ""
                  }`}
                  aria-pressed={captureModeSignal.value === "mic"}
                  onClick={() => setCaptureMode("mic")}
                  data-tip={i18n.sourceMicTip}
                >
                  <i class="fa fa-microphone" aria-hidden="true"></i>
                  <span>{i18n.sourceMic}</span>
                </button>
                <button
                  type="button"
                  class={`capture-source-toggle__btn${
                    captureModeSignal.value === "mic+system" ? " is-active" : ""
                  }`}
                  aria-pressed={captureModeSignal.value === "mic+system"}
                  onClick={() =>
                    setCaptureMode("mic+system")}
                  data-tip={i18n.sourceMicAndComputerTip}
                >
                  <i class="fa fa-display" aria-hidden="true"></i>
                  <span>{i18n.sourceMicAndComputer}</span>
                </button>
              </div>
            )}

            <div class="porch-speakers-group">
              <span class="porch-speakers-label">
                <i class="fa fa-users" aria-hidden="true"></i>
                <span>{i18n.speakersLabel}</span>
              </span>
              <div
                class="capture-source-toggle porch-speakers-toggle"
                role="group"
                aria-label={i18n.speakersAria}
              >
                {(
                  [
                    { id: "auto", label: i18n.speakersAuto },
                    { id: "1", label: "1" },
                    { id: "2", label: "2" },
                    { id: "3", label: "3" },
                    { id: "4+", label: "4+" },
                  ] as Array<{ id: ExpectedSpeakers; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    class={`capture-source-toggle__btn porch-speakers-toggle__btn${
                      expectedSpeakersSignal.value === opt.id
                        ? " is-active"
                        : ""
                    }`}
                    aria-pressed={expectedSpeakersSignal.value === opt.id}
                    onClick={() => setExpectedSpeakers(opt.id)}
                    data-tip={opt.id === "auto"
                      ? i18n.speakersAutoTip
                      : opt.id === "1"
                      ? i18n.speakersSoloTip
                      : i18n.speakersMultiTip(opt.id)}
                    data-tip-align={opt.id === "4+" ? "right" : undefined}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        <div
          data-dropzone
          class={`mapper-unified-input${isDragActive.value ? " is-drop" : ""}${
            selectedFile.value ? " has-file" : ""
          }${isRecording.value ? " is-recording" : ""}`}
          onDragOver={isRecording.value ? undefined : handleDragOver}
          onDragEnter={isRecording.value ? undefined : handleDragOver}
          onDragLeave={isRecording.value ? undefined : handleDragLeave}
          onDrop={isRecording.value ? undefined : handleDrop}
          onClick={() => !isRecording.value && textAreaRef.current?.focus()}
        >
          {isRecording.value
            ? (
              <div class="mapper-record-visual" aria-live="polite">
                <div class="mapper-record-header">
                  <div class="mapper-record-status-group">
                    <span class="mapper-record-dot" aria-hidden="true"></span>
                    <span class="mapper-record-label">
                      {isLiveConnected.value
                        ? i18n.listeningLive
                        : i18n.listening}
                    </span>
                    <span class="mapper-record-timer">
                      {formatTime(recordingTime.value)}
                    </span>
                    {activeSystemAudio.value && (
                      <span
                        class="mapper-live-pill soft-kicker-pill"
                        title={i18n.sourceMicAndComputerTip}
                      >
                        <i
                          class="fa fa-display"
                          aria-hidden="true"
                          style={{ marginRight: "0.3rem" }}
                        >
                        </i>
                        {i18n.systemAudioPill}
                      </span>
                    )}
                    {expectedSpeakersSignal.value !== "auto" && (
                      <span
                        class="mapper-live-pill soft-kicker-pill"
                        title={i18n.speakersAria}
                      >
                        <i
                          class="fa fa-users"
                          aria-hidden="true"
                          style={{ marginRight: "0.3rem" }}
                        >
                        </i>
                        {expectedSpeakersSignal.value === "1"
                          ? i18n.speakersSoloBadge
                          : `${expectedSpeakersSignal.value} ${i18n.speakersUnit}`}
                      </span>
                    )}
                    {isLiveConnected.value && (
                      <span
                        class="mapper-live-pill soft-kicker-pill soft-kicker-pill--live"
                        title="Live text stream active"
                      >
                        {i18n.livePill}
                      </span>
                    )}
                  </div>
                  <div class="mapper-record-mini-viz">
                    <AudioVisualizer
                      analyser={analyserRef.current}
                      height="24px"
                    />
                  </div>
                </div>

                <div class="mapper-live-stream-box" ref={streamBoxRef}>
                  {liveTranscript.value || liveInterim.value
                    ? (
                      <div>
                        <span class="mapper-live-final">
                          {liveTranscript.value}
                        </span>
                        {liveInterim.value && (
                          <span class="mapper-live-interim">
                            {liveTranscript.value ? " " : ""}
                            {liveInterim.value}
                          </span>
                        )}
                        <span
                          class="mapper-live-cursor"
                          aria-hidden="true"
                        >
                        </span>
                      </div>
                    )
                    : (
                      <div class="mapper-live-empty-prompt">
                        <i
                          class="fa fa-microphone mapper-live-empty-icon"
                          aria-hidden="true"
                        >
                        </i>
                        <span>
                          {i18n.livePrompt}
                        </span>
                      </div>
                    )}
                </div>

                {showTimeWarning.value && (
                  <p class="mapper-record-warning">
                    {i18n.timeWarning}
                  </p>
                )}
              </div>
            )
            : (
              <>
                <textarea
                  ref={textAreaRef}
                  class="mapper-textarea w-full resize-none"
                  rows={3}
                  placeholder={i18n.dropPrompt}
                  aria-label="Conversation content or transcription input"
                  value={textInput.value}
                  onInput={(e) => {
                    textInput.value = (e.target as HTMLTextAreaElement).value;
                    if (selectedFile.value) {
                      selectedFile.value = null;
                    }
                  }}
                  onKeyDown={(e) => {
                    if (
                      (e.ctrlKey || e.metaKey) && e.key === "Enter" &&
                      hasText.value
                    ) {
                      e.preventDefault();
                      handleTextSubmit();
                    }
                  }}
                  onFocus={() => isDragActive.value = false}
                />

                {selectedFile.value && (
                  <div class="mapper-input-hint" role="status">
                    <div class="mapper-file-chip">
                      <span>{selectedFile.value.name}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${selectedFile.value.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          clearSelectedFile();
                        }}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  class="mapper-clip-btn"
                  aria-label="Add a file"
                  onClick={(event) => {
                    event.stopPropagation();
                    fileInputRef.current?.click();
                  }}
                >
                  <span aria-hidden="true">+</span>
                  <span>{i18n.addFile}</span>
                </button>

                {!selectedFile.value && !hasText.value && (
                  <button
                    type="button"
                    class="mapper-sample-take-btn"
                    onClick={(event) => {
                      event.stopPropagation();
                      handleRollDemo();
                    }}
                    disabled={primaryDisabled.value || isRollingDemo.value}
                    title="Roll a random pop-culture board: Terminator 2, Sailor Moon, Evil Wizard, or Dusty Gulch"
                  >
                    <i
                      class="fa fa-dice-five sample-icon"
                      aria-hidden="true"
                    >
                    </i>
                    <span>or roll a sample take</span>
                  </button>
                )}
              </>
            )}
        </div>
      </section>

      <input
        type="file"
        accept="audio/*,.txt,.md,.markdown,.srt,.vtt,text/plain,text/markdown"
        ref={fileInputRef}
        onChange={handleAudioUpload}
        style={{ display: "none" }}
      />

      <TactileLoader
        isOpen={isProcessing.value || isRollingDemo.value}
        demoMode={isRollingDemo.value}
      />
    </div>
  );
}

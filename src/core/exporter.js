const WEBM_MIME_CANDIDATES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
];

function triggerDownload(url, filename) {
  if (typeof globalThis.document?.createElement !== "function") return;
  const link = globalThis.document.createElement("a");
  link.href = url;
  link.download = filename;
  globalThis.document.body?.appendChild?.(link);
  link.click?.();
  link.remove?.();
}

function pickSupportedWebmMimeType(MediaRecorderCtor) {
  if (typeof MediaRecorderCtor?.isTypeSupported !== "function") {
    return "";
  }
  return WEBM_MIME_CANDIDATES.find((mime) => MediaRecorderCtor.isTypeSupported(mime)) || "";
}

/**
 * Export a canvas snapshot as a PNG file download.
 */
export function exportCanvasPng(canvas, filename = "avatar.png") {
  if (!canvas || typeof canvas.toBlob !== "function") {
    return Promise.reject(new Error("无法导出 PNG：缺少有效的画布对象。"));
  }
  if (typeof globalThis.URL?.createObjectURL !== "function") {
    return Promise.reject(new Error("无法导出 PNG：当前环境不支持 URL.createObjectURL。"));
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("导出 PNG 失败：未能生成图片数据。"));
        return;
      }
      const url = globalThis.URL.createObjectURL(blob);
      triggerDownload(url, filename);
      if (typeof globalThis.URL?.revokeObjectURL === "function") {
        const timer = setTimeout(() => {
          globalThis.URL.revokeObjectURL(url);
        }, 1000);
        timer?.unref?.();
      }
      resolve(blob);
    }, "image/png");
  });
}

/**
 * Record a canvas stream loop as WebM and trigger browser download.
 */
export function recordCanvasLoop({
  canvas,
  durationMs = 2000,
  fps = 30,
  filename = "avatar.webm",
  audioStream = null,
} = {}) {
  if (!canvas || typeof canvas.captureStream !== "function") {
    return Promise.reject(
      new Error("当前环境不支持画布录制：缺少 canvas.captureStream。")
    );
  }

  const MediaRecorderCtor = globalThis.MediaRecorder;
  if (typeof MediaRecorderCtor !== "function") {
    return Promise.reject(
      new Error("当前浏览器不支持视频录制：缺少 MediaRecorder。")
    );
  }
  if (typeof globalThis.URL?.createObjectURL !== "function") {
    return Promise.reject(
      new Error("无法录制视频：当前环境不支持 URL.createObjectURL。")
    );
  }

  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const safeDurationMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 2000;

  return new Promise((resolve, reject) => {
    let canvasStream = null;
    let stopTimer = null;
    let settled = false;

    const cleanupCanvasTracks = () => {
      if (typeof canvasStream?.getTracks === "function") {
        for (const track of canvasStream.getTracks()) {
          track?.stop?.();
        }
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (stopTimer !== null) clearTimeout(stopTimer);
      cleanupCanvasTracks();
      reject(err);
    };

    try {
      canvasStream = canvas.captureStream(safeFps);

      let recordStream = canvasStream;
      if (
        audioStream &&
        typeof audioStream.getAudioTracks === "function" &&
        typeof globalThis.MediaStream === "function"
      ) {
        const videoTracks =
          typeof canvasStream.getVideoTracks === "function"
            ? canvasStream.getVideoTracks()
            : [];
        const audioTracks = audioStream.getAudioTracks();
        recordStream = new globalThis.MediaStream([...videoTracks, ...audioTracks]);
      }

      const preferredMime = pickSupportedWebmMimeType(MediaRecorderCtor);
      const recorder = preferredMime
        ? new MediaRecorderCtor(recordStream, { mimeType: preferredMime })
        : new MediaRecorderCtor(recordStream);

      const chunks = [];

      recorder.ondataavailable = (event) => {
        if (event?.data && event.data.size > 0) {
          chunks.push(event.data);
        }
      };

      recorder.onerror = (event) => {
        const reason = event?.error?.message || "未知录制错误";
        fail(new Error(`视频录制失败：${reason}`));
      };

      recorder.onstop = () => {
        if (settled) return;
        settled = true;
        if (stopTimer !== null) clearTimeout(stopTimer);
        cleanupCanvasTracks();
        try {
          if (typeof globalThis.URL?.createObjectURL !== "function") {
            reject(new Error("无法录制视频：当前环境不支持 URL.createObjectURL。"));
            return;
          }
          const mimeType = recorder.mimeType || preferredMime || "video/webm";
          const blob = new Blob(chunks, { type: mimeType });
          const url = globalThis.URL.createObjectURL(blob);
          triggerDownload(url, filename);
          resolve({ blob, url, mimeType });
        } catch (err) {
          reject(err);
        }
      };

      recorder.start();
      stopTimer = setTimeout(() => {
        if (recorder.state !== "inactive") {
          recorder.stop();
        }
      }, safeDurationMs);
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

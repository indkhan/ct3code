import { getDocument, GlobalWorkerOptions, PDFWorker } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import fallbackUrl from "pdfjs-dist/wasm/openjpeg_nowasm_fallback.js?url";
import { base64Bytes } from "../../lib/base64";

GlobalWorkerOptions.workerSrc = workerUrl;

const standardFonts = import.meta.glob<string>(
  "../../../node_modules/pdfjs-dist/standard_fonts/*",
  { query: "?url", import: "default", eager: true },
);
const cMaps = import.meta.glob<string>("../../../node_modules/pdfjs-dist/cmaps/*.bcmap", {
  query: "?url",
  import: "default",
  eager: true,
});
const wasm = import.meta.glob<string>("../../../node_modules/pdfjs-dist/wasm/*.{wasm,js}", {
  query: "?url",
  import: "default",
  eager: true,
});

export async function readPdfBinaryAsset(
  url: string,
  directory: string,
): Promise<Uint8Array<ArrayBuffer>> {
  if (/^data:/i.test(url)) {
    // Vite inlines small pdf.js assets as data URLs; desktop connect-src omits `data:`, so fetch() fails.
    const match = /^data:[^,]*;base64,/i.exec(url);
    if (!match) throw new Error(`PDF ${directory} asset unavailable.`);
    try {
      return base64Bytes(url.slice(match[0].length));
    } catch (cause) {
      throw new Error(`PDF ${directory} asset unavailable.`, { cause });
    }
  }
  const response = await fetch(url);
  if (!response.ok || response.headers.get("content-type")?.startsWith("text/html"))
    throw new Error(`PDF ${directory} asset unavailable.`);
  return new Uint8Array(await response.arrayBuffer());
}

export class BinaryDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const assets = kind === "cMapUrl" ? cMaps : kind === "wasmUrl" ? wasm : standardFonts;
    const directory = kind === "cMapUrl" ? "cmaps" : kind === "wasmUrl" ? "wasm" : "standard_fonts";
    const url = assets[`../../../node_modules/pdfjs-dist/${directory}/${filename}`];
    if (!url) throw new Error(`Unsupported PDF ${directory} asset.`);
    return readPdfBinaryAsset(url, directory);
  }
}

// Without a shared worker, pdf.js starts a worker and recompiles its 1.3 MB script for every document.
const PDF_WORKER_IDLE_TTL_MS = 45_000;
let worker: PDFWorker | undefined;
let activeTasks = 0;
let idleShutdownTimer: ReturnType<typeof setTimeout> | undefined;

function clearIdleShutdownTimer() {
  if (idleShutdownTimer !== undefined) {
    clearTimeout(idleShutdownTimer);
    idleShutdownTimer = undefined;
  }
}

function releasePdfWorkerTask() {
  activeTasks = Math.max(0, activeTasks - 1);
  if (activeTasks > 0 || worker === undefined || idleShutdownTimer !== undefined) return;
  idleShutdownTimer = setTimeout(() => {
    idleShutdownTimer = undefined;
    if (activeTasks > 0 || worker === undefined) return;
    const stale = worker;
    worker = undefined;
    void stale.destroy();
  }, PDF_WORKER_IDLE_TTL_MS);
}

export function openPdf(bytes: ArrayBuffer) {
  clearIdleShutdownTimer();
  worker ??= new PDFWorker();
  activeTasks += 1;
  const task = getDocument({
    worker,
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    useWorkerFetch: false,
    BinaryDataFactory,
    // PDF.js imports JavaScript decoders directly, bypassing BinaryDataFactory.
    wasmUrl: new URL(".", new URL(fallbackUrl, window.location.href)).href,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
    useWasm: true,
  });
  let released = false;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    releasePdfWorkerTask();
  };
  const originalDestroy = task.destroy.bind(task);
  task.destroy = () => {
    releaseOnce();
    return originalDestroy();
  };
  void task.promise.catch(releaseOnce);
  return task;
}

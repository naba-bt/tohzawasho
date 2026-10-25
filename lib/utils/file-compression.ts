// lib/utils/file-compression.ts
"use client";

import { autoCompressImage } from "./image-compression";

/**
 * Compress a file before upload
 * - For images: uses image compression
 * - For PDFs: converts to compressed JPEG image
 */
export async function compressFileForUpload(
  file: File,
  type: "business-license" | "profile-image" | "menu-image"
): Promise<File> {
  // Check if it's an image
  if (file.type.startsWith("image/")) {
    // Different compression settings based on use case
    const compressionOptions = getCompressionOptions(type);
    return autoCompressImage(file, compressionOptions);
  }

  // For PDFs (business licenses), convert to image if too large
  if (file.type === "application/pdf") {
    const fileSizeKB = file.size / 1024;

    // If PDF is already under 1MB, return it
    if (fileSizeKB < 950) {
      return file;
    }

    // PDF is too large, convert to compressed image
    return convertPdfToImage(file, type);
  }

  return file;
}

/**
 * Get compression options based on file type
 */
function getCompressionOptions(type: string) {
  switch (type) {
    case "business-license":
      // Business licenses must stay under 1MB
      return {
        maxSizeKB: 950, // Under 1MB to be safe
        maxWidth: 2000,
        maxHeight: 2800, // Allow taller images for documents
        quality: 0.8,
        format: "jpeg" as const,
      };

    case "profile-image":
      // Profile images (logos/cover photos) should be optimized
      return {
        maxSizeKB: 950, // Under 1MB
        maxWidth: 1600,
        maxHeight: 1600,
        quality: 0.8,
        format: "jpeg" as const,
      };

    case "menu-image":
      // Menu images should be smallest for fast loading
      return {
        maxSizeKB: 900, // Under 1MB
        maxWidth: 1600,
        maxHeight: 1600,
        quality: 0.8,
        format: "jpeg" as const,
      };

    default:
      return {
        maxSizeKB: 900,
        maxWidth: 1600,
        maxHeight: 1600,
        quality: 0.8,
        format: "jpeg" as const,
      };
  }
}

const PDFJS_SRC =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pdfJsPromise: Promise<any> | null = null;

/** Loads PDF.js from the CDN once, only when a large PDF has to be converted. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function loadPdfJs(): Promise<any> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const existing = (window as any).pdfjsLib;
  if (existing) return Promise.resolve(existing);

  if (!pdfJsPromise) {
    pdfJsPromise = new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = PDFJS_SRC;
      script.async = true;
      script.onload = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        resolve((window as any).pdfjsLib ?? null);
      };
      script.onerror = () => {
        pdfJsPromise = null; // allow a retry on the next upload
        resolve(null);
      };
      document.head.appendChild(script);
    });
  }
  return pdfJsPromise;
}

/**
 * Convert PDF to compressed image
 * This is necessary because large PDFs can't be easily compressed without libraries
 */
async function convertPdfToImage(file: File, type: string): Promise<File> {
  return new Promise((resolve, reject) => {
    const fileReader = new FileReader();

    fileReader.onload = async function () {
      try {
        const pdfData = new Uint8Array(this.result as ArrayBuffer);

        // Load PDF.js on demand (it is no longer loaded on every page)
        const pdfjsLib = await loadPdfJs();
        if (!pdfjsLib) {
          // If pdf.js could not be loaded, reject with helpful error
          const error = new Error(
            "PDF file is too large (over 1MB). Please upload a smaller PDF or convert it to an image (JPG/PNG) first."
          );
          reject(error);
          return;
        }

        // Load the PDF
        const loadingTask = pdfjsLib.getDocument({ data: pdfData });
        const pdf = await loadingTask.promise;

        // Get the first page
        const page = await pdf.getPage(1);

        // Calculate scale for good quality but reasonable size
        const viewport = page.getViewport({ scale: 2.0 });

        // Create canvas
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d");
        canvas.height = viewport.height;
        canvas.width = viewport.width;

        // Render PDF page to canvas
        await page.render({
          canvasContext: context,
          viewport: viewport,
        }).promise;

        // Convert canvas to blob with compression
        const options = getCompressionOptions(type);
        let quality = options.quality;
        let attempts = 0;
        const maxAttempts = 10;

        const tryCompress = () => {
          canvas.toBlob(
            async (blob) => {
              if (!blob) {
                reject(new Error("Failed to convert PDF to image"));
                return;
              }

              const compressedSizeKB = blob.size / 1024;

              // If size is acceptable or we've tried too many times
              if (
                compressedSizeKB <= options.maxSizeKB ||
                attempts >= maxAttempts
              ) {
                const compressedFile = new File(
                  [blob],
                  file.name.replace(".pdf", "_compressed.jpg"),
                  {
                    type: "image/jpeg",
                    lastModified: Date.now(),
                  }
                );

                resolve(compressedFile);
                return;
              }

              // If still too large, reduce quality and try again
              attempts++;
              quality = Math.max(0.3, quality - 0.1);
              tryCompress();
            },
            "image/jpeg",
            quality
          );
        };

        tryCompress();
      } catch (error) {
        console.error("Error converting PDF to image:", error);
        reject(error);
      }
    };

    fileReader.onerror = () => {
      reject(new Error("Failed to read PDF file"));
    };

    fileReader.readAsArrayBuffer(file);
  });
}

/**
 * Check if a file needs compression
 */
export function needsFileCompression(
  file: File,
  type: "business-license" | "profile-image" | "menu-image"
): boolean {
  // PDFs need compression if over 950KB
  if (file.type === "application/pdf") {
    return file.size / 1024 > 950;
  }

  // Images need compression based on size thresholds
  const options = getCompressionOptions(type);
  return file.size / 1024 > options.maxSizeKB;
}

/**
 * Format file size for display
 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

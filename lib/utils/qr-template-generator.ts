// lib/utils/qr-template-generator.ts

export interface QRTemplateData {
  restaurantName: string;
  tableNumber: string;
  qrCodeDataUrl: string;
  menuUrl: string;
  logoUrl?: string;
  gstRate?: number;
  serviceChargeRate?: number;
}

export function generateQRCodeTemplate(data: QRTemplateData): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      // Create canvas
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");

      if (!ctx) {
        reject(new Error("Failed to get canvas context"));
        return;
      }

      // Set canvas dimensions — render at 2× for crisp print/download quality
      const SCALE = 2;
      const width = 600;
      const height = 780;
      canvas.width = width * SCALE;
      canvas.height = height * SCALE;
      ctx.scale(SCALE, SCALE);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      // Background with gradient
      const gradient = ctx.createLinearGradient(0, 0, 0, height);
      gradient.addColorStop(0, "#ffffff");
      gradient.addColorStop(1, "#f8fafc");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);

      // Restaurant name
      ctx.fillStyle = "#1e293b";
      ctx.font = "600 40px Arial, sans-serif";
      ctx.textAlign = "center";

      const restaurantText = data.restaurantName || "RESTAURANT";
      const maxWidth = width - 60;
      const words = restaurantText.split(" ");
      let line = "";
      let y = 80;

      for (let n = 0; n < words.length; n++) {
        const testLine = line + words[n] + " ";
        const testWidth = ctx.measureText(testLine).width;

        if (testWidth > maxWidth && n > 0) {
          ctx.fillText(line, width / 2, y);
          line = words[n] + " ";
          y += 40;
        } else {
          line = testLine;
        }
      }
      ctx.fillText(line, width / 2, y);

      // Table number (no "TABLE" header label)
      const tableY = y + 60;
      ctx.fillStyle = "#C78853";
      ctx.font = "bold 52px Arial, sans-serif";
      ctx.fillText(data.tableNumber, width / 2, tableY);

      // QR Code section
      const qrY = tableY + 30;
      const qrSize = 300;
      const qrX = (width - qrSize) / 2;

      // QR Code background with shadow effect
      ctx.shadowColor = "rgba(0, 0, 0, 0.1)";
      ctx.shadowBlur = 10;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 4;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(qrX - 10, qrY - 10, qrSize + 20, qrSize + 20);
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;

      // Load and draw QR code
      const qrImage = new Image();
      qrImage.onload = () => {
        ctx.drawImage(qrImage, qrX, qrY, qrSize, qrSize);

        const drawRest = () => {
          // Instructions text
          const instructionsY = qrY + qrSize + 50;
          ctx.fillStyle = "#1e293b";
          ctx.font = "bold 22px Arial, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("How to scan:", width / 2, instructionsY);

          ctx.fillStyle = "#475569";
          ctx.font = "18px Arial, sans-serif";
          ctx.fillText(
            "1. Open your phone's Camera app or QR code scanner app",
            width / 2,
            instructionsY + 35,
          );
          ctx.fillText(
            "2. Point camera at QR code",
            width / 2,
            instructionsY + 60,
          );
          ctx.fillText(
            "3. Tap the link that appears",
            width / 2,
            instructionsY + 85,
          );

          // Dynamic GST / service charge note
          const hasGST = (data.gstRate ?? 0) > 0;
          const hasSC = (data.serviceChargeRate ?? 0) > 0;
          if (hasGST || hasSC) {
            const noteParts: string[] = [];
            if (hasGST) noteParts.push(`GST of ${data.gstRate}%`);
            if (hasSC)
              noteParts.push(`service charge of ${data.serviceChargeRate}%`);
            const noteText = `*Note: A ${noteParts.join(" and ")} is applicable.`;
            ctx.fillStyle = "#64748b";
            ctx.font = "italic 15px Arial, sans-serif";
            ctx.fillText(noteText, width / 2, instructionsY + 120);
          }

          // Footer section
          const footerY = height - 80;
          ctx.fillStyle = "#C78853";
          ctx.font = "20px Arial, sans-serif";
          ctx.fillText("Toh Zawa Sho", width / 2, footerY);

          ctx.fillStyle = "#64748b";
          ctx.font = "14px Arial, sans-serif";
          ctx.fillText("Powered by NabaTech", width / 2, footerY + 25);
          ctx.fillText(
            "Contact us: 17991226 | info@naba-tech.com",
            width / 2,
            footerY + 45,
          );

          drawDecorationCorners(ctx, width, height);
          resolve(canvas.toDataURL("image/png", 1.0));
        };

        // Draw logo centered on QR code if available
        if (data.logoUrl) {
          const logoSize = 70;
          const centerX = qrX + qrSize / 2;
          const centerY = qrY + qrSize / 2;
          const logoImg = new Image();
          logoImg.crossOrigin = "anonymous";
          logoImg.onload = () => {
            // White circle background behind logo
            ctx.fillStyle = "#ffffff";
            ctx.beginPath();
            ctx.arc(centerX, centerY, logoSize / 2 + 6, 0, Math.PI * 2);
            ctx.fill();
            // Clip to circle and draw logo with correct aspect ratio (object-fit: cover)
            ctx.save();
            ctx.beginPath();
            ctx.arc(centerX, centerY, logoSize / 2, 0, Math.PI * 2);
            ctx.clip();
            const scale = Math.max(
              logoSize / logoImg.naturalWidth,
              logoSize / logoImg.naturalHeight,
            );
            const drawW = logoImg.naturalWidth * scale;
            const drawH = logoImg.naturalHeight * scale;
            ctx.drawImage(
              logoImg,
              centerX - drawW / 2,
              centerY - drawH / 2,
              drawW,
              drawH,
            );
            ctx.restore();
            drawRest();
          };
          logoImg.onerror = () => drawRest();
          logoImg.src = data.logoUrl;
        } else {
          drawRest();
        }
      };

      qrImage.onerror = () => {
        reject(new Error("Failed to load QR code image"));
      };

      qrImage.src = data.qrCodeDataUrl;
    } catch (error) {
      reject(error);
    }
  });
}

function drawDecorationCorners(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
) {
  const cornerSize = 35;
  const cornerThickness = 5;

  ctx.strokeStyle = "#C78853";
  ctx.lineWidth = cornerThickness;
  ctx.lineCap = "round";

  // Top-left corner
  ctx.beginPath();
  ctx.moveTo(20, 20 + cornerSize);
  ctx.lineTo(20, 20);
  ctx.lineTo(20 + cornerSize, 20);
  ctx.stroke();

  // Top-right corner
  ctx.beginPath();
  ctx.moveTo(width - 20 - cornerSize, 20);
  ctx.lineTo(width - 20, 20);
  ctx.lineTo(width - 20, 20 + cornerSize);
  ctx.stroke();

  // Bottom-left corner
  ctx.beginPath();
  ctx.moveTo(20, height - 20 - cornerSize);
  ctx.lineTo(20, height - 20);
  ctx.lineTo(20 + cornerSize, height - 20);
  ctx.stroke();

  // Bottom-right corner
  ctx.beginPath();
  ctx.moveTo(width - 20 - cornerSize, height - 20);
  ctx.lineTo(width - 20, height - 20);
  ctx.lineTo(width - 20, height - 20 - cornerSize);
  ctx.stroke();
}

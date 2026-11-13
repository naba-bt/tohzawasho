-- Merchant payment QR (decoded NQR text) used to build per-order dynamic QRs. Safe to re-run.
ALTER TABLE public.business_information
  ADD COLUMN IF NOT EXISTS payment_qr_payload text;

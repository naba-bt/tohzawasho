-- 032_qr_card_style.sql
-- How the restaurant's printed table QR card looks (colours, font, border, name case). One small json
-- value per restaurant; null means the standard card. The server checks every field before saving and
-- again before using it, so a bad value can only ever give the standard look. Safe to run again.
ALTER TABLE public.business_information
  ADD COLUMN IF NOT EXISTS qr_card_style jsonb;

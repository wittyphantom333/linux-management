-- Admin API keys previously had no label, so every key displayed as its owner username
ALTER TABLE "admin_api_keys" ADD COLUMN IF NOT EXISTS "name" TEXT;

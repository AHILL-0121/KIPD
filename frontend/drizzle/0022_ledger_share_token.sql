-- A private, unguessable token per ledger customer. It is the address of their public statement page
-- (/s/<token>), which is what gets sent to them on WhatsApp. Created the first time it is needed; resetting it
-- makes the old link stop working.
ALTER TABLE "ledger_accounts" ADD COLUMN "share_token" text;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_accounts_share_token_uq" ON "ledger_accounts" USING btree ("share_token") WHERE "ledger_accounts"."share_token" is not null;

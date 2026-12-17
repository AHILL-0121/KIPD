-- Every ledger customer gets a 4-digit ID (1001, 1002, ...) so billing staff can find them by typing it.
-- Existing accounts are numbered in the order they were created. The number is unique within a business.
ALTER TABLE "ledger_accounts" ADD COLUMN "code" integer;--> statement-breakpoint
UPDATE "ledger_accounts" a SET "code" = n.code FROM (SELECT id, 1000 + row_number() OVER (PARTITION BY tenant_id ORDER BY created_at, id) AS code FROM "ledger_accounts") n WHERE a.id = n.id;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ALTER COLUMN "code" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_code_check" CHECK ("ledger_accounts"."code" between 1000 and 9999);--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_accounts_code_uq" ON "ledger_accounts" USING btree ("tenant_id","code");

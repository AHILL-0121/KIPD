-- Two features:
--   * tenants.kds_enabled: a business can switch the Kitchen Display off (existing businesses keep it on).
--   * Customer ledger: ledger_accounts (regular customers who may pay later) and ledger_entries (append-only charges,
--     payments and adjustments; the balance is their sum), plus the bills status 'on_account'.
-- Only adds and widens, so no existing row can break and no pre-flight is needed.
ALTER TABLE "tenants" ADD COLUMN "kds_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE TABLE "ledger_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"credit_limit" numeric(10, 2),
	"notes" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_accounts_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "ledger_accounts_limit_check" CHECK ("ledger_accounts"."credit_limit" is null or "ledger_accounts"."credit_limit" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(10, 2) NOT NULL,
	"bill_id" uuid,
	"method" text,
	"reference" text,
	"note" text,
	"recorded_by" text,
	"recorded_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_entries_tenant_id_uq" UNIQUE("tenant_id","id"),
	CONSTRAINT "ledger_entries_kind_check" CHECK ("ledger_entries"."kind" in ('charge','payment','adjustment')),
	CONSTRAINT "ledger_entries_shape_check" CHECK (("ledger_entries"."kind" = 'charge' and "ledger_entries"."amount" > 0 and "ledger_entries"."bill_id" is not null) or ("ledger_entries"."kind" = 'payment' and "ledger_entries"."amount" < 0 and "ledger_entries"."method" is not null) or ("ledger_entries"."kind" = 'adjustment' and "ledger_entries"."amount" <> 0)),
	CONSTRAINT "ledger_entries_method_check" CHECK ("ledger_entries"."method" is null or "ledger_entries"."method" in ('cash','upi','card','bank_transfer'))
);
--> statement-breakpoint
ALTER TABLE "bills" DROP CONSTRAINT "bills_status_check";--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_status_check" CHECK ("bills"."status" in ('open','paid','partial','void','posted','on_account'));--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "fk_ledger_entries_account" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."ledger_accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "fk_ledger_entries_bill" FOREIGN KEY ("tenant_id","bill_id") REFERENCES "public"."bills"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_accounts_phone_uq" ON "ledger_accounts" USING btree ("tenant_id","phone");--> statement-breakpoint
CREATE INDEX "idx_ledger_accounts_tenant" ON "ledger_accounts" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "idx_ledger_entries_account" ON "ledger_entries" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entries_bill_charge_uq" ON "ledger_entries" USING btree ("tenant_id","bill_id") WHERE "ledger_entries"."kind" = 'charge';--> statement-breakpoint
ALTER TABLE "ledger_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "ledger_accounts" USING (tenant_id::text = current_setting('app.current_tenant_id', true)) WITH CHECK (tenant_id::text = current_setting('app.current_tenant_id', true));--> statement-breakpoint
ALTER TABLE "ledger_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "ledger_entries" USING (tenant_id::text = current_setting('app.current_tenant_id', true)) WITH CHECK (tenant_id::text = current_setting('app.current_tenant_id', true));

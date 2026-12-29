CREATE TYPE "public"."inbox_kind" AS ENUM('uber_statement', 'doordash_payout', 'skip_statement', 'etransfer_in', 'etransfer_out', 'invoice', 'review_alert', 'platform_notice', 'other');--> statement-breakpoint
CREATE TABLE "inbox_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"mailbox" text NOT NULL,
	"uid" integer NOT NULL,
	"message_id" text,
	"from_address" text,
	"from_name" text,
	"subject" text,
	"received_at" timestamp with time zone NOT NULL,
	"kind" "inbox_kind" DEFAULT 'other' NOT NULL,
	"location_id" text,
	"amount_cents" integer,
	"counterparty" text,
	"text_body" text,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"parsed" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_statements" (
	"id" text PRIMARY KEY NOT NULL,
	"location_id" text,
	"channel" "channel" NOT NULL,
	"period_start" text,
	"period_end" text,
	"gross_cents" integer,
	"commission_cents" integer,
	"marketing_cents" integer,
	"refunds_cents" integer,
	"other_cents" integer,
	"net_cents" integer,
	"orders_count" integer,
	"status" text DEFAULT 'reported' NOT NULL,
	"source_message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_statements" ADD CONSTRAINT "platform_statements_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_statements" ADD CONSTRAINT "platform_statements_source_message_id_inbox_messages_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."inbox_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_messages_mailbox_uid" ON "inbox_messages" USING btree ("mailbox","uid");--> statement-breakpoint
CREATE INDEX "inbox_messages_kind_idx" ON "inbox_messages" USING btree ("kind","received_at");--> statement-breakpoint
CREATE INDEX "platform_statements_loc_idx" ON "platform_statements" USING btree ("location_id","channel","period_end");
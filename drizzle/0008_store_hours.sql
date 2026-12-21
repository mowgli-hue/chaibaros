ALTER TABLE "locations" ADD COLUMN "opens_at" text DEFAULT '07:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "closes_at" text DEFAULT '02:30' NOT NULL;
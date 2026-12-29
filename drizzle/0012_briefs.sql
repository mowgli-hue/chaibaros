CREATE TABLE "briefs" (
	"id" text PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"text" text NOT NULL,
	"inputs_hash" text,
	"model" text,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "briefs_scope_idx" ON "briefs" USING btree ("scope","generated_at");
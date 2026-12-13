-- Multiplayer pool mode: rooms are no longer tied to a game, hosts may be guests,
-- and scores are split into guessing and uploading. Idempotent.
ALTER TABLE "multiplayer_rooms" ALTER COLUMN "game_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "multiplayer_rooms" ALTER COLUMN "host_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "multiplayer_rooms" ADD COLUMN IF NOT EXISTS "mode" varchar(16) DEFAULT 'game' NOT NULL;
--> statement-breakpoint
ALTER TABLE "multiplayer_rooms" ADD COLUMN IF NOT EXISTS "grid_size" integer;
--> statement-breakpoint
ALTER TABLE "multiplayer_rooms" ADD COLUMN IF NOT EXISTS "max_reveal" integer;
--> statement-breakpoint
ALTER TABLE "multiplayer_rooms" ADD COLUMN IF NOT EXISTS "image_count" integer;
--> statement-breakpoint
ALTER TABLE "multiplayer_results" ADD COLUMN IF NOT EXISTS "guess_score" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "multiplayer_results" ADD COLUMN IF NOT EXISTS "upload_score" integer DEFAULT 0 NOT NULL;

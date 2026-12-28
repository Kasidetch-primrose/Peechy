// Migration 0014 — Quiz game tables and games_type_check expansion (additive).
//
// What it does, in one transaction:
//   1. games_type_check allows 'quiz' alongside 'reveal'
//   2. creates quiz_games (1:1 extension of games with composite FK (game_id, game_type))
//   3. creates quiz_questions, quiz_question_media, quiz_options, quiz_option_media
//   4. creates partial unique index quiz_options_one_correct_uq (at most 1 correct option per question)
//   5. creates quiz_sessions and quiz_session_answers
//
// Old code keeps working: it only writes/reads type = 'reveal'.
// Idempotent: safe to run again. Dry run by default (rolled back at the end).
//
// Usage: node --env-file=.env scripts/migrate-0014-quiz.mjs [--apply]
import postgres from 'postgres';

const apply = process.argv.includes('--apply');
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');

const sql = postgres(url, {
	max: 1,
	ssl: ['localhost', '127.0.0.1'].includes(new URL(url).hostname) ? false : 'require',
	onnotice: () => {}
});

const ROLLBACK = Symbol('dry-run rollback');
const report = {};

async function checkDef(tx, table, name) {
	const r = await tx`select pg_get_constraintdef(oid) as def from pg_constraint
		where conrelid = ${'public.' + table}::regclass and conname = ${name}`;
	return r[0]?.def ?? null;
}

async function migrate(tx) {
	report.before = {
		gamesTypeCheck: await checkDef(tx, 'games', 'games_type_check')
	};

	await tx`ALTER TABLE "games" DROP CONSTRAINT IF EXISTS "games_type_check"`;
	await tx`ALTER TABLE "games" ADD CONSTRAINT "games_type_check"
		CHECK (type IN ('reveal', 'quiz'))`;

	await tx`CREATE TABLE IF NOT EXISTS "quiz_games" (
		"game_id" integer PRIMARY KEY NOT NULL,
		"game_type" varchar(32) DEFAULT 'quiz' NOT NULL,
		"default_time_limit" integer,
		"shuffle_questions" boolean DEFAULT false NOT NULL,
		"shuffle_options" boolean DEFAULT false NOT NULL,
		"show_explanation" boolean DEFAULT true NOT NULL,
		"created_at" timestamp DEFAULT now() NOT NULL,
		CONSTRAINT "quiz_games_type_check" CHECK (game_type = 'quiz'),
		CONSTRAINT "quiz_games_game_fk" FOREIGN KEY ("game_id", "game_type")
			REFERENCES "public"."games"("id", "type") ON DELETE NO ACTION ON UPDATE NO ACTION
	)`;

	await tx`CREATE TABLE IF NOT EXISTS "quiz_questions" (
		"id" serial PRIMARY KEY NOT NULL,
		"created_at" timestamp DEFAULT now() NOT NULL,
		"deleted_at" timestamp,
		"game_id" integer NOT NULL,
		"question_text" text,
		"explanation" text,
		"time_limit" integer,
		"order_index" integer DEFAULT 0 NOT NULL,
		CONSTRAINT "quiz_questions_game_id_fk" FOREIGN KEY ("game_id")
			REFERENCES "public"."games"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
	)`;
	await tx`CREATE INDEX IF NOT EXISTS "quiz_questions_game_order_idx"
		ON "quiz_questions" ("game_id", "order_index") WHERE deleted_at IS NULL`;

	await tx`CREATE TABLE IF NOT EXISTS "quiz_question_media" (
		"id" serial PRIMARY KEY NOT NULL,
		"created_at" timestamp DEFAULT now() NOT NULL,
		"deleted_at" timestamp,
		"question_id" integer NOT NULL,
		"media_id" uuid NOT NULL,
		"order_index" integer DEFAULT 0 NOT NULL,
		CONSTRAINT "quiz_question_media_question_id_fk" FOREIGN KEY ("question_id")
			REFERENCES "public"."quiz_questions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
		CONSTRAINT "quiz_question_media_media_id_fk" FOREIGN KEY ("media_id")
			REFERENCES "public"."media"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
	)`;
	await tx`CREATE INDEX IF NOT EXISTS "quiz_question_media_question_idx"
		ON "quiz_question_media" ("question_id") WHERE deleted_at IS NULL`;
	await tx`CREATE INDEX IF NOT EXISTS "quiz_question_media_media_idx"
		ON "quiz_question_media" ("media_id") WHERE deleted_at IS NULL`;

	await tx`CREATE TABLE IF NOT EXISTS "quiz_options" (
		"id" serial PRIMARY KEY NOT NULL,
		"created_at" timestamp DEFAULT now() NOT NULL,
		"deleted_at" timestamp,
		"question_id" integer NOT NULL,
		"option_text" text,
		"is_correct" boolean DEFAULT false NOT NULL,
		"order_index" integer DEFAULT 0 NOT NULL,
		CONSTRAINT "quiz_options_question_id_fk" FOREIGN KEY ("question_id")
			REFERENCES "public"."quiz_questions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
	)`;
	await tx`CREATE INDEX IF NOT EXISTS "quiz_options_question_order_idx"
		ON "quiz_options" ("question_id", "order_index") WHERE deleted_at IS NULL`;
	await tx`CREATE UNIQUE INDEX IF NOT EXISTS "quiz_options_one_correct_uq"
		ON "quiz_options" ("question_id") WHERE (is_correct AND deleted_at IS NULL)`;

	await tx`CREATE TABLE IF NOT EXISTS "quiz_option_media" (
		"id" serial PRIMARY KEY NOT NULL,
		"created_at" timestamp DEFAULT now() NOT NULL,
		"deleted_at" timestamp,
		"option_id" integer NOT NULL,
		"media_id" uuid NOT NULL,
		"order_index" integer DEFAULT 0 NOT NULL,
		CONSTRAINT "quiz_option_media_option_id_fk" FOREIGN KEY ("option_id")
			REFERENCES "public"."quiz_options"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
		CONSTRAINT "quiz_option_media_media_id_fk" FOREIGN KEY ("media_id")
			REFERENCES "public"."media"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
	)`;
	await tx`CREATE INDEX IF NOT EXISTS "quiz_option_media_option_idx"
		ON "quiz_option_media" ("option_id") WHERE deleted_at IS NULL`;
	await tx`CREATE INDEX IF NOT EXISTS "quiz_option_media_media_idx"
		ON "quiz_option_media" ("media_id") WHERE deleted_at IS NULL`;

	await tx`CREATE TABLE IF NOT EXISTS "quiz_sessions" (
		"id" serial PRIMARY KEY NOT NULL,
		"created_at" timestamp DEFAULT now() NOT NULL,
		"deleted_at" timestamp,
		"game_id" integer NOT NULL,
		"user_id" integer,
		"token_hash" char(64) NOT NULL,
		"question_order" jsonb NOT NULL,
		"current_index" integer DEFAULT 0 NOT NULL,
		"current_question_started_at" timestamp,
		"score" integer DEFAULT 0 NOT NULL,
		"correct_count" integer DEFAULT 0 NOT NULL,
		"total_questions" integer DEFAULT 0 NOT NULL,
		"finished_at" timestamp,
		CONSTRAINT "quiz_sessions_game_id_fk" FOREIGN KEY ("game_id")
			REFERENCES "public"."games"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
		CONSTRAINT "quiz_sessions_user_id_fk" FOREIGN KEY ("user_id")
			REFERENCES "public"."users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
	)`;
	await tx`CREATE INDEX IF NOT EXISTS "quiz_sessions_game_idx"
		ON "quiz_sessions" ("game_id")`;
	await tx`CREATE INDEX IF NOT EXISTS "quiz_sessions_user_idx"
		ON "quiz_sessions" ("user_id") WHERE user_id IS NOT NULL`;

	await tx`CREATE TABLE IF NOT EXISTS "quiz_session_answers" (
		"id" serial PRIMARY KEY NOT NULL,
		"session_id" integer NOT NULL,
		"question_id" integer NOT NULL,
		"selected_option_id" integer,
		"is_correct" boolean NOT NULL,
		"score" integer DEFAULT 0 NOT NULL,
		"time_taken_ms" integer,
		"answered_at" timestamp DEFAULT now() NOT NULL,
		CONSTRAINT "quiz_session_answers_session_id_fk" FOREIGN KEY ("session_id")
			REFERENCES "public"."quiz_sessions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
		CONSTRAINT "quiz_session_answers_question_id_fk" FOREIGN KEY ("question_id")
			REFERENCES "public"."quiz_questions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
		CONSTRAINT "quiz_session_answers_option_id_fk" FOREIGN KEY ("selected_option_id")
			REFERENCES "public"."quiz_options"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
		CONSTRAINT "quiz_session_answers_session_question_uq" UNIQUE ("session_id", "question_id")
	)`;

	report.after = {
		gamesTypeCheck: await checkDef(tx, 'games', 'games_type_check'),
		tables: (
			await tx`select tablename from pg_tables where schemaname = 'public'
				and tablename in (
					'quiz_games', 'quiz_questions', 'quiz_question_media',
					'quiz_options', 'quiz_option_media', 'quiz_sessions', 'quiz_session_answers'
				) order by 1`
		).map((r) => r.tablename)
	};
	if (report.after.tables.length !== 7) {
		throw new Error(`expected 7 quiz tables, found ${report.after.tables.length}`);
	}
}

console.log('host:', new URL(url).hostname, '| mode:', apply ? 'APPLY' : 'dry run (rolled back)');
try {
	await sql.begin(async (tx) => {
		await migrate(tx);
		if (!apply) throw ROLLBACK;
	});
	console.log('committed.');
} catch (e) {
	if (e !== ROLLBACK) {
		console.error('FAILED, nothing was changed:', e.message);
		process.exitCode = 1;
	} else console.log('dry run OK, rolled back. Re-run with --apply to commit.');
} finally {
	console.log(JSON.stringify(report, null, 2));
	await sql.end();
}

import {
	pgTable,
	serial,
	integer,
	varchar,
	text,
	boolean,
	uuid,
	char,
	jsonb,
	timestamp,
	foreignKey,
	index,
	uniqueIndex,
	unique,
	check
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { baseColumns } from './base';
import { games } from './GamesModel';
import { media } from './MediaModel';
import { users } from './UserModel';

// 1:1 extension of `games` for type = 'quiz' (multiple-choice quiz with image/audio/YouTube media).
export const quizGames = pgTable(
	'quiz_games',
	{
		gameId: integer('game_id').primaryKey(),
		gameType: varchar('game_type', { length: 32 }).default('quiz').notNull(),
		defaultTimeLimit: integer('default_time_limit'), // unused: the game-wide default was removed
		shuffleQuestions: boolean('shuffle_questions').default(false).notNull(),
		shuffleOptions: boolean('shuffle_options').default(false).notNull(),
		showExplanation: boolean('show_explanation').default(true).notNull(), // unused: an explanation is always shown
		createdAt: timestamp('created_at').defaultNow().notNull()
	},
	(t) => [
		foreignKey({
			columns: [t.gameId, t.gameType],
			foreignColumns: [games.id, games.type],
			name: 'quiz_games_game_fk'
		}),
		check('quiz_games_type_check', sql`game_type = 'quiz'`)
	]
);

export const quizQuestions = pgTable(
	'quiz_questions',
	{
		...baseColumns,
		gameId: integer('game_id').notNull(),
		questionText: text('question_text'),
		explanation: text('explanation'),
		timeLimit: integer('time_limit'), // unused: quizzes have no timer
		orderIndex: integer('order_index').default(0).notNull()
	},
	(t) => [
		foreignKey({
			columns: [t.gameId],
			foreignColumns: [games.id],
			name: 'quiz_questions_game_id_fk'
		}),
		index('quiz_questions_game_order_idx')
			.on(t.gameId, t.orderIndex)
			.where(sql`deleted_at IS NULL`)
	]
);

export const quizQuestionMedia = pgTable(
	'quiz_question_media',
	{
		...baseColumns,
		questionId: integer('question_id').notNull(),
		mediaId: uuid('media_id').notNull(),
		orderIndex: integer('order_index').default(0).notNull()
	},
	(t) => [
		foreignKey({
			columns: [t.questionId],
			foreignColumns: [quizQuestions.id],
			name: 'quiz_question_media_question_id_fk'
		}),
		foreignKey({
			columns: [t.mediaId],
			foreignColumns: [media.id],
			name: 'quiz_question_media_media_id_fk'
		}),
		index('quiz_question_media_question_idx')
			.on(t.questionId)
			.where(sql`deleted_at IS NULL`),
		index('quiz_question_media_media_idx')
			.on(t.mediaId)
			.where(sql`deleted_at IS NULL`)
	]
);

export const quizOptions = pgTable(
	'quiz_options',
	{
		...baseColumns,
		questionId: integer('question_id').notNull(),
		optionText: text('option_text'),
		isCorrect: boolean('is_correct').default(false).notNull(),
		orderIndex: integer('order_index').default(0).notNull()
	},
	(t) => [
		foreignKey({
			columns: [t.questionId],
			foreignColumns: [quizQuestions.id],
			name: 'quiz_options_question_id_fk'
		}),
		index('quiz_options_question_order_idx')
			.on(t.questionId, t.orderIndex)
			.where(sql`deleted_at IS NULL`),
		uniqueIndex('quiz_options_one_correct_uq')
			.on(t.questionId)
			.where(sql`(is_correct AND deleted_at IS NULL)`)
	]
);

export const quizOptionMedia = pgTable(
	'quiz_option_media',
	{
		...baseColumns,
		optionId: integer('option_id').notNull(),
		mediaId: uuid('media_id').notNull(),
		orderIndex: integer('order_index').default(0).notNull()
	},
	(t) => [
		foreignKey({
			columns: [t.optionId],
			foreignColumns: [quizOptions.id],
			name: 'quiz_option_media_option_id_fk'
		}),
		foreignKey({
			columns: [t.mediaId],
			foreignColumns: [media.id],
			name: 'quiz_option_media_media_id_fk'
		}),
		index('quiz_option_media_option_idx')
			.on(t.optionId)
			.where(sql`deleted_at IS NULL`),
		index('quiz_option_media_media_idx')
			.on(t.mediaId)
			.where(sql`deleted_at IS NULL`)
	]
);

export const quizSessions = pgTable(
	'quiz_sessions',
	{
		...baseColumns,
		gameId: integer('game_id').notNull(),
		userId: integer('user_id'),
		tokenHash: char('token_hash', { length: 64 }).notNull(),
		questionOrder: jsonb('question_order').$type<number[]>().notNull(),
		currentIndex: integer('current_index').default(0).notNull(),
		currentQuestionStartedAt: timestamp('current_question_started_at'),
		score: integer('score').default(0).notNull(),
		correctCount: integer('correct_count').default(0).notNull(),
		totalQuestions: integer('total_questions').default(0).notNull(),
		finishedAt: timestamp('finished_at')
	},
	(t) => [
		foreignKey({
			columns: [t.gameId],
			foreignColumns: [games.id],
			name: 'quiz_sessions_game_id_fk'
		}),
		foreignKey({
			columns: [t.userId],
			foreignColumns: [users.id],
			name: 'quiz_sessions_user_id_fk'
		}),
		index('quiz_sessions_game_idx').on(t.gameId),
		index('quiz_sessions_user_idx')
			.on(t.userId)
			.where(sql`user_id IS NOT NULL`)
	]
);

export const quizSessionAnswers = pgTable(
	'quiz_session_answers',
	{
		id: serial('id').primaryKey(),
		sessionId: integer('session_id').notNull(),
		questionId: integer('question_id').notNull(),
		selectedOptionId: integer('selected_option_id'), // null = timed out
		isCorrect: boolean('is_correct').notNull(),
		score: integer('score').default(0).notNull(),
		timeTakenMs: integer('time_taken_ms'),
		answeredAt: timestamp('answered_at').defaultNow().notNull()
	},
	(t) => [
		foreignKey({
			columns: [t.sessionId],
			foreignColumns: [quizSessions.id],
			name: 'quiz_session_answers_session_id_fk'
		}),
		foreignKey({
			columns: [t.questionId],
			foreignColumns: [quizQuestions.id],
			name: 'quiz_session_answers_question_id_fk'
		}),
		foreignKey({
			columns: [t.selectedOptionId],
			foreignColumns: [quizOptions.id],
			name: 'quiz_session_answers_option_id_fk'
		}),
		unique('quiz_session_answers_session_question_uq').on(t.sessionId, t.questionId)
	]
);

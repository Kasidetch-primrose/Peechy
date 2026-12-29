<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import MediaRenderer from '$lib/components/media/MediaRenderer.svelte';
	import {
		quizPlayStore,
		startOrResumeQuiz,
		restartQuiz,
		selectOption,
		submitCurrentAnswer,
		nextStep,
		resetQuizPlayStore
	} from '$lib/data/stores/quiz-play';
	import { OPTION_LETTERS } from '$lib/data/stores/quiz-create';

	const gameId = $derived(Number(page.params.id) || 0);

	$effect(() => {
		const id = gameId;
		if (id > 0) startOrResumeQuiz(id);
		return () => resetQuizPlayStore();
	});

	const progressPct = $derived.by(() => {
		const total = $quizPlayStore.totalQuestions || 1;
		const idx = $quizPlayStore.question?.index ?? 0;
		const answered = $quizPlayStore.phase === 'feedback' ? idx + 1 : idx;
		return Math.min(100, Math.round((answered / total) * 100));
	});

	/** Height of the media frame in every answer option. Change it here (e.g. '12.5rem'). */
	const hasOptionMedia = $derived(
		$quizPlayStore.question?.options.some((o) => o.media.length > 0) ?? false
	);

	const OPTION_MEDIA_HEIGHT = '16rem';

	/** One pastel colour per option letter, A–F. Full class names so Tailwind sees them. */
	const OPTION_THEMES = [
		{ card: 'border-secondary-coral bg-secondary-coral/15', badge: 'bg-secondary-coral' },
		{ card: 'border-secondary-sky bg-secondary-sky/15', badge: 'bg-secondary-sky' },
		{ card: 'border-secondary-yellow bg-secondary-yellow/20', badge: 'bg-secondary-yellow' },
		{ card: 'border-secondary-mint bg-secondary-mint/15', badge: 'bg-secondary-mint' },
		{ card: 'border-secondary-lavender bg-secondary-lavender/15', badge: 'bg-secondary-lavender' },
		{ card: 'border-primary-300 bg-primary-50', badge: 'bg-primary-200' }
	];
</script>

<svelte:head>
	<title>เล่น Quiz | Peechy</title>
</svelte:head>

<div
	class="flex min-h-[calc(100dvh-4rem)] animate-game-enter flex-col bg-linear-to-br from-primary-100/40 via-white to-primary-100/20"
>
	{#if $quizPlayStore.phase === 'loading'}
		<!-- Skeleton mirroring the play layout: full-width top bar, centred question card -->
		<div class="flex flex-1 flex-col" aria-busy="true">
			<div
				class="relative flex shrink-0 items-center justify-between border-b border-primary-100/60 bg-white/50 px-4 py-3 sm:px-6"
			>
				<div class="h-6 w-24 animate-pulse rounded-full bg-primary-200/60"></div>
				<div class="h-5 w-16 animate-pulse rounded-md bg-primary-200/60"></div>
				<div class="h-6 w-20 animate-pulse rounded-full bg-primary-200/60"></div>
				<div class="absolute bottom-0 left-0 h-1 w-full bg-primary-100"></div>
			</div>
			<div class="flex w-full flex-1 flex-col items-center justify-center px-4 py-3 sm:px-8">
				<div
					class="w-full max-w-6xl rounded-3xl border border-primary-100/80 bg-white/90 p-4 shadow-md sm:p-5 lg:p-6"
				>
					<div class="h-7 w-1/2 animate-pulse rounded-md bg-primary-200/60"></div>
					<div
						class="mx-auto mt-3 aspect-video w-full max-w-[32rem] animate-pulse rounded-2xl bg-primary-200/60"
					></div>
					<div class="mt-5 grid gap-3">
						{#each { length: 4 } as _}
							<div class="h-16 animate-pulse rounded-3xl bg-primary-200/60"></div>
						{/each}
					</div>
					<div class="mt-4 flex justify-end">
						<div class="h-12 w-full animate-pulse rounded-2xl bg-primary-200/60 sm:w-40"></div>
					</div>
				</div>
			</div>
		</div>
	{:else if $quizPlayStore.phase === 'error'}
		<div
			class="m-auto flex w-[calc(100%-2rem)] max-w-[32rem] flex-col items-center justify-center gap-4 rounded-3xl bg-white/85 p-6 text-center shadow-md sm:p-10"
		>
			<span class="text-5xl">😕</span>
			<p class="text-base font-medium text-gray-700">{$quizPlayStore.error || 'เกิดข้อผิดพลาด'}</p>
			<div class="flex gap-3">
				<button
					type="button"
					onclick={() => goto(`/game/detail/${gameId}`)}
					class="rounded-xl border border-gray-200 px-5 py-2.5 text-sm font-medium text-gray-600 hover:bg-gray-50"
				>
					กลับหน้าเกม
				</button>
				<button
					type="button"
					onclick={() => startOrResumeQuiz(gameId)}
					class="rounded-xl bg-primary-500 px-5 py-2.5 text-sm font-semibold text-white hover:bg-primary-400"
				>
					ลองอีกครั้ง
				</button>
			</div>
		</div>
	{:else if ($quizPlayStore.phase === 'playing' || $quizPlayStore.phase === 'feedback') && $quizPlayStore.question}
		{@const q = $quizPlayStore.question}
		{@const fb = $quizPlayStore.feedback}
		{@const isFeedback = $quizPlayStore.phase === 'feedback' && fb !== null}

		<!-- Top progress & score bar -->
		<div
			class="relative z-10 flex shrink-0 flex-col gap-2 border-b border-primary-100/60 bg-white/50 px-4 py-3 text-sm backdrop-blur-sm sm:px-6"
		>
			<div class="grid w-full grid-cols-[1fr_auto_1fr] items-center gap-2">
				<button
					type="button"
					onclick={() => goto(`/game/detail/${gameId}`)}
					class="inline-flex w-fit items-center gap-1 rounded-full bg-white/70 px-3 py-1 text-xs font-medium text-gray-600 hover:bg-white hover:text-primary-600"
				>
					← ออกจากเกม
				</button>
				<span class="text-center font-bold text-gray-800">
					ข้อ {q.index + 1} / {q.totalQuestions}
				</span>
				<span
					class="text-primary-700 justify-self-end rounded-full bg-primary-100 px-3 py-1 text-xs font-bold"
				>
					{$quizPlayStore.totalScore} คะแนน
				</span>
			</div>

			<div class="absolute bottom-0 left-0 h-1 w-full bg-primary-100">
				<div
					class="h-full bg-primary-500 transition-[width] duration-300"
					style="width: {progressPct}%"
				></div>
			</div>
		</div>

		<!-- Question Card -->
		<main class="flex w-full flex-1 flex-col items-center justify-center px-4 py-3 sm:px-8">
			<section
				class="w-full max-w-6xl rounded-3xl border border-primary-100/80 bg-white/90 p-4 shadow-md backdrop-blur-sm sm:p-5 lg:p-6"
			>
				{#if q.questionText}
					<h1
						class="text-lg leading-relaxed font-bold wrap-anywhere whitespace-pre-wrap text-gray-900 sm:text-xl"
					>
						{q.questionText}
					</h1>
				{/if}

				{#if q.media.length > 0}
					<div class="mt-3 grid gap-2 {q.media.length === 1 ? 'grid-cols-1' : 'sm:grid-cols-2'}">
						{#each q.media as m (m.id)}
							{#if m.kind === 'image' || m.kind === 'gif'}
								<div class="h-56 sm:h-80">
									<MediaRenderer media={m} framed hideName />
								</div>
							{:else}
								<MediaRenderer media={m} compact hideName />
							{/if}
						{/each}
					</div>
				{/if}

				<!-- Options -->
				<div
					style:--option-media-h={OPTION_MEDIA_HEIGHT}
					class="mt-5 grid gap-3 {hasOptionMedia ? 'sm:grid-cols-2' : 'grid-cols-1'}"
				>
					{#each q.options as o, oi (o.id)}
						{@const theme = OPTION_THEMES[oi % OPTION_THEMES.length]}
						{@const isSelected = $quizPlayStore.selectedOptionId === o.id}
						{@const isCorrectOpt = isFeedback && fb?.correctOptionId === o.id}
						{@const isWrongSelected = isFeedback && isSelected && !isCorrectOpt}
						{@const textInFrame = hasOptionMedia && o.media.length === 0}
						<div
							class="relative flex min-w-0 flex-col gap-2.5 rounded-3xl border-2 p-3 transition duration-200 {isCorrectOpt
								? 'border-success bg-success/20 ring-4 ring-success/30'
								: isWrongSelected
									? 'border-red-400 bg-red-50 ring-4 ring-red-200'
									: isFeedback
										? `${theme.card} opacity-55`
										: isSelected
											? 'z-10 scale-[1.03] border-primary-600 bg-primary-200 shadow-xl ring-4 shadow-primary-500/40 ring-primary-500'
											: `${theme.card} hover:-translate-y-0.5 hover:shadow-md ${$quizPlayStore.selectedOptionId !== null ? 'opacity-55 saturate-50 hover:opacity-100 hover:saturate-100' : ''}`}"
						>
							{#if isSelected && !isFeedback}
								<span
									class="pointer-events-none absolute -top-3.5 right-4 z-20 flex animate-pop-in items-center gap-1 rounded-full border-2 border-white bg-primary-600 px-3 py-1 text-xs font-bold text-white shadow-md"
								>
									✓ เลือกแล้ว
								</span>
							{/if}
							<!-- The select button's ::after covers the whole card, so a click anywhere picks the
							     option. Audio and video controls sit above it (z-10) and never pick. -->
							{#each o.media as m (m.id)}
								<div class="flex h-(--option-media-h) flex-col justify-center">
									<MediaRenderer
										media={m}
										compact
										framed
										hideName
										class={m.kind === 'audio' ? 'relative z-10' : ''}
									/>
								</div>
							{/each}
							{#if textInFrame}
								<!-- A text-only option beside picture ones: its text fills the frame -->
								<div
									class="flex min-h-(--option-media-h) items-center justify-center rounded-xl bg-white/70 p-5"
									aria-hidden="true"
								>
									<p
										class="min-w-0 text-center font-bold wrap-anywhere text-gray-900 {(o.text
											?.length ?? 0) > 60
											? 'text-base'
											: 'text-2xl'}"
									>
										{o.text}
									</p>
								</div>
							{/if}

							<button
								type="button"
								disabled={isFeedback || $quizPlayStore.submitting}
								onclick={() => selectOption(o.id)}
								aria-pressed={isSelected}
								class="mt-auto flex w-full items-center gap-3 rounded-2xl text-left after:absolute after:inset-0 after:rounded-3xl after:content-[''] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 enabled:cursor-pointer disabled:cursor-default"
							>
								<span
									class="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl text-base font-bold shadow-sm transition {isCorrectOpt
										? 'bg-success text-white'
										: isWrongSelected
											? 'bg-red-500 text-white'
											: isSelected
												? 'bg-primary-600 text-white'
												: `${theme.badge} text-gray-900`}"
								>
									{#if isCorrectOpt}✓{:else if isWrongSelected}✕{:else}{OPTION_LETTERS[oi]}{/if}
								</span>
								<span
									class="min-w-0 flex-1 text-sm font-semibold wrap-anywhere text-gray-800 sm:text-base {textInFrame
										? 'sr-only'
										: ''}"
								>
									{o.text ?? `ตัวเลือก ${OPTION_LETTERS[oi]}`}
								</span>
							</button>
						</div>
					{/each}
				</div>

				{#if $quizPlayStore.error}
					<p class="mt-4 rounded-xl bg-red-50 px-3.5 py-2 text-sm text-red-600" role="alert">
						{$quizPlayStore.error}
					</p>
				{/if}

				<!-- Feedback Banner -->
				{#if isFeedback && fb}
					<div
						class="mt-5 rounded-2xl border p-4 {fb.isCorrect
							? 'border-success/60 bg-success/15 text-gray-900'
							: 'border-red-200 bg-red-50 text-red-900'}"
					>
						<div class="flex items-center justify-between gap-2">
							<span class="text-base font-bold">
								{#if fb.isCorrect}
									🎉 ถูกต้อง! +{fb.score} คะแนน
								{:else}
									😅 ยังไม่ถูก (0 คะแนน)
								{/if}
							</span>
						</div>
						{#if fb.explanation}
							<p class="mt-2 text-sm leading-relaxed whitespace-pre-wrap text-gray-700">
								💡 {fb.explanation}
							</p>
						{/if}
					</div>
				{/if}

				<!-- Action button -->
				<div class="mt-4 flex justify-end">
					{#if isFeedback}
						<button
							type="button"
							onclick={nextStep}
							class="w-full rounded-2xl bg-primary-500 px-8 py-3 text-base font-semibold text-white shadow-[0_4px_0_var(--color-primary-600)] transition hover:bg-primary-400 active:translate-y-[2px] active:shadow-[0_2px_0_var(--color-primary-600)] sm:w-auto"
						>
							{fb?.finished ? 'ดูสรุปผล 🏆' : 'ข้อต่อไป →'}
						</button>
					{:else}
						<button
							type="button"
							onclick={() => submitCurrentAnswer()}
							disabled={$quizPlayStore.selectedOptionId === null || $quizPlayStore.submitting}
							class="w-full rounded-2xl bg-primary-500 px-8 py-3 text-base font-semibold text-white shadow-[0_4px_0_var(--color-primary-600)] transition hover:bg-primary-400 active:translate-y-[2px] active:shadow-[0_2px_0_var(--color-primary-600)] disabled:cursor-not-allowed disabled:opacity-45 sm:w-auto"
						>
							{$quizPlayStore.submitting ? 'กำลังตรวจคำตอบ...' : 'ยืนยันคำตอบ'}
						</button>
					{/if}
				</div>
			</section>
		</main>
	{:else if $quizPlayStore.phase === 'result' && $quizPlayStore.result}
		{@const r = $quizPlayStore.result}
		{@const pct = r.maxScore > 0 ? Math.round((r.score / r.maxScore) * 100) : 0}
		<div class="mx-auto flex w-full max-w-[76rem] flex-col gap-5 px-4 py-6 sm:px-8">
			<!-- Summary Hero -->
			<section
				class="rounded-3xl border border-primary-100 bg-white/90 p-7 text-center shadow-md backdrop-blur-sm"
			>
				<div class="text-6xl">{pct >= 80 ? '🏆' : pct >= 50 ? '🎉' : '💪'}</div>
				<h1 class="mt-3 text-3xl font-bold text-gray-900">{r.gameName}</h1>
				<p class="mt-1 text-lg text-gray-500">จบเกมแล้ว! นี่คือคะแนนของคุณ</p>

				<div class="mt-5 flex flex-wrap items-center justify-center gap-4">
					<div class="rounded-2xl bg-primary-50 px-6 py-3">
						<p class="text-base font-medium text-primary-600">คะแนนรวม</p>
						<p class="text-primary-700 text-4xl font-bold">
							{r.score} <span class="text-xl font-medium text-primary-400">/ {r.maxScore}</span>
						</p>
					</div>
					<div class="rounded-2xl bg-success/15 px-6 py-3">
						<p class="text-base font-medium text-green-700">ตอบถูก</p>
						<p class="text-4xl font-bold text-green-700">
							{r.correctCount}
							<span class="text-xl font-medium text-green-600/70">/ {r.totalQuestions}</span>
						</p>
					</div>
				</div>

				<div class="mt-6 flex flex-wrap justify-center gap-3">
					<button
						type="button"
						onclick={restartQuiz}
						class="rounded-2xl bg-primary-500 px-6 py-2.5 text-base font-semibold text-white shadow-[0_4px_0_var(--color-primary-600)] transition hover:bg-primary-400 active:translate-y-[2px]"
					>
						↻ เล่นอีกครั้ง
					</button>
					<button
						type="button"
						onclick={() => goto(`/game/detail/${r.gameId}`)}
						class="rounded-2xl border border-gray-200 bg-white px-6 py-2.5 text-base font-medium text-gray-700 transition hover:bg-gray-50"
					>
						กลับหน้าเกม
					</button>
				</div>
			</section>

			<!-- Per-question Review -->
			<div class="flex flex-col gap-3">
				<h2 class="px-1 text-lg font-semibold text-gray-600">เฉลยรายข้อ</h2>
				{#each r.items as item (item.questionId)}
					<article
						class="rounded-2xl border bg-white/90 p-4 shadow-sm {item.isCorrect
							? 'border-success/60'
							: 'border-red-200'}"
					>
						<div class="flex items-start justify-between gap-2">
							<h3 class="min-w-0 text-lg font-bold wrap-anywhere text-gray-900">
								ข้อ {item.order}: {item.questionText ?? '(คำถามแบบสื่อ)'}
							</h3>
							<span
								class="shrink-0 rounded-full px-3 py-1 text-sm font-bold {item.isCorrect
									? 'bg-success/20 text-green-700'
									: 'bg-red-100 text-red-600'}"
							>
								{#if item.isCorrect}ถูก (+{item.score}){:else}ผิด{/if}
							</span>
						</div>

						{#if item.questionMedia.length > 0}
							<div class="mt-2.5 grid gap-2 sm:grid-cols-2">
								{#each item.questionMedia as m (m.id)}
									<MediaRenderer media={m} compact hideName />
								{/each}
							</div>
						{/if}

						<div class="mt-3 flex flex-col gap-1.5 text-base">
							{#each item.options as o, oi (o.id)}
								{@const picked = item.selectedOptionId === o.id}
								<div
									class="flex items-center gap-2 rounded-lg px-3 py-2 {o.isCorrect
										? 'bg-success/15 font-semibold text-green-800'
										: picked
											? 'bg-red-50 text-red-700'
											: 'bg-gray-50 text-gray-600'}"
								>
									<span class="font-bold">{OPTION_LETTERS[oi]}.</span>
									<span class="min-w-0 flex-1 wrap-anywhere">{o.text ?? '(ตัวเลือกแบบสื่อ)'}</span>
									{#if o.isCorrect}
										<span class="shrink-0 text-sm">✓ เฉลย</span>
									{:else if picked}
										<span class="shrink-0 text-sm">ที่คุณเลือก</span>
									{/if}
								</div>
							{/each}
						</div>

						{#if item.explanation}
							<p class="mt-2.5 rounded-lg bg-primary-50/70 px-3 py-2 text-base text-gray-700">
								💡 {item.explanation}
							</p>
						{/if}
					</article>
				{/each}
			</div>
		</div>
	{/if}
</div>

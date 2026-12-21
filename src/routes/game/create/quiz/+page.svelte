<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { fade, fly } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import { authUserStore } from '$lib/data/stores/authUser';
	import MediaPicker from '$lib/components/MediaPicker.svelte';
	import MediaRenderer from '$lib/components/media/MediaRenderer.svelte';
	import {
		quizCreateStore,
		resetQuizCreateStore,
		loadQuizEdit,
		uploadQuizThumbnail,
		setQuizThumbnailFromLibrary,
		removeQuizThumbnail,
		addQuestion,
		duplicateQuestion,
		removeQuestion,
		moveQuestion,
		updateQuestionField,
		addMediaToQuestion,
		removeQuestionMedia,
		moveQuestionMedia,
		addOption,
		removeOption,
		setCorrectOption,
		updateOptionText,
		addMediaToOption,
		removeOptionMedia,
		validateQuestion,
		submitQuiz,
		OPTION_LETTERS,
		MAX_QUESTIONS,
		MAX_QUESTION_MEDIA,
		MAX_OPTION_MEDIA,
		MIN_OPTIONS,
		MAX_OPTIONS,
		MAX_QUESTION_TEXT,
		MAX_EXPLANATION,
		MAX_OPTION_TEXT
	} from '$lib/data/stores/quiz-create';
	import type { IMediaItem, LibraryKind } from '$lib/data/interface/media';

	const QUIZ_KINDS: LibraryKind[] = ['image', 'gif', 'audio', 'youtube'];
	const IMAGE_KINDS: LibraryKind[] = ['image', 'gif'];

	type PickerTarget =
		| { kind: 'cover' }
		| { kind: 'question'; qId: string }
		| { kind: 'option'; qId: string; oId: string };

	let pickerTarget = $state<PickerTarget | null>(null);
	let pickerWarnings = $state<Record<string, string>>({});
	let coverFileInput = $state<HTMLInputElement | null>(null);

	// ── Docked library panel on wide screens (logged-in users only) ───────────
	const WIDE_QUERY = '(min-width: 1024px)';
	let isWide = $state(false);
	let libraryOpen = $state(true);
	let dockTop = $state(56);
	let pageW = $state(1280);
	const FORM_W = 900;
	const DOCK_GAP = 24;
	const PANEL_MIN = 300;
	const PANEL_MAX = 460;
	const dockLayout = $derived.by(() => {
		const formW = Math.min(FORM_W, pageW - 32);
		const leftSpace = (pageW - formW) / 2;
		const panelW = Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, leftSpace - DOCK_GAP)));
		const formLeft = panelW + DOCK_GAP;
		return { panelW, formMarginLeft: formLeft > leftSpace ? formLeft - 16 : null };
	});
	const showDock = $derived(!!$authUserStore.user && isWide);

	const editId = $derived(Number(page.url.searchParams.get('id')) || null);
	const isEditMode = $derived(editId !== null);

	$effect(() => {
		const id = editId;
		if (id) loadQuizEdit(id);
		else resetQuizCreateStore();
		return () => resetQuizCreateStore();
	});

	onMount(() => {
		const mq = window.matchMedia(WIDE_QUERY);
		const onMq = () => (isWide = mq.matches);
		onMq();
		mq.addEventListener('change', onMq);
		const nav = document.querySelector('header');
		const place = () => {
			dockTop = nav ? Math.max(0, nav.getBoundingClientRect().bottom) : 0;
			pageW = document.documentElement.clientWidth;
		};
		place();
		window.addEventListener('scroll', place, { passive: true });
		window.addEventListener('resize', place);
		const ro = nav ? new ResizeObserver(place) : null;
		if (nav && ro) ro.observe(nav);
		return () => {
			mq.removeEventListener('change', onMq);
			window.removeEventListener('scroll', place);
			window.removeEventListener('resize', place);
			ro?.disconnect();
		};
	});

	function openPicker(target: PickerTarget) {
		const key = target.kind === 'question' ? `question:${target.qId}` : target.kind === 'option' ? `option:${target.qId}:${target.oId}` : '';
		if (key) pickerWarnings[key] = '';
		if (showDock && target.kind !== 'cover') {
			libraryOpen = true;
			pickerTarget = target;
		} else {
			pickerTarget = target;
		}
	}

	function applyPickedItems(target: PickerTarget, items: IMediaItem[]) {
		if (!items.length) return;
		if (target.kind === 'cover') {
			setQuizThumbnailFromLibrary(items[0].url);
		} else if (target.kind === 'question') {
			const warn = addMediaToQuestion(target.qId, items);
			pickerWarnings[`question:${target.qId}`] = warn ?? '';
		} else {
			const warn = addMediaToOption(target.qId, target.oId, items);
			pickerWarnings[`option:${target.qId}:${target.oId}`] = warn ?? '';
		}
	}

	function onDockPick(item: IMediaItem) {
		if (!pickerTarget) return;
		applyPickedItems(pickerTarget, [item]);
	}

	function onOverlayConfirm(items: IMediaItem[]) {
		const target = pickerTarget;
		pickerTarget = null;
		if (!target) return;
		applyPickedItems(target, items);
	}

	const usedUrls = $derived.by(() => {
		const urls: string[] = [];
		if (pickerTarget?.kind === 'cover') {
			if ($quizCreateStore.thumbnailUrl) urls.push($quizCreateStore.thumbnailUrl);
			return urls;
		}
		for (const q of $quizCreateStore.questions) {
			for (const m of q.media) urls.push(m.url);
			for (const o of q.options) for (const m of o.media) urls.push(m.url);
		}
		return urls;
	});

	// ── Drag-and-drop question reorder ────────────────────────────────────────
	let dragIdx = $state<number | null>(null);
	let dragOverIdx = $state<number | null>(null);

	function onDragStart(idx: number) {
		dragIdx = idx;
	}
	function onDragOver(e: DragEvent, idx: number) {
		if (dragIdx === null) return;
		e.preventDefault();
		dragOverIdx = idx;
	}
	function onDrop(idx: number) {
		if (dragIdx !== null && dragIdx !== idx) {
			moveQuestion(dragIdx, idx);
		}
		dragIdx = null;
		dragOverIdx = null;
	}
	function onDragEnd() {
		dragIdx = null;
		dragOverIdx = null;
	}

	// ── Cover file pick ───────────────────────────────────────────────────────
	function onCoverFile(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (file) uploadQuizThumbnail(file);
	}

	function handleFormSubmit(e: Event) {
		e.preventDefault();
		submitQuiz(editId);
	}

	const pickerTitle = $derived(
		pickerTarget?.kind === 'cover'
			? 'เลือกภาพปกเกม'
			: pickerTarget?.kind === 'option'
				? 'เพิ่มสื่อในตัวเลือก'
				: 'เพิ่มสื่อในคำถาม'
	);
	const pickerKinds = $derived(pickerTarget?.kind === 'cover' ? IMAGE_KINDS : QUIZ_KINDS);
	const pickerMultiple = false;
</script>

<svelte:head>
	<title>{isEditMode ? 'แก้ไขเกม Quiz' : 'สร้างเกม Quiz'} | Peechy</title>
</svelte:head>

{#if $quizCreateStore.loadingEdit}
	<div class="min-h-screen py-8 pb-16" aria-busy="true">
		<div class="mx-auto flex w-225 max-w-full flex-col gap-5 px-4">
			<div class="h-8 w-48 animate-pulse rounded-md bg-primary-200/60"></div>
			<div class="h-44 animate-pulse rounded-2xl bg-primary-200/60"></div>
			<div class="h-64 animate-pulse rounded-2xl bg-primary-200/60"></div>
		</div>
	</div>
{:else if $quizCreateStore.loadError}
	<div class="mx-auto flex min-h-[60vh] w-full max-w-[28rem] flex-col items-center justify-center gap-4 px-4 text-center">
		<span class="text-5xl">😕</span>
		<p class="text-base font-medium text-gray-700">{$quizCreateStore.loadError}</p>
		<button
			type="button"
			onclick={() => goto('/')}
			class="rounded-xl bg-primary-500 px-5 py-2 text-sm font-semibold text-white hover:bg-primary-400"
		>
			กลับหน้าแรก
		</button>
	</div>
{:else}
	<div class="min-h-screen bg-transparent">
		{#if showDock}
			{#if libraryOpen}
				<aside
					class="fixed left-0 z-30 border-r border-primary-100/80 shadow-[4px_0_24px_rgba(232,124,90,0.08)]
						{pickerTarget ? 'ring-2 ring-primary-300 ring-inset' : ''}"
					style:top="{dockTop}px"
					style:height="calc(100dvh - {dockTop}px)"
					style:width="{dockLayout.panelW}px"
					transition:fly={{ x: -dockLayout.panelW, duration: 220, easing: cubicOut, opacity: 1 }}
				>
					<MediaPicker
						docked
						acceptedKinds={QUIZ_KINDS}
						uploadPurpose="quiz"
						target={pickerTarget?.kind === 'cover'
							? 'cover'
							: pickerTarget?.kind === 'option'
								? 'quiz-option'
								: 'quiz-question'}
						{usedUrls}
						labels={{
							pick: pickerTarget?.kind === 'option' ? '+ ใส่ในตัวเลือก' : '+ ใส่ในคำถาม',
							subtitle: pickerTarget ? 'แตะสื่อที่ต้องการ' : 'เลือกคำถาม/ตัวเลือกก่อนแตะสื่อ'
						}}
						onPick={onDockPick}
						onCancelTarget={() => (pickerTarget = null)}
						onCollapse={() => {
							libraryOpen = false;
							pickerTarget = null;
						}}
					/>
				</aside>
			{:else}
				<button
					type="button"
					onclick={() => (libraryOpen = true)}
					class="fixed left-0 z-30 flex items-center gap-1.5 rounded-r-2xl border border-l-0 border-primary-200 bg-white/90 py-2.5 pr-3 pl-2.5 text-sm font-medium text-primary-600 shadow-md backdrop-blur transition-colors hover:bg-primary-50"
					style:top="calc({dockTop}px + 1.5rem)"
					in:fade={{ delay: 120, duration: 150 }}
					aria-label="แสดงคลังสื่อ"
				>
					คลังสื่อ
				</button>
			{/if}
		{/if}

		<div class="px-4 py-8 pb-20">
			<form
				onsubmit={handleFormSubmit}
				class="mx-auto flex w-225 max-w-full flex-col gap-5"
				style:margin-left={showDock && dockLayout.formMarginLeft !== null
					? `${dockLayout.formMarginLeft}px`
					: null}
				style:max-width={showDock && dockLayout.formMarginLeft !== null
					? `calc(100% - ${dockLayout.formMarginLeft}px)`
					: null}
			>
				<!-- Header -->
				<div class="flex flex-wrap items-center justify-between gap-3">
					<div class="flex items-center gap-3">
						<button
							type="button"
							onclick={() => goto(isEditMode ? `/game/detail/${editId}` : '/game/create')}
							class="flex h-9 w-9 items-center justify-center rounded-full border border-primary-200 bg-white/80 text-gray-600 transition hover:border-primary-300 hover:text-primary-600"
							aria-label="ย้อนกลับ"
						>
							<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
								<path d="m15 18-6-6 6-6" />
							</svg>
						</button>
						<div>
							<h1 class="text-xl font-bold text-gray-900 sm:text-2xl">
								{isEditMode ? 'แก้ไขเกม Quiz' : 'สร้างเกม Quiz'}
							</h1>
							<p class="text-xs text-gray-500">
								คำถามทั้งหมด {$quizCreateStore.questions.length} ข้อ · รองรับรูปภาพ เสียง และ YouTube
							</p>
						</div>
					</div>
				</div>

				{#if !$authUserStore.user && !isEditMode}
					<div class="rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs text-amber-800">
						คุณกำลังสร้างเกมในโหมดผู้เยี่ยมชม เกมจะถูกจำสิทธิ์แก้ไขไว้ในเบราว์เซอร์นี้เท่านั้น (เข้าสู่ระบบเพื่อเก็บคลังสื่อและจัดการเกมได้ทุกอุปกรณ์)
					</div>
				{/if}

				<!-- Metadata + Quiz Settings Card -->
				<section class="rounded-2xl border border-primary-100/60 bg-white/85 p-6 shadow-md backdrop-blur-sm">
					<h2 class="mb-4 text-sm font-semibold tracking-wide text-gray-500 uppercase">ข้อมูลเกมและตั้งค่า</h2>
					<div class="flex flex-col gap-4">
						<div class="flex flex-col gap-1.5">
							<label for="quiz-name" class="text-sm font-medium text-gray-700">
								ชื่อเกม <span class="text-error">*</span>
							</label>
							<input
								id="quiz-name"
								type="text"
								maxlength="255"
								value={$quizCreateStore.name}
								oninput={(e) =>
									quizCreateStore.update((s) => ({
										...s,
										name: (e.target as HTMLInputElement).value
									}))}
								placeholder="เช่น ทายเพลงอนิเมะ 2026"
								required
								class="rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm text-gray-900 outline-none placeholder:text-gray-400 focus:border-primary-400 focus:ring-2 focus:ring-primary-100"
							/>
						</div>

						<div class="flex flex-col gap-1.5">
							<label for="quiz-desc" class="text-sm font-medium text-gray-700">คำอธิบาย</label>
							<textarea
								id="quiz-desc"
								rows="2"
								value={$quizCreateStore.description}
								oninput={(e) =>
									quizCreateStore.update((s) => ({
										...s,
										description: (e.target as HTMLTextAreaElement).value
									}))}
								placeholder="รายละเอียดสั้นๆ เกี่ยวกับควิซนี้..."
								class="resize-none rounded-xl border border-gray-200 px-3.5 py-2 text-sm text-gray-900 outline-none placeholder:text-gray-400 focus:border-primary-400 focus:ring-2 focus:ring-primary-100"
							></textarea>
						</div>

						<!-- Cover Image -->
						<div class="flex flex-col gap-1.5">
							<span class="text-sm font-medium text-gray-700">ภาพปกเกม</span>
							<input
								bind:this={coverFileInput}
								type="file"
								accept="image/png,image/jpeg,image/webp,image/gif"
								class="hidden"
								onchange={onCoverFile}
							/>
							{#if $quizCreateStore.thumbnailPreview}
								<div class="relative h-44 w-full max-w-[24rem] overflow-hidden rounded-2xl border border-primary-100 bg-gray-100">
									<img
										src={$quizCreateStore.thumbnailPreview}
										alt="ภาพปกเกม"
										class="h-full w-full object-cover"
										style="object-position: {$quizCreateStore.thumbnailPosition.x}% {$quizCreateStore.thumbnailPosition.y}%"
									/>
									{#if $quizCreateStore.thumbnailStatus === 'uploading'}
										<div class="absolute inset-0 flex items-center justify-center bg-black/35">
											<span class="h-7 w-7 animate-spin rounded-full border-3 border-white/60 border-t-white"></span>
										</div>
									{/if}
									<button
										type="button"
										onclick={removeQuizThumbnail}
										class="absolute top-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-xs text-white hover:bg-red-500"
										aria-label="ลบภาพปก"
									>
										✕
									</button>
								</div>
							{:else}
								<div class="flex flex-wrap gap-2">
									<button
										type="button"
										onclick={() => coverFileInput?.click()}
										class="rounded-xl border border-dashed border-primary-300 bg-primary-50/60 px-4 py-2 text-sm font-medium text-primary-700 transition hover:bg-primary-100/70"
									>
										+ อัปโหลดภาพปก
									</button>
									{#if $authUserStore.user}
										<button
											type="button"
											onclick={() => openPicker({ kind: 'cover' })}
											class="rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition hover:border-primary-300 hover:text-primary-600"
										>
											เลือกจากคลังรูป
										</button>
									{/if}
								</div>
							{/if}
							{#if $quizCreateStore.thumbnailError}
								<p class="text-xs text-red-500">{$quizCreateStore.thumbnailError}</p>
							{/if}
						</div>

						<!-- Settings grid -->
						<div class="grid gap-4 border-t border-primary-100/80 pt-4 sm:grid-cols-2">
							<div class="flex flex-col gap-1.5">
								<label for="default-time" class="text-sm font-medium text-gray-700">
									เวลาเริ่มต้นต่อข้อ (วินาที)
								</label>
								<input
									id="default-time"
									type="number"
									min="5"
									max="300"
									placeholder="ไม่จำกัดเวลา"
									value={$quizCreateStore.defaultTimeLimit}
									oninput={(e) =>
										quizCreateStore.update((s) => ({
											...s,
											defaultTimeLimit: (e.target as HTMLInputElement).value
										}))}
									class="rounded-xl border border-gray-200 px-3.5 py-2 text-sm text-gray-900 outline-none placeholder:text-gray-400 focus:border-primary-400 focus:ring-2 focus:ring-primary-100"
								/>
								<p class="text-[11px] text-gray-400">เว้นว่าง = ไม่จำกัด · หรือใส่ 5–300 วินาที</p>
							</div>

							<div class="flex flex-col justify-center gap-2.5">
								<label class="flex cursor-pointer items-center gap-2 text-sm text-gray-700">
									<input
										type="checkbox"
										checked={$quizCreateStore.isPublic}
										onchange={(e) =>
											quizCreateStore.update((s) => ({
												...s,
												isPublic: (e.target as HTMLInputElement).checked
											}))}
										class="h-4 w-4 rounded accent-primary-500"
									/>
									เปิดเป็นเกมสาธารณะ
								</label>
								<label class="flex cursor-pointer items-center gap-2 text-sm text-gray-700">
									<input
										type="checkbox"
										checked={$quizCreateStore.shuffleQuestions}
										onchange={(e) =>
											quizCreateStore.update((s) => ({
												...s,
												shuffleQuestions: (e.target as HTMLInputElement).checked
											}))}
										class="h-4 w-4 rounded accent-primary-500"
									/>
									สุ่มลำดับคำถาม
								</label>
								<label class="flex cursor-pointer items-center gap-2 text-sm text-gray-700">
									<input
										type="checkbox"
										checked={$quizCreateStore.shuffleOptions}
										onchange={(e) =>
											quizCreateStore.update((s) => ({
												...s,
												shuffleOptions: (e.target as HTMLInputElement).checked
											}))}
										class="h-4 w-4 rounded accent-primary-500"
									/>
									สุ่มลำดับตัวเลือก
								</label>
								<label class="flex cursor-pointer items-center gap-2 text-sm text-gray-700">
									<input
										type="checkbox"
										checked={$quizCreateStore.showExplanation}
										onchange={(e) =>
											quizCreateStore.update((s) => ({
												...s,
												showExplanation: (e.target as HTMLInputElement).checked
											}))}
										class="h-4 w-4 rounded accent-primary-500"
									/>
									แสดงคำอธิบายเฉลยหลังตอบ
								</label>
							</div>
						</div>
					</div>
				</section>

				<!-- Questions List -->
				<div class="flex flex-col gap-4">
					{#each $quizCreateStore.questions as q, qi (q._id)}
						{@const qErrors = $quizCreateStore.validationAttempted ? validateQuestion(q) : []}
						{@const isTargetQ = pickerTarget?.kind === 'question' && pickerTarget.qId === q._id}
						<article
							draggable="true"
							ondragstart={() => onDragStart(qi)}
							ondragover={(e) => onDragOver(e, qi)}
							ondrop={() => onDrop(qi)}
							ondragend={onDragEnd}
							class="rounded-2xl border-2 bg-white/90 p-5 shadow-md backdrop-blur-sm transition
								{qErrors.length
									? 'border-red-300'
									: isTargetQ
										? 'border-primary-400 ring-2 ring-primary-100'
										: dragOverIdx === qi && dragIdx !== qi
											? 'border-dashed border-primary-400 bg-primary-50/40'
											: 'border-primary-100/70'}"
						>
							<!-- Card Header -->
							<div class="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
								<div class="flex items-center gap-2">
									<span
										class="cursor-grab text-gray-300 select-none hover:text-gray-500 active:cursor-grabbing"
										title="ลากเพื่อสลับลำดับ"
										aria-hidden="true"
									>
										⋮⋮
									</span>
									<span class="rounded-full bg-primary-100 px-3 py-0.5 text-xs font-bold text-primary-700">
										ข้อที่ {qi + 1}
									</span>
								</div>

								<div class="flex items-center gap-1">
									<button
										type="button"
										onclick={() => moveQuestion(qi, qi - 1)}
										disabled={qi === 0}
										title="เลื่อนขึ้น"
										class="flex h-8 w-8 items-center justify-center rounded-lg text-gray-500 transition hover:bg-gray-100 disabled:opacity-30"
									>
										↑
									</button>
									<button
										type="button"
										onclick={() => moveQuestion(qi, qi + 1)}
										disabled={qi === $quizCreateStore.questions.length - 1}
										title="เลื่อนลง"
										class="flex h-8 w-8 items-center justify-center rounded-lg text-gray-500 transition hover:bg-gray-100 disabled:opacity-30"
									>
										↓
									</button>
									<button
										type="button"
										onclick={() => duplicateQuestion(q._id)}
										disabled={$quizCreateStore.questions.length >= MAX_QUESTIONS}
										title="ทำซ้ำข้อนี้"
										class="rounded-lg px-2.5 py-1 text-xs font-medium text-gray-600 transition hover:bg-primary-50 hover:text-primary-600 disabled:opacity-40"
									>
										ทำซ้ำ
									</button>
									<button
										type="button"
										onclick={() => removeQuestion(q._id)}
										disabled={$quizCreateStore.questions.length <= 1}
										title="ลบข้อนี้"
										class="rounded-lg px-2.5 py-1 text-xs font-medium text-red-500 transition hover:bg-red-50 disabled:opacity-30"
									>
										ลบ
									</button>
								</div>
							</div>

							<!-- Inline validation errors -->
							{#if qErrors.length > 0}
								<div class="mb-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-600" role="alert">
									<ul class="list-inside list-disc space-y-0.5">
										{#each qErrors as err}
											<li>{err}</li>
										{/each}
									</ul>
								</div>
							{/if}

							<!-- Question text + per-question time limit -->
							<div class="grid gap-3 sm:grid-cols-[1fr_9rem]">
								<div class="flex flex-col gap-1">
									<label for="q-text-{q._id}" class="text-xs font-medium text-gray-600">
										คำถาม ({q.questionText.length}/{MAX_QUESTION_TEXT})
									</label>
									<textarea
										id="q-text-{q._id}"
										rows="2"
										maxlength={MAX_QUESTION_TEXT}
										value={q.questionText}
										oninput={(e) =>
											updateQuestionField(q._id, 'questionText', (e.target as HTMLTextAreaElement).value)}
										placeholder="พิมพ์คำถาม (หรือเว้นว่างถ้าใช้รูป/เสียง/วิดีโอแทน)"
										class="resize-none rounded-xl border border-gray-200 px-3 py-2 text-sm text-gray-900 outline-none placeholder:text-gray-400 focus:border-primary-400 focus:ring-2 focus:ring-primary-100"
									></textarea>
								</div>
								<div class="flex flex-col gap-1">
									<label for="q-time-{q._id}" class="text-xs font-medium text-gray-600">
										เวลาเฉพาะข้อ (วิ)
									</label>
									<input
										id="q-time-{q._id}"
										type="number"
										min="5"
										max="300"
										value={q.timeLimit}
										oninput={(e) =>
											updateQuestionField(q._id, 'timeLimit', (e.target as HTMLInputElement).value)}
										placeholder="ตามเกม"
										class="rounded-xl border border-gray-200 px-3 py-2 text-sm text-gray-900 outline-none placeholder:text-gray-400 focus:border-primary-400 focus:ring-2 focus:ring-primary-100"
									/>
								</div>
							</div>

							<!-- Question Media Strip -->
							<div class="mt-3 flex flex-col gap-2">
								<div class="flex items-center justify-between gap-2">
									<span class="text-xs font-medium text-gray-600">
										สื่อประกอบคำถาม ({q.media.length}/{MAX_QUESTION_MEDIA})
									</span>
									{#if q.media.length < MAX_QUESTION_MEDIA}
										<button
											type="button"
											onclick={() => openPicker({ kind: 'question', qId: q._id })}
											class="rounded-full border border-primary-200 bg-primary-50 px-3 py-1 text-xs font-semibold text-primary-700 transition hover:bg-primary-100"
										>
											+ เพิ่มรูป / เสียง / YouTube
										</button>
									{/if}
								</div>

								{#if q.media.length > 0}
									<div class="grid gap-3 sm:grid-cols-2">
										{#each q.media as m, mi (m._id)}
											<div class="relative rounded-xl border border-gray-100 bg-gray-50/70 p-2">
												<MediaRenderer
													media={{
														kind: m.kind,
														url: m.url,
														posterUrl: m.posterUrl,
														originalName: m.originalName,
														durationMs: m.durationMs,
														externalId: m.externalId
													}}
													compact
												/>
												<div class="mt-1.5 flex items-center justify-end gap-1">
													<button
														type="button"
														onclick={() => moveQuestionMedia(q._id, mi, mi - 1)}
														disabled={mi === 0}
														class="rounded-md bg-white px-1.5 py-0.5 text-[11px] text-gray-500 ring-1 ring-gray-200 disabled:opacity-30"
														title="เลื่อนซ้าย"
													>
														←
													</button>
													<button
														type="button"
														onclick={() => moveQuestionMedia(q._id, mi, mi + 1)}
														disabled={mi === q.media.length - 1}
														class="rounded-md bg-white px-1.5 py-0.5 text-[11px] text-gray-500 ring-1 ring-gray-200 disabled:opacity-30"
														title="เลื่อนขวา"
													>
														→
													</button>
													<button
														type="button"
														onclick={() => removeQuestionMedia(q._id, m._id)}
														class="rounded-md bg-white px-1.5 py-0.5 text-[11px] text-red-500 ring-1 ring-red-200 hover:bg-red-50"
														title="ลบสื่อนี้"
													>
														ลบ
													</button>
												</div>
											</div>
										{/each}
									</div>
								{/if}
							</div>
							{#if pickerWarnings[`question:${q._id}`]}
								<p class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
									{pickerWarnings[`question:${q._id}`]}
								</p>
							{/if}

							<!-- Options A-F -->
							<div class="mt-5 flex flex-col gap-2.5">
								<div class="flex items-center justify-between">
									<span class="text-xs font-semibold text-gray-600">
										ตัวเลือก (เลือกวงกลมหน้าข้อที่เป็นคำตอบที่ถูกต้อง)
									</span>
									{#if q.options.length < MAX_OPTIONS}
										<button
											type="button"
											onclick={() => addOption(q._id)}
											class="text-xs font-semibold text-primary-600 hover:underline"
										>
											+ เพิ่มตัวเลือก
										</button>
									{/if}
								</div>

								{#each q.options as o, oi (o._id)}
									{@const isTargetO =
										pickerTarget?.kind === 'option' &&
										pickerTarget.qId === q._id &&
										pickerTarget.oId === o._id}
									<div
										class="rounded-xl border p-3 transition {o.isCorrect
											? 'border-success bg-success/10'
											: isTargetO
												? 'border-primary-400 bg-primary-50/40'
												: 'border-gray-200 bg-white'}"
									>
										<div class="flex items-center gap-2.5">
											<label class="flex shrink-0 cursor-pointer items-center gap-1.5" title="ตั้งเป็นคำตอบที่ถูก">
												<input
													type="radio"
													name="correct-{q._id}"
													checked={o.isCorrect}
													onchange={() => setCorrectOption(q._id, o._id)}
													class="h-4 w-4 accent-success"
												/>
												<span
													class="flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold {o.isCorrect
														? 'bg-success text-white'
														: 'bg-gray-100 text-gray-600'}"
												>
													{OPTION_LETTERS[oi]}
												</span>
											</label>

											<input
												type="text"
												maxlength={MAX_OPTION_TEXT}
												value={o.text}
												oninput={(e) =>
													updateOptionText(q._id, o._id, (e.target as HTMLInputElement).value)}
												placeholder="ข้อความตัวเลือก {OPTION_LETTERS[oi]} (หรือใส่สื่อ)"
												class="min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-900 outline-none placeholder:text-gray-400 focus:border-primary-400"
											/>

											{#if o.media.length < MAX_OPTION_MEDIA}
												<button
													type="button"
													onclick={() => openPicker({ kind: 'option', qId: q._id, oId: o._id })}
													title="เพิ่มสื่อในตัวเลือก"
													class="shrink-0 rounded-lg border border-primary-200 bg-white px-2.5 py-1.5 text-xs font-medium text-primary-600 transition hover:bg-primary-50"
												>
													+ สื่อ
												</button>
											{/if}

											<button
												type="button"
												onclick={() => removeOption(q._id, o._id)}
												disabled={q.options.length <= MIN_OPTIONS}
												title="ลบตัวเลือก"
												class="shrink-0 rounded-lg px-2 py-1 text-xs text-gray-400 transition hover:bg-red-50 hover:text-red-500 disabled:opacity-30"
											>
												✕
											</button>
										</div>

										{#if o.media.length > 0}
											<div class="mt-2.5 grid gap-2 pl-8 sm:grid-cols-2">
												{#each o.media as m (m._id)}
													<div class="relative rounded-lg border border-gray-100 bg-white p-1.5">
														<MediaRenderer
															media={{
																kind: m.kind,
																url: m.url,
																posterUrl: m.posterUrl,
																originalName: m.originalName,
																durationMs: m.durationMs,
																externalId: m.externalId
															}}
															compact
														/>
														<button
															type="button"
															onclick={() => removeOptionMedia(q._id, o._id, m._id)}
															class="absolute top-1 right-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-[10px] text-white hover:bg-red-500"
															aria-label="ลบสื่อ"
														>
															✕
														</button>
													</div>
												{/each}
											</div>
										{/if}
									{#if pickerWarnings[`option:${q._id}:${o._id}`]}
										<p class="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
											{pickerWarnings[`option:${q._id}:${o._id}`]}
										</p>
									{/if}
									</div>
								{/each}
							</div>

							<!-- Explanation -->
							<div class="mt-4 flex flex-col gap-1">
								<label for="q-exp-{q._id}" class="text-xs font-medium text-gray-600">
									คำอธิบายเฉลย (ไม่บังคับ · {q.explanation.length}/{MAX_EXPLANATION})
								</label>
								<textarea
									id="q-exp-{q._id}"
									rows="2"
									maxlength={MAX_EXPLANATION}
									value={q.explanation}
									oninput={(e) =>
										updateQuestionField(q._id, 'explanation', (e.target as HTMLTextAreaElement).value)}
									placeholder="อธิบายเพิ่มเติมหลังผู้เล่นตอบข้อนี้..."
									class="resize-none rounded-xl border border-gray-200 px-3 py-2 text-sm text-gray-900 outline-none placeholder:text-gray-400 focus:border-primary-400 focus:ring-2 focus:ring-primary-100"
								></textarea>
							</div>
						</article>
					{/each}
				</div>

				<!-- Add Question Button -->
				{#if $quizCreateStore.questions.length < MAX_QUESTIONS}
					<button
						type="button"
						onclick={addQuestion}
						class="flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary-300 bg-white/70 py-3.5 text-sm font-semibold text-primary-600 transition hover:bg-primary-50/80"
					>
						+ เพิ่มคำถามข้อที่ {$quizCreateStore.questions.length + 1}
					</button>
				{/if}

				<!-- Submit bar -->
				<div class="sticky bottom-3 z-20 flex flex-col gap-2 rounded-2xl border border-primary-100 bg-white/95 p-4 shadow-lg backdrop-blur-md sm:flex-row sm:items-center sm:justify-between">
					<div class="min-w-0 text-sm">
						{#if $quizCreateStore.submitError}
							<p class="font-medium text-red-600" role="alert">{$quizCreateStore.submitError}</p>
						{:else}
							<p class="text-gray-500">ทั้งหมด {$quizCreateStore.questions.length} ข้อ</p>
						{/if}
					</div>
					<div class="flex gap-2">
						<button
							type="button"
							onclick={() => goto(isEditMode ? `/game/detail/${editId}` : '/game/create')}
							class="rounded-xl border border-gray-200 px-5 py-2.5 text-sm font-medium text-gray-600 transition hover:bg-gray-50"
						>
							ยกเลิก
						</button>
						<button
							type="submit"
							disabled={$quizCreateStore.submitting}
							class="flex items-center justify-center gap-2 rounded-xl bg-primary-500 px-7 py-2.5 text-sm font-semibold text-white shadow-[0_4px_0_var(--color-primary-600)] transition hover:bg-primary-400 active:translate-y-[2px] active:shadow-[0_2px_0_var(--color-primary-600)] disabled:cursor-not-allowed disabled:opacity-50"
						>
							{#if $quizCreateStore.submitting}
								<span class="h-4 w-4 animate-spin rounded-full border-2 border-white/60 border-t-white"></span>
								กำลังบันทึก...
							{:else}
								{isEditMode ? 'บันทึกการแก้ไข' : 'สร้างเกม Quiz'}
							{/if}
						</button>
					</div>
				</div>
			</form>
		</div>
	</div>
{/if}

<!-- Overlay MediaPicker (used on narrow screens, for cover selection, and for guests) -->
{#if pickerTarget && (!showDock || pickerTarget.kind === 'cover')}
	<MediaPicker
		title={pickerTitle}
		acceptedKinds={pickerKinds}
		multiple={pickerMultiple}
		uploadPurpose={pickerTarget.kind === 'cover' ? 'game-thumbnail' : 'quiz'}
		target={pickerTarget.kind === 'cover'
			? 'cover'
			: pickerTarget.kind === 'option'
				? 'quiz-option'
				: 'quiz-question'}
		{usedUrls}
		onConfirm={onOverlayConfirm}
		onCancel={() => (pickerTarget = null)}
	/>
{/if}

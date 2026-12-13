<script lang="ts">
	// One of my pictures in the lobby's "รูปของฉัน" list, laid out like a round card in the game
	// builder (number badge, picture on the left, answer + ordered hints on the right) so the
	// two pages feel the same.
	//
	// The picture is already in the room's pool — there is no "add" button. Answer and hints
	// save by themselves shortly after typing stops; "พร้อม" / "เริ่มเกม" call flush() first so
	// nothing typed is lost (the page gets flush() through `register`). While the player is
	// ready (`locked`) the card is read-only.
	import { onDestroy, onMount, tick, untrack } from 'svelte';

	const MAX_HINTS = 5;
	const SAVE_DELAY_MS = 700;

	let {
		imageId,
		index,
		imageUrl,
		initialAnswer = '',
		initialHints = [],
		locked = false,
		canUseLibrary = false,
		onSave,
		onRemove,
		onReplaceFile,
		onReplaceFromLibrary,
		register
	}: {
		imageId: string;
		index: number;
		imageUrl: string;
		initialAnswer?: string;
		initialHints?: string[];
		/** The player pressed "พร้อม": nothing can change until they cancel it. */
		locked?: boolean;
		canUseLibrary?: boolean;
		/** Throws a Thai message on failure. */
		onSave: (input: { answer: string; hints: string[] }) => Promise<void>;
		onRemove: () => Promise<void>;
		onReplaceFile: (file: File) => Promise<void>;
		onReplaceFromLibrary: () => void;
		/** Hands the page this card's flush(); returns the function that takes it back. */
		register: (flush: () => Promise<void>) => () => void;
	} = $props();

	type Hint = { id: number; text: string };
	let nextHintId = 0;
	const toHints = (list: string[]): Hint[] => list.map((text) => ({ id: nextHintId++, text }));
	// Same tidying as the server, so "what I typed" and "what the server has" compare equal.
	const norm = (text: string) => text.replace(/\s+/g, ' ').trim();

	let answer = $state(untrack(() => initialAnswer));
	let hints = $state<Hint[]>(untrack(() => toHints(initialHints)));
	let saving = $state(false);
	let scheduled = $state(false);
	let replacing = $state(false);
	let removing = $state(false);
	let error = $state('');

	const serverCopy = $derived(JSON.stringify([initialAnswer, initialHints]));
	const localCopy = $derived(
		JSON.stringify([norm(answer), hints.map((h) => norm(h.text)).filter(Boolean)])
	);
	const missingAnswer = $derived(norm(answer) === '');
	const busy = $derived(replacing || removing);

	// Copies this card sent itself: their echo from the server must not overwrite what is being
	// typed (it may already be a few letters ahead). Anything else that differs — a reconnect,
	// another tab — replaces the local text, unless an edit here is still on its way.
	const sentCopies = new Set<string>();
	$effect(() => {
		const copy = serverCopy;
		untrack(() => {
			if (sentCopies.has(copy) || copy === localCopy || scheduled || saving) return;
			answer = initialAnswer;
			hints = toHints(initialHints);
		});
	});

	let timer: ReturnType<typeof setTimeout> | null = null;
	let chain: Promise<void> = Promise.resolve();

	// Also re-runs when the lock lifts, so an edit the server refused while locked goes out again.
	$effect(() => {
		const copy = localCopy;
		if (locked) return;
		untrack(() => {
			error = '';
			if (copy === serverCopy) return;
			if (timer) clearTimeout(timer);
			scheduled = true;
			timer = setTimeout(() => void flush(), SAVE_DELAY_MS);
		});
	});

	async function saveLatest() {
		const copy = localCopy;
		if (copy === serverCopy) return;
		const [nextAnswer, nextHints] = JSON.parse(copy) as [string, string[]];
		sentCopies.add(copy);
		saving = true;
		error = '';
		try {
			await onSave({ answer: nextAnswer, hints: nextHints });
		} catch (e) {
			sentCopies.delete(copy);
			error = (e as Error).message;
		} finally {
			saving = false;
		}
	}

	/** Saves whatever is typed but not sent yet, and waits for it. */
	function flush(): Promise<void> {
		if (timer) clearTimeout(timer);
		timer = null;
		scheduled = false;
		chain = chain.then(saveLatest);
		return chain;
	}

	onMount(() => register(flush));

	onDestroy(() => {
		if (timer) void flush();
	});

	let hintInputs = $state<HTMLInputElement[]>([]);

	async function addHint() {
		if (hints.length >= MAX_HINTS) return;
		hints = [...hints, { id: nextHintId++, text: '' }];
		await tick();
		hintInputs[hints.length - 1]?.focus(); // type straight into the new hint
	}
	function moveHint(i: number, by: -1 | 1) {
		const j = i + by;
		if (j < 0 || j >= hints.length) return;
		const next = [...hints];
		[next[i], next[j]] = [next[j], next[i]];
		hints = next;
	}
	function removeHint(i: number) {
		hints = hints.filter((_, k) => k !== i);
	}

	async function remove() {
		removing = true;
		error = '';
		try {
			await onRemove();
		} catch (e) {
			error = (e as Error).message;
			removing = false;
		}
	}

	async function pickFile(e: Event) {
		const input = e.target as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		replacing = true;
		error = '';
		try {
			await onReplaceFile(file);
		} catch (err) {
			error = (err as Error).message;
		} finally {
			replacing = false;
		}
	}
</script>

<div
	class="overflow-hidden rounded-2xl border bg-white/80 shadow-md transition-colors {missingAnswer && !locked
		? 'border-warning'
		: 'border-primary-100/60'}"
>
	<!-- Header -->
	<div class="flex items-center justify-between border-b border-gray-100 bg-gray-50/70 px-4 py-2.5">
		<div class="flex items-center gap-2">
			<span class="flex h-6 w-6 items-center justify-center rounded-full bg-primary-100 text-xs font-bold text-primary-600">
				{index + 1}
			</span>
			{#if missingAnswer}
				<span class="flex items-center gap-1 rounded-full bg-warning/25 px-2 py-0.5 text-xs font-semibold text-amber-700">
					<svg viewBox="0 0 24 24" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4" /><path d="M12 17h.01" /><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /></svg>
					ยังไม่ได้ใส่คำตอบ
				</span>
			{:else if saving || scheduled}
				<span class="text-xs font-medium text-gray-400">กำลังบันทึก...</span>
			{:else}
				<span class="flex items-center gap-1 text-xs font-medium text-success">
					<svg viewBox="0 0 24 24" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>
					อยู่ในกองกลางแล้ว
				</span>
			{/if}
		</div>
		{#if !locked}
			<button
				type="button"
				onclick={remove}
				disabled={busy}
				title="เอารูปนี้ออกจากกองกลาง"
				aria-label="เอารูปนี้ออกจากกองกลาง"
				class="flex h-7 w-7 items-center justify-center rounded text-gray-400 transition-colors hover:bg-red-50 hover:text-error disabled:opacity-40"
			>
				<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<path d="M3 6h18" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
				</svg>
			</button>
		{/if}
	</div>

	<!-- Body -->
	<div class="flex flex-col gap-4 p-4 sm:flex-row">
		<div class="shrink-0">
			<div class="relative h-44 w-full overflow-hidden rounded-xl border border-gray-200 bg-gray-50 sm:w-44">
				<img src={imageUrl} alt="รูปที่ {index + 1}" class="h-full w-full object-cover" />

				{#if replacing}
					<div class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/50">
						<svg class="h-6 w-6 animate-spin text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" aria-hidden="true">
							<circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
							<path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
						</svg>
						<span class="text-xs text-white">กำลังอัพโหลด...</span>
					</div>
				{:else if !locked}
					<div class="absolute bottom-2 left-2 flex gap-1">
						<label class="cursor-pointer rounded-md bg-white/90 px-2 py-0.5 text-xs font-medium text-gray-700 shadow hover:bg-white">
							เปลี่ยนรูป
							<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onchange={pickFile} class="sr-only" />
						</label>
						{#if canUseLibrary}
							<button
								type="button"
								onclick={onReplaceFromLibrary}
								class="rounded-md bg-white/90 px-2 py-0.5 text-xs font-medium text-gray-700 shadow hover:bg-white"
							>
								คลัง
							</button>
						{/if}
					</div>
				{/if}
			</div>
		</div>

		<div class="flex min-w-0 flex-1 flex-col gap-3">
			<!-- Answer -->
			<div class="flex flex-col gap-1">
				<label for="pool-answer-{imageId}" class="text-xs font-medium text-gray-700">
					คำตอบ <span class="text-error">*</span>
				</label>
				<input
					id="pool-answer-{imageId}"
					type="text"
					bind:value={answer}
					disabled={locked}
					maxlength="100"
					placeholder="คำตอบของรูปนี้"
					class="rounded-lg border px-3 py-2 text-sm outline-none placeholder:text-gray-400 focus:border-primary-400 focus:ring-2 focus:ring-primary-100 disabled:bg-gray-50 disabled:text-gray-600 {missingAnswer
						? 'border-warning bg-warning/10'
						: 'border-gray-200'}"
				/>
			</div>

			<!-- Hints -->
			<div class="flex flex-col gap-1.5">
				<div class="flex items-center justify-between">
					<span class="text-xs font-medium text-gray-700">คำใบ้ (ไม่บังคับ)</span>
					{#if hints.length < MAX_HINTS && !locked}
						<button
							type="button"
							onclick={addHint}
							class="flex items-center gap-1 rounded-md bg-primary-50 px-2 py-1 text-xs font-medium text-primary-600 transition-colors hover:bg-primary-100"
						>
							<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
							เพิ่มคำใบ้
						</button>
					{/if}
				</div>

				{#if hints.length === 0}
					<p class="text-xs text-gray-400">{locked ? 'ไม่มีคำใบ้' : 'ยังไม่มีคำใบ้ · กด "เพิ่มคำใบ้" เพื่อเพิ่ม'}</p>
				{:else}
					<ul class="flex flex-col gap-1.5">
						{#each hints as hint, i (hint.id)}
							<li class="flex items-center gap-1.5">
								<span class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-warning/15 text-xs font-bold text-warning">
									{i + 1}
								</span>
								<input
									type="text"
									bind:value={hint.text}
									bind:this={hintInputs[i]}
									disabled={locked}
									maxlength="120"
									placeholder="ข้อความคำใบ้..."
									class="flex-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-sm outline-none placeholder:text-gray-400 focus:border-warning/60 focus:ring-2 focus:ring-warning/10 disabled:bg-gray-50 disabled:text-gray-600"
								/>
								{#if !locked}
									<button type="button" onclick={() => moveHint(i, -1)} disabled={i === 0} aria-label="เลื่อนขึ้น" class="rounded p-1 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 disabled:opacity-30">
										<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6" /></svg>
									</button>
									<button type="button" onclick={() => moveHint(i, 1)} disabled={i === hints.length - 1} aria-label="เลื่อนลง" class="rounded p-1 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 disabled:opacity-30">
										<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
									</button>
									<button type="button" onclick={() => removeHint(i)} aria-label="ลบคำใบ้" class="rounded p-1 text-gray-400 transition-colors hover:bg-red-50 hover:text-error">
										<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>
									</button>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</div>

			{#if error}
				<p class="rounded-lg bg-red-50 px-3 py-2 text-xs text-error">{error}</p>
			{/if}
		</div>
	</div>
</div>

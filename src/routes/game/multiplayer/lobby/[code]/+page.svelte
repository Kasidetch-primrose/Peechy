<script lang="ts">
	// Room lobby. Laid out like the game builder (/game/create) so it feels familiar: one
	// centred column of cards, the picture library docked on the left on wide screens, and
	// "รูปของฉัน" as a list of round-style cards with drag & drop, "เพิ่มรูป" and "เลือกจากคลัง".
	//
	// A picked or uploaded picture goes straight into the room's pool; its answer and hints save
	// by themselves. Players then press "พร้อม" (which also locks their pictures), and the host
	// can start once everyone still here is ready and every picture has an answer.
	import { onMount, onDestroy } from 'svelte';
	import { fade, fly } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import { get } from 'svelte/store';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { authUserStore } from '$lib/data/stores/authUser';
	import {
		multiplayerStore,
		connect,
		joinRoom,
		startGame,
		leaveRoom,
		updateConfig,
		addPoolImage,
		updatePoolImage,
		removePoolImage,
		resolveImageSource,
		setReady
	} from '$lib/data/stores/multiplayer';
	import { getGuestId, getSavedGuestName, saveGuestName } from '$lib/utils/guest-identity';
	import GuestNameModal from '$lib/components/GuestNameModal.svelte';
	import RoomConfigForm from '$lib/components/multiplayer/RoomConfigForm.svelte';
	import PoolImageCard from '$lib/components/multiplayer/PoolImageCard.svelte';
	import MediaPicker from '$lib/components/MediaPicker.svelte';
	import type { IMediaItem } from '$lib/data/interface/media';

	const ACCEPT = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
	const MAX_BYTES = 5 * 1024 * 1024;

	const code = $derived(page.params.code ?? '');
	const selfId = $derived($multiplayerStore.selfId);
	const room = $derived($multiplayerStore.room);
	const isHost = $derived(room?.hostId === selfId);
	const myImages = $derived($multiplayerStore.myImages);
	const totalImages = $derived(Object.values($multiplayerStore.poolCounts).reduce((a, b) => a + b, 0));
	const onlineCount = $derived($multiplayerStore.players.filter((p) => p.connected).length);
	const isLoggedIn = $derived(!!$authUserStore.user);

	let showGuestModal = $state(false);
	let actionError = $state('');
	let copied = $state(false);

	// ── Pictures on their way into the pool (uploading, or waiting for the server) ──
	type Pending = { id: number; preview: string; objectUrl: boolean; libraryUrl: string | null; error: string };
	let pendings = $state<Pending[]>([]);
	let nextPendingId = 0;
	const inFlight = $derived(pendings.filter((p) => !p.error).length);
	const remaining = $derived(room ? Math.max(0, room.maxImagesPerPlayer - myImages.length - inFlight) : 0);
	const usedUrls = $derived([
		...myImages.map((i) => i.url),
		...pendings.map((p) => p.libraryUrl).filter((u): u is string => !!u)
	]);

	function fileProblem(file: File): string {
		if (!ACCEPT.includes(file.type)) return 'รองรับเฉพาะไฟล์ PNG, JPEG, WebP หรือ GIF';
		if (file.size > MAX_BYTES) return 'ไฟล์ใหญ่เกินไป (สูงสุด 5 MB)';
		return '';
	}

	function fullMessage() {
		return `อัปโหลดได้คนละไม่เกิน ${room?.maxImagesPerPlayer ?? 0} รูป`;
	}

	const LOCKED_MESSAGE = 'กด "ยกเลิกพร้อม" ก่อน แล้วค่อยแก้ไขรูป';

	function dropPending(id: number) {
		const pending = pendings.find((p) => p.id === id);
		if (pending?.objectUrl) URL.revokeObjectURL(pending.preview);
		pendings = pendings.filter((p) => p.id !== id);
	}

	/** Shows a placeholder card while the picture uploads, then hands it to the pool. */
	async function sendToPool(source: File | string, preview: string) {
		const pending: Pending = {
			id: nextPendingId++,
			preview,
			objectUrl: typeof source !== 'string',
			libraryUrl: typeof source === 'string' ? source : null,
			error: ''
		};
		pendings = [...pendings, pending];
		try {
			await addPoolImage(source);
			if (typeof source !== 'string' && isLoggedIn) libraryRefreshKey++; // the upload landed in the library too
			dropPending(pending.id);
		} catch (e) {
			pendings = pendings.map((p) => (p.id === pending.id ? { ...p, error: (e as Error).message } : p));
		}
	}

	function addFiles(files: FileList | File[]) {
		actionError = '';
		if (isReady) {
			actionError = LOCKED_MESSAGE;
			return;
		}
		let roomLeft = remaining;
		for (const file of Array.from(files)) {
			const problem = fileProblem(file);
			if (problem) {
				actionError = problem;
				continue;
			}
			if (roomLeft <= 0) {
				actionError = fullMessage();
				break;
			}
			roomLeft--;
			void sendToPool(file, URL.createObjectURL(file));
		}
	}

	function addFromLibrary(items: IMediaItem[]) {
		actionError = '';
		if (isReady) {
			actionError = LOCKED_MESSAGE;
			return;
		}
		let roomLeft = remaining;
		for (const item of items) {
			if (item.kind !== 'image' && item.kind !== 'gif') {
				actionError = 'ใช้ได้เฉพาะรูปภาพ (ไม่รองรับวิดีโอ)';
				continue;
			}
			if (roomLeft <= 0) {
				actionError = fullMessage();
				break;
			}
			roomLeft--;
			void sendToPool(item.url, item.posterUrl ?? item.url);
		}
	}

	async function replaceImage(imageId: string, source: File | string) {
		if (typeof source !== 'string') {
			const problem = fileProblem(source);
			if (problem) throw new Error(problem);
		}
		const url = await resolveImageSource(source);
		await updatePoolImage(imageId, { url });
		if (typeof source !== 'string' && isLoggedIn) libraryRefreshKey++;
	}

	onDestroy(() => {
		for (const p of pendings) if (p.objectUrl) URL.revokeObjectURL(p.preview);
	});

	// ── Ready / start ─────────────────────────────────────────────────────────────
	// Each card saves its own typing a moment later; before "พร้อม" or "เริ่มเกม" every card
	// sends what it still holds, so the server checks the latest answers.
	// (A registry rather than bind:this: the pool list is replaced on every server update, which
	// can leave a bind:this ref inside the keyed each pointing at null.)
	const cardFlushes = new Set<() => Promise<void>>();
	function registerCard(flush: () => Promise<void>) {
		cardFlushes.add(flush);
		return () => cardFlushes.delete(flush);
	}
	const flushAll = () => Promise.all([...cardFlushes].map((flush) => flush()));

	const players = $derived($multiplayerStore.players);
	const missing = $derived($multiplayerStore.poolMissing);
	const me = $derived(players.find((p) => p.id === selfId));
	const isReady = $derived(!isHost && !!me?.ready);
	const myMissingIndexes = $derived(
		myImages.flatMap((image, i) => (image.answer.trim() ? [] : [i + 1]))
	);
	const others = $derived(players.filter((p) => p.connected && p.id !== room?.hostId));
	const readyCount = $derived(others.filter((p) => p.ready).length);

	let readyBusy = $state(false);
	let readyError = $state('');

	const readyBlocker = $derived(
		inFlight > 0
			? 'รออัปโหลดรูปให้เสร็จก่อน'
			: myMissingIndexes.length > 0
				? `ใส่คำตอบให้ครบทุกรูปก่อน (ยังขาด ${myMissingIndexes.length} รูป)`
				: ''
	);

	async function toggleReady() {
		readyBusy = true;
		readyError = '';
		try {
			if (!isReady) await flushAll();
			await setReady(!isReady);
		} catch (e) {
			readyError = (e as Error).message;
		} finally {
			readyBusy = false;
		}
	}

	let starting = $state(false);
	async function handleStart() {
		starting = true;
		try {
			await flushAll();
			startGame(code);
		} finally {
			starting = false;
		}
	}

	function focusAnswer(position: number) {
		const image = myImages[position - 1];
		const input = image && document.getElementById(`pool-answer-${image.id}`);
		if (!input) return;
		input.scrollIntoView({ behavior: 'smooth', block: 'center' });
		(input as HTMLInputElement).focus({ preventScroll: true });
	}

	// ── Picture library (logged-in users), same layout rules as the game builder ──
	const WIDE_QUERY = '(min-width: 1024px)';
	const FORM_W = 900; // the column's w-225, same as the game builder
	const DOCK_GAP = 24;
	const PANEL_MIN = 300;
	const PANEL_MAX = 600;
	const LIBRARY_LABELS = {
		pick: '+ เพิ่มรูปนี้',
		subtitle: 'แตะรูปเพื่อเพิ่มเข้ารูปของฉัน',
		used: 'ในห้องนี้',
		slotBanner: 'เปลี่ยนรูป: แตะรูปที่ต้องการ'
	};
	let isWide = $state(false);
	let libraryOpen = $state(true);
	let overlayOpen = $state(false);
	/** A picture the next library pick replaces (null = the pick adds a new one). */
	let libraryTarget = $state<string | null>(null);
	let libraryRefreshKey = $state(0);
	let dockTop = $state(56);
	let pageW = $state(1280);

	const showDock = $derived(isLoggedIn && isWide && !!room);
	const dockLayout = $derived.by(() => {
		const formW = Math.min(FORM_W, pageW - 32);
		const leftSpace = (pageW - formW) / 2;
		const panelW = Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, leftSpace - DOCK_GAP)));
		const formLeft = panelW + DOCK_GAP;
		return { panelW, formMarginLeft: formLeft > leftSpace ? formLeft - 16 : null };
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

	function openLibrary(target: string | null) {
		if (isReady) {
			actionError = LOCKED_MESSAGE;
			return;
		}
		libraryTarget = target;
		if (showDock) libraryOpen = true;
		else overlayOpen = true;
	}

	function onLibraryPick(items: IMediaItem[]) {
		const target = libraryTarget;
		libraryTarget = null;
		if (target === null) {
			addFromLibrary(items);
			return;
		}
		const item = items[0];
		if (!item) return;
		if (item.kind !== 'image' && item.kind !== 'gif') {
			actionError = 'ใช้ได้เฉพาะรูปภาพ (ไม่รองรับวิดีโอ)';
			return;
		}
		actionError = '';
		replaceImage(target, item.url).catch((e) => (actionError = (e as Error).message));
	}

	// ── Drag & drop and the hidden file input (like the game builder) ─────────────
	let fileInputEl = $state<HTMLInputElement>();
	let isDragging = $state(false);

	function pickFiles() {
		if (isReady) {
			actionError = LOCKED_MESSAGE;
			return;
		}
		if (remaining <= 0) {
			actionError = fullMessage();
			return;
		}
		fileInputEl?.click();
	}

	// ── Joining ───────────────────────────────────────────────────────────────────
	// Tracks which room code we've already issued a join for, so this effect
	// only fires once per code. It deliberately does NOT read $multiplayerStore
	// — joinRoom() writes to that store, and reading it here would re-trigger
	// this same effect on every write, spinning up a new socket connection
	// each time until the browser runs out of connections.
	let joinedCode = $state('');

	$effect(() => {
		if (joinedCode === code) return;

		// Already connected this session (e.g. just created the room, or joined from the
		// navbar) — reuse that connection instead of prompting again.
		if (get(multiplayerStore).selfId) {
			joinedCode = code;
			joinRoom(code); // also refreshes the snapshot (pool, players) if we were already in
			return;
		}

		const user = $authUserStore.user;
		if (user) {
			joinedCode = code;
			connect(String(user.id), user.username);
			joinRoom(code);
			return;
		}

		// A guest who refreshed this tab while in this room goes straight back in: the server
		// only holds their place (and their turn) for a few seconds.
		const savedName = getSavedGuestName();
		if (savedName && sessionStorage.getItem(GUEST_ROOM_KEY) === code) {
			void handleGuestConfirm(savedName);
			return;
		}

		// Otherwise guests get prompted for a nickname when landing here fresh
		// (e.g. opening a shared invite link directly).
		showGuestModal = true;
	});

	// Per tab: the room this tab's guest joined, so a refresh can skip the nickname prompt.
	const GUEST_ROOM_KEY = 'peechy_guest_room';

	async function handleGuestConfirm(name: string) {
		saveGuestName(name);
		sessionStorage.setItem(GUEST_ROOM_KEY, code);
		showGuestModal = false;
		joinedCode = code;
		try {
			connect(await getGuestId(), name);
		} catch (e) {
			multiplayerStore.update((s) => ({ ...s, error: (e as Error).message }));
			return;
		}
		joinRoom(code);
	}

	$effect(() => {
		if (room?.code !== code) return;
		if (room.status === 'playing') goto(`/game/multiplayer/play/${code}`);
		else if (room.status === 'finished') goto(`/game/multiplayer/result/${code}`);
	});

	async function copyCode() {
		try {
			await navigator.clipboard.writeText(code);
			copied = true;
			setTimeout(() => (copied = false), 1500);
		} catch {
			// clipboard blocked: the code is on screen anyway
		}
	}

	function handleLeave() {
		leaveRoom();
		goto('/game/multiplayer');
	}

	const startBlocker = $derived.by(() => {
		if (players.filter((p) => p.connected).length < 2) return 'รอผู้เล่นอีกอย่างน้อย 1 คน';
		if (inFlight > 0) return 'รออัปโหลดรูปให้เสร็จก่อน';
		if (myMissingIndexes.length > 0) return `ใส่คำตอบรูปของคุณให้ครบก่อน (ยังขาด ${myMissingIndexes.length} รูป)`;
		const lacking = others.filter((p) => (missing[p.id] ?? 0) > 0);
		if (lacking.length > 0) return `รอ ${lacking.map((p) => p.name).join(', ')} ใส่คำตอบให้ครบ`;
		const waiting = others.filter((p) => !p.ready);
		if (waiting.length > 0) return `รอ ${waiting.map((p) => p.name).join(', ')} กดพร้อม`;
		// Unanswered pictures of players who dropped out are left out when the game starts.
		const unanswered = Object.values(missing).reduce((a, b) => a + b, 0);
		if (totalImages - unanswered <= 0) return 'ต้องมีรูปในกองกลางอย่างน้อย 1 รูป';
		return '';
	});
</script>

<svelte:head><title>ห้อง {code} · Peechy</title></svelte:head>

{#if !room && !$multiplayerStore.error}
	<div class="flex min-h-screen items-center justify-center">
		<span class="text-sm text-gray-400">กำลังเข้าร่วมห้อง...</span>
	</div>
{:else}
	<div class="min-h-screen bg-transparent">
		{#if showDock}
			{#if libraryOpen}
				<aside
					class="fixed left-0 z-30 border-r border-primary-100/80 shadow-[4px_0_24px_rgba(232,124,90,0.08)]
						{libraryTarget !== null ? 'ring-2 ring-primary-300 ring-inset' : ''}"
					style:top="{dockTop}px"
					style:height="calc(100dvh - {dockTop}px)"
					style:width="{dockLayout.panelW}px"
					transition:fly={{ x: -dockLayout.panelW, duration: 220, easing: cubicOut, opacity: 1 }}
				>
					<MediaPicker
						docked
						target={libraryTarget !== null ? 'slot' : 'rounds'}
						{usedUrls}
						refreshKey={libraryRefreshKey}
						labels={LIBRARY_LABELS}
						onPick={(item) => onLibraryPick([item])}
						onCancelTarget={() => (libraryTarget = null)}
						onCollapse={() => {
							libraryOpen = false;
							libraryTarget = null;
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
					aria-label="แสดงคลังรูป"
				>
					<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
						<rect width="18" height="18" x="3" y="3" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
					</svg>
					คลังรูป
				</button>
			{/if}
		{/if}

		<div class="px-4 py-8 pb-16">
			<div
				class="mx-auto flex w-225 max-w-full flex-col gap-5"
				style:margin-left={showDock && dockLayout.formMarginLeft !== null ? `${dockLayout.formMarginLeft}px` : null}
				style:max-width={showDock && dockLayout.formMarginLeft !== null ? `calc(100% - ${dockLayout.formMarginLeft}px)` : null}
			>
				{#if $multiplayerStore.error}
					<div class="rounded-lg bg-red-50 px-4 py-3 text-sm text-error">{$multiplayerStore.error}</div>
				{/if}

				{#if room}
					<!-- ── Room info (like "ข้อมูลเกม") ───────────────────────────── -->
					<section class="rounded-2xl border border-primary-100/60 bg-white/80 p-6 shadow-md backdrop-blur-sm">
						<h2 class="mb-4 text-sm font-semibold tracking-wide text-gray-500 uppercase">ข้อมูลห้อง</h2>
						<div class="flex flex-col gap-5">
							<div class="flex flex-col gap-1.5">
								<span class="text-sm font-medium text-gray-700">รหัสห้อง</span>
								<div class="flex flex-wrap items-center gap-3">
									<span class="rounded-xl border border-primary-100 bg-primary-50/60 px-5 py-2 text-3xl font-bold tracking-widest text-primary-500">
										{code}
									</span>
									<button
										type="button"
										onclick={copyCode}
										class="rounded-lg border border-primary-200 bg-white px-3 py-1.5 text-sm font-medium text-primary-600 transition-colors hover:bg-primary-50"
									>
										{copied ? 'คัดลอกแล้ว ✓' : 'คัดลอกรหัส'}
									</button>
									<span class="text-xs text-gray-400">ส่งรหัสนี้ให้เพื่อนเพื่อเข้าร่วม</span>
								</div>
							</div>

							<div class="flex flex-col gap-1.5">
								<span class="text-sm font-medium text-gray-700">
									ผู้เล่นในห้อง <span class="font-normal text-gray-400">({$multiplayerStore.players.length})</span>
								</span>
								<ul class="grid gap-2 sm:grid-cols-2">
									{#each $multiplayerStore.players as player (player.id)}
										{@const count = $multiplayerStore.poolCounts[player.id] ?? 0}
										{@const lacking = missing[player.id] ?? 0}
										<li class="flex items-center justify-between gap-2 rounded-lg border bg-white px-3 py-2 {player.id !== room.hostId && player.ready
											? 'border-success/40'
											: 'border-gray-100'}">
											<span class="flex min-w-0 items-center gap-2 text-sm font-medium text-gray-800">
												<span class="h-2 w-2 shrink-0 rounded-full {player.connected ? 'bg-success' : 'bg-gray-300'}"></span>
												<span class="truncate">{player.name}</span>
												{#if player.id === selfId}<span class="text-xs text-gray-400">(คุณ)</span>{/if}
												{#if player.id === room.hostId}
													<span class="rounded-full bg-primary-500 px-2 py-0.5 text-[10px] font-semibold text-white">หัวห้อง</span>
												{/if}
											</span>
											<span class="flex shrink-0 items-center gap-1.5 text-xs">
												<span class={count > 0 ? 'text-gray-600' : 'text-gray-300'}>🖼️ {count}</span>
												{#if lacking > 0}
													<span class="rounded-full bg-warning/25 px-2 py-0.5 font-medium text-amber-700" title="รูปที่ยังไม่มีคำตอบ">
														ขาดคำตอบ {lacking}
													</span>
												{/if}
												{#if player.id !== room.hostId}
													{#if player.ready}
														<span class="rounded-full bg-success/15 px-2 py-0.5 font-semibold text-success">✓ พร้อม</span>
													{:else}
														<span class="rounded-full bg-gray-100 px-2 py-0.5 font-medium text-gray-400">ยังไม่พร้อม</span>
													{/if}
												{/if}
											</span>
										</li>
									{/each}
								</ul>
							</div>

							<div class="flex flex-col gap-3 border-t border-gray-100 pt-5">
								<div class="flex flex-wrap items-center justify-between gap-2">
									<span class="text-sm font-semibold tracking-wide text-gray-500 uppercase">ตั้งค่าห้อง</span>
									{#if !isHost}
										<span class="flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-500">
											<svg viewBox="0 0 24 24" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
											เฉพาะหัวห้องแก้ไขได้
										</span>
									{/if}
								</div>
								<RoomConfigForm config={room} editable={isHost} onChange={(patch) => updateConfig(patch)} />
							</div>
						</div>
					</section>

					<!-- ── My pictures (like "รูปภาพ") ─────────────────────────────── -->
					<input
						bind:this={fileInputEl}
						type="file"
						accept="image/png,image/jpeg,image/webp,image/gif"
						multiple
						onchange={(e) => {
							const input = e.target as HTMLInputElement;
							if (input.files?.length) addFiles(input.files);
							input.value = '';
						}}
						class="sr-only"
					/>

					<section
						aria-label="รูปของฉัน"
						class="flex flex-col gap-3"
						ondragover={(e) => {
							e.preventDefault();
							isDragging = true;
						}}
						ondragleave={(e) => {
							if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) isDragging = false;
						}}
						ondrop={(e) => {
							e.preventDefault();
							isDragging = false;
							if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
						}}
					>
						<div class="flex items-center justify-between gap-3">
							<h2 class="text-sm font-semibold tracking-wide text-gray-500 uppercase">
								รูปของฉัน
								<span class="ml-1 font-normal text-gray-400 normal-case">
									({myImages.length + inFlight} / {room.maxImagesPerPlayer} รูป)
								</span>
							</h2>
							<div class="flex items-center gap-2">
								{#if isLoggedIn && !(showDock && libraryOpen)}
									<button
										type="button"
										onclick={() => openLibrary(null)}
										disabled={remaining <= 0 || isReady}
										class="flex items-center gap-1.5 rounded-lg border border-primary-200 bg-white px-3 py-1.5 text-sm font-medium text-primary-600 transition-colors hover:bg-primary-50 disabled:cursor-not-allowed disabled:opacity-40"
									>
										<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
											<rect width="18" height="18" x="3" y="3" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
										</svg>
										เลือกจากคลัง
									</button>
								{/if}
								<button
									type="button"
									onclick={pickFiles}
									disabled={remaining <= 0 || isReady}
									class="flex items-center gap-1.5 rounded-lg bg-primary-500 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-primary-400 active:bg-primary-600 disabled:cursor-not-allowed disabled:bg-btn-primary-disabled"
								>
									<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
										<line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
									</svg>
									เพิ่มรูป
								</button>
							</div>
						</div>
						<p class="-mt-1 text-xs text-gray-400">
							รูปที่เลือกจะเข้ากองกลางทันที แล้วใส่คำตอบให้ครบทุกรูป · เพื่อนจะไม่เห็นรูปของคุณจนกว่าจะถึงรอบของรูปนั้น
							และคุณจะไม่ได้เล่นรอบรูปของตัวเอง · อัปโหลดหรือไม่ก็ได้
						</p>

						{#if actionError}
							<div class="rounded-lg bg-red-50 px-4 py-3 text-sm text-error">{actionError}</div>
						{/if}

						{#if myImages.length === 0 && pendings.length === 0}
							<div
								class="flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed py-14 text-center transition-colors {isDragging
									? 'border-primary-400 bg-primary-50'
									: 'border-gray-200 bg-white'}"
							>
								<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="transition-colors {isDragging ? 'text-primary-400' : 'text-gray-300'}">
									<polyline points="16 16 12 12 8 16" /><line x1="12" y1="12" x2="12" y2="21" /><path d="M20.39 18.39A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3" />
								</svg>
								<div class="flex flex-col gap-1">
									<p class="text-sm font-medium {isDragging ? 'text-primary-500' : 'text-gray-500'}">
										{isDragging ? 'วางรูปที่นี่' : 'ลากและวางรูปภาพที่นี่'}
									</p>
									<p class="text-xs text-gray-400">
										หรือกดปุ่ม "เพิ่มรูป"{isLoggedIn ? ' / "เลือกจากคลัง"' : ''} · PNG · JPG · WEBP · GIF ≤ 5 MB
									</p>
								</div>
							</div>
						{/if}

						{#each myImages as image, idx (image.id)}
							<PoolImageCard
								imageId={image.id}
								index={idx}
								imageUrl={image.url}
								initialAnswer={image.answer}
								initialHints={image.hints}
								locked={isReady}
								canUseLibrary={isLoggedIn}
								onSave={(input) => updatePoolImage(image.id, input)}
								onRemove={() => removePoolImage(image.id)}
								onReplaceFile={(file) => replaceImage(image.id, file)}
								onReplaceFromLibrary={() => openLibrary(image.id)}
								register={registerCard}
							/>
						{/each}

						{#each pendings as pending, idx (pending.id)}
							<div class="flex items-center gap-4 overflow-hidden rounded-2xl border border-primary-100/60 bg-white/80 p-4 shadow-md">
								<span class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary-100 text-xs font-bold text-primary-600">
									{myImages.length + idx + 1}
								</span>
								<div class="relative h-20 w-20 shrink-0 overflow-hidden rounded-xl border border-gray-200 bg-gray-50">
									<img src={pending.preview} alt="" class="h-full w-full object-cover {pending.error ? 'opacity-40' : ''}" />
									{#if !pending.error}
										<div class="absolute inset-0 flex items-center justify-center bg-black/40">
											<svg class="h-5 w-5 animate-spin text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" aria-hidden="true">
												<circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
												<path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
											</svg>
										</div>
									{/if}
								</div>
								{#if pending.error}
									<p class="min-w-0 flex-1 text-sm text-error">เพิ่มรูปไม่สำเร็จ: {pending.error}</p>
									<button
										type="button"
										onclick={() => dropPending(pending.id)}
										class="shrink-0 rounded-lg border border-gray-200 px-3 py-1.5 text-sm font-medium text-gray-600 transition-colors hover:bg-gray-50"
									>
										ปิด
									</button>
								{:else}
									<p class="min-w-0 flex-1 text-sm text-gray-500">กำลังเพิ่มเข้ากองกลาง...</p>
								{/if}
							</div>
						{/each}

						{#if isDragging && (myImages.length > 0 || pendings.length > 0)}
							<div class="flex items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary-400 bg-primary-50 py-6 text-sm font-medium text-primary-500">
								<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
									<polyline points="16 16 12 12 8 16" /><line x1="12" y1="12" x2="12" y2="21" /><path d="M20.39 18.39A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3" />
								</svg>
								วางรูปที่นี่เพื่อเพิ่ม
							</div>
						{/if}
					</section>

					<!-- ── Start / leave (like "สร้างเกม") ──────────────────────────── -->
					<div class="flex flex-col gap-3">
						<p class="text-center text-sm text-gray-500">
							กองกลางมีทั้งหมด {totalImages} รูป · ออนไลน์ {onlineCount} คน
						</p>
						{#if myMissingIndexes.length > 0}
							<div class="flex flex-wrap items-center justify-center gap-1.5 rounded-xl border border-warning bg-white/90 px-4 py-2.5 text-sm text-amber-700">
								<span class="font-medium">รูปที่ยังไม่ได้ใส่คำตอบ:</span>
								{#each myMissingIndexes as position (position)}
									<button
										type="button"
										onclick={() => focusAnswer(position)}
										class="rounded-full bg-warning/25 px-2.5 py-0.5 text-xs font-semibold text-amber-800 transition-colors hover:bg-warning/50"
									>
										รูปที่ {position}
									</button>
								{/each}
							</div>
						{/if}

						{#if isHost}
							{#if others.length > 0}
								<p class="text-center text-xs text-gray-400">พร้อมแล้ว {readyCount} / {others.length} คน</p>
							{/if}
							<button
								type="button"
								onclick={handleStart}
								disabled={!!startBlocker || starting}
								class="w-full rounded-xl bg-primary-500 py-3 text-base font-semibold text-white transition-colors hover:bg-primary-400 active:bg-primary-600 disabled:cursor-not-allowed disabled:bg-btn-primary-disabled"
							>
								{startBlocker || '▶ เริ่มเกม'}
							</button>
						{:else if isReady}
							<div class="flex flex-col items-center gap-1 rounded-xl border border-success/30 bg-success/10 py-3 text-center">
								<span class="text-base font-semibold text-success">✓ คุณพร้อมแล้ว</span>
								<span class="text-xs text-gray-500">รอหัวห้องเริ่มเกม · รูปและคำตอบของคุณถูกล็อกไว้</span>
							</div>
							<button
								type="button"
								onclick={toggleReady}
								disabled={readyBusy}
								class="w-full rounded-xl border border-primary-200 bg-white py-2.5 text-sm font-medium text-primary-600 transition-colors hover:bg-primary-50 disabled:opacity-50"
							>
								ยกเลิกพร้อม (เพื่อแก้ไขรูป)
							</button>
						{:else}
							<button
								type="button"
								onclick={toggleReady}
								disabled={!!readyBlocker || readyBusy}
								class="w-full rounded-xl bg-primary-500 py-3 text-base font-semibold text-white transition-colors hover:bg-primary-400 active:bg-primary-600 disabled:cursor-not-allowed disabled:bg-btn-primary-disabled"
							>
								{readyBusy ? 'กำลังบันทึก...' : readyBlocker || '✋ พร้อม'}
							</button>
							<p class="-mt-1 text-center text-xs text-gray-400">กดพร้อมเพื่อยืนยันรูปและคำตอบชุดนี้ · หัวห้องจะเริ่มเกมได้เมื่อทุกคนพร้อม</p>
						{/if}
						{#if readyError}
							<p class="rounded-lg bg-red-50 px-4 py-2 text-center text-sm text-error">{readyError}</p>
						{/if}
						<button
							type="button"
							onclick={handleLeave}
							class="w-full rounded-xl border border-gray-200 bg-white py-2.5 text-sm font-medium text-gray-600 transition-colors hover:bg-gray-50"
						>
							ออกจากห้อง
						</button>
					</div>
				{:else}
					<a href="/game/multiplayer" class="text-center text-sm text-primary-600 hover:underline">← กลับไปหน้าสร้างห้อง</a>
				{/if}
			</div>
		</div>
	</div>
{/if}

{#if overlayOpen && !showDock}
	<MediaPicker
		title={libraryTarget !== null ? 'เปลี่ยนรูปจากคลัง' : 'เพิ่มรูปจากคลัง'}
		multiple={libraryTarget === null}
		{usedUrls}
		labels={LIBRARY_LABELS}
		onConfirm={(items) => {
			overlayOpen = false;
			onLibraryPick(items);
		}}
		onCancel={() => {
			overlayOpen = false;
			libraryTarget = null;
		}}
	/>
{/if}

<GuestNameModal bind:open={showGuestModal} onConfirm={handleGuestConfirm} onCancel={() => goto('/')} />

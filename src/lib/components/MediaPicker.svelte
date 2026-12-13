<!--
  The user's picture library, laid out like Canva's "Uploads" panel. Two ways to show it:

  • docked (wide screens): a panel that stays open beside the page, like Canva's side panel.
    Clicking a picture uses it at once (onPick). `target` says what for: a new round by
    default, or the game cover / one round's picture after the page asked for that
    (a banner says so; clicking a picture or "ยกเลิก" ends it).
  • overlay (narrower screens): a panel over the page — from the left on tablets, a bottom
    sheet on phones that opens half way, drags up to almost full height and down to close.
    Pictures are selected first, then confirmed (onConfirm); multiple mode keeps click order.

  Pictures sit in justified rows that keep each picture's real shape. New pictures can be
  uploaded from the panel itself: they go into the library straight away.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { fade, fly } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import MediaService from '$lib/data/services/media';
	import type { IMediaItem } from '$lib/data/interface/media';

	type Target = 'rounds' | 'cover' | 'slot';

	let {
		docked = false,
		target = 'rounds',
		title = 'เลือกจากคลังรูป',
		multiple = false,
		usedUrls = [],
		uploadPurpose = 'reveal',
		refreshKey = 0,
		labels = {},
		onPick,
		onCancelTarget,
		onCollapse,
		onConfirm,
		onCancel
	}: {
		/** Stay open beside the page (wide screens) instead of covering it. */
		docked?: boolean;
		/** Docked: what clicking a picture does. */
		target?: Target;
		/** Overlay: heading. */
		title?: string;
		/** Overlay: several pictures can be picked (added as rounds, in click order). */
		multiple?: boolean;
		/** Pictures already in this game: marked so the same picture is not added twice by accident. */
		usedUrls?: string[];
		/** What a picture uploaded from the panel is for. */
		uploadPurpose?: 'reveal' | 'game-thumbnail';
		/** Docked: change it when pictures were uploaded elsewhere on the page, to show them. */
		refreshKey?: number;
		/** Wording for pages other than the game builder (defaults talk about game rounds). */
		labels?: { pick?: string; subtitle?: string; used?: string; slotBanner?: string };
		onPick?: (item: IMediaItem) => void;
		onCancelTarget?: () => void;
		onCollapse?: () => void;
		onConfirm?: (items: IMediaItem[]) => void;
		onCancel?: () => void;
	} = $props();

	const PAGE_SIZE = 40;
	const ACCEPT = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
	const MAX_BYTES = 5 * 1024 * 1024; // same limit as the server
	const TABLET_QUERY = '(min-width: 768px)';

	// ── Library ────────────────────────────────────────────────────────────────
	let items = $state<IMediaItem[]>([]);
	let total = $state(0);
	let page = $state(0);
	let pages = $state(1);
	let loading = $state(false);
	let error = $state('');
	let selected = $state<IMediaItem[]>([]);
	/** Shape (width / height) of pictures whose size the server does not know, measured on load. */
	let measured = $state<Record<string, number>>({});

	const used = $derived(new Set(usedUrls));
	const hasMore = $derived(page < pages);

	async function loadNext() {
		if (loading) return;
		loading = true;
		error = '';
		try {
			const res = await MediaService.list(page + 1, PAGE_SIZE);
			if (res.status !== 'success') throw new Error(res.error ?? 'โหลดคลังรูปไม่สำเร็จ');
			const known = new Set(items.map((i) => i.id));
			items = [...items, ...res.docs.filter((d) => !known.has(d.id))];
			total = res.total;
			pages = res.pages;
			page = res.page;
		} catch (e) {
			error = (e as Error).message || 'โหลดคลังรูปไม่สำเร็จ';
		} finally {
			loading = false;
		}
	}

	/** Puts pictures added since the panel loaded (newest first) at the top, keeping the rest. */
	async function refreshNewest() {
		try {
			const res = await MediaService.list(1, PAGE_SIZE);
			if (res.status !== 'success') return;
			const known = new Set(items.map((i) => i.id));
			const fresh = res.docs.filter((d) => !known.has(d.id));
			if (fresh.length) items = [...fresh, ...items];
			total = res.total;
		} catch {
			// keep what is shown; the next refresh or reload catches up
		}
	}

	let lastRefreshKey: number | undefined;
	$effect(() => {
		const key = refreshKey;
		if (lastRefreshKey === undefined || key === lastRefreshKey) {
			lastRefreshKey = key; // first run: the initial load already has everything
			return;
		}
		lastRefreshKey = key;
		refreshNewest();
	});

	/** Loads the next page when the end of the list scrolls into view. */
	function loadWhenVisible(node: HTMLElement) {
		const io = new IntersectionObserver(
			(entries) => {
				if (entries[0]?.isIntersecting && hasMore && !loading && !error) loadNext();
			},
			{ root: node.closest('[data-scroll-root]'), rootMargin: '240px' }
		);
		io.observe(node);
		return { destroy: () => io.disconnect() };
	}

	// ── Picking ────────────────────────────────────────────────────────────────
	function onTileClick(item: IMediaItem) {
		if (docked) onPick?.(item);
		else toggle(item);
	}

	function toggle(item: IMediaItem) {
		const isSelected = selected.some((s) => s.id === item.id);
		if (multiple) {
			selected = isSelected ? selected.filter((s) => s.id !== item.id) : [...selected, item];
		} else {
			selected = isSelected ? [] : [item];
		}
	}

	function select(item: IMediaItem) {
		if (selected.some((s) => s.id === item.id)) return;
		selected = multiple ? [...selected, item] : [item];
	}

	function orderOf(item: IMediaItem) {
		return docked ? 0 : selected.findIndex((s) => s.id === item.id) + 1;
	}

	function confirm() {
		if (selected.length) onConfirm?.(selected);
	}

	function usageLabel(item: IMediaItem) {
		const parts = [];
		if (item.usedInRounds) parts.push(`ใช้ใน ${item.usedInRounds} รอบ`);
		if (item.usedAsCover) parts.push(`ภาพปก ${item.usedAsCover} เกม`);
		return parts.join(' · ') || 'ยังไม่ได้ใช้';
	}

	const pickHint = $derived(
		target === 'cover' ? 'ใช้เป็นภาพปก' : target === 'slot' ? 'ใช้รูปนี้' : (labels.pick ?? '+ เพิ่มเป็นรอบใหม่')
	);
	const usedLabel = $derived(labels.used ?? 'ในเกมนี้');
	const targetBanner = $derived(
		target === 'cover' ? 'เลือกภาพปก: แตะรูปที่ต้องการ' : target === 'slot' ? (labels.slotBanner ?? 'เปลี่ยนรูปของรอบนี้: แตะรูปที่ต้องการ') : ''
	);

	// ── Justified rows ─────────────────────────────────────────────────────────
	// Each tile's flex-basis is (shape × row height) and it grows in proportion to its shape,
	// so every tile in a row ends up the same height and the row fills the width.
	function shape(width: number | null, height: number | null, fallback?: number) {
		const r = width && height ? width / height : (fallback ?? 1);
		return Math.min(2.2, Math.max(0.55, r)); // very tall / very wide pictures are cropped a little
	}

	function onThumbLoad(item: IMediaItem, e: Event) {
		if (item.width && item.height) return;
		const img = e.currentTarget as HTMLImageElement;
		if (img.naturalWidth && img.naturalHeight) measured[item.id] = img.naturalWidth / img.naturalHeight;
	}

	// ── Upload from the panel ──────────────────────────────────────────────────
	type PendingUpload = { key: number; previewUrl: string; ratio: number };
	let uploads = $state<PendingUpload[]>([]);
	let uploadError = $state('');
	let fileInput = $state<HTMLInputElement>();
	let uploadSeq = 0;

	/** Docked with a cover / one-round target, or overlay in single mode: one picture is enough. */
	const singleUpload = $derived(docked ? target !== 'rounds' : !multiple);

	async function onFiles(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		uploadError = '';
		await Promise.all((singleUpload ? files.slice(0, 1) : files).map(uploadOne));
	}

	async function uploadOne(file: File) {
		if (!ACCEPT.includes(file.type)) {
			uploadError = 'รองรับเฉพาะไฟล์ PNG, JPEG, WebP หรือ GIF';
			return;
		}
		if (file.size > MAX_BYTES) {
			uploadError = `${file.name} ใหญ่เกิน 5 MB`;
			return;
		}
		const key = ++uploadSeq;
		const previewUrl = URL.createObjectURL(file);
		uploads = [{ key, previewUrl, ratio: 1 }, ...uploads];
		// the target may change while uploading: use the one the upload was started for
		const startedFor = target;
		try {
			const item = await MediaService.upload(file, uploadPurpose);
			const ratio = uploads.find((u) => u.key === key)?.ratio;
			if (!(item.width && item.height) && ratio) measured[item.id] = ratio;
			items = [item, ...items.filter((i) => i.id !== item.id)];
			total += 1;
			if (!docked) select(item);
			else if (startedFor !== 'rounds' && startedFor === target) onPick?.(item); // cover / one round: use it
		} catch (err) {
			uploadError = (err as Error).message || 'อัปโหลดไม่สำเร็จ';
		} finally {
			uploads = uploads.filter((u) => u.key !== key);
			URL.revokeObjectURL(previewUrl);
		}
	}

	function onPendingLoad(u: PendingUpload, e: Event) {
		const img = e.currentTarget as HTMLImageElement;
		if (img.naturalWidth && img.naturalHeight) u.ratio = img.naturalWidth / img.naturalHeight;
	}

	// ── Overlay layout: side panel (tablet) / bottom sheet (phone) ─────────────
	let isTablet = $state(typeof window !== 'undefined' && window.matchMedia(TABLET_QUERY).matches);
	let viewportH = $state(typeof window !== 'undefined' ? window.innerHeight : 800);
	const rowH = $derived(docked || isTablet ? 92 : 88);

	const halfH = $derived(Math.round(viewportH * 0.64));
	const fullH = $derived(Math.round(viewportH * 0.94));
	let snap = $state<'half' | 'full'>('half');
	let dragH = $state<number | null>(null);
	const sheetH = $derived(dragH ?? (snap === 'full' ? fullH : halfH));

	let dragStartY = 0;
	let dragStartH = 0;
	let dragDistance = 0;

	function dragStart(e: PointerEvent) {
		if (docked || isTablet || e.button !== 0) return;
		if ((e.target as HTMLElement).closest('button:not([data-sheet-handle])')) return;
		dragStartY = e.clientY;
		dragStartH = sheetH;
		dragDistance = 0;
		dragH = sheetH;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}

	function dragMove(e: PointerEvent) {
		if (dragH === null) return;
		const dy = e.clientY - dragStartY;
		dragDistance = Math.max(dragDistance, Math.abs(dy));
		dragH = Math.max(72, Math.min(fullH, dragStartH - dy));
	}

	function dragEnd() {
		if (dragH === null) return;
		const h = dragH;
		dragH = null;
		if (dragDistance < 6) {
			snap = snap === 'full' ? 'half' : 'full'; // a tap on the handle switches height
		} else if (h < halfH * 0.6) {
			onCancel?.();
		} else {
			snap = h > (halfH + fullH) / 2 ? 'full' : 'half';
		}
	}

	const panelIn = $derived(
		isTablet
			? { x: -440, duration: 240, easing: cubicOut, opacity: 1 }
			: { y: 700, duration: 260, easing: cubicOut, opacity: 1 }
	);

	let panel = $state<HTMLElement>();

	onMount(() => {
		loadNext();
		if (docked) return;
		const mq = window.matchMedia(TABLET_QUERY);
		const onMq = () => (isTablet = mq.matches);
		mq.addEventListener('change', onMq);
		const prevOverflow = document.body.style.overflow;
		document.body.style.overflow = 'hidden'; // the page behind must not scroll with the sheet
		panel?.focus();
		return () => {
			mq.removeEventListener('change', onMq);
			document.body.style.overflow = prevOverflow;
		};
	});

	function handleKey(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		if (!docked) onCancel?.();
		else if (target !== 'rounds') onCancelTarget?.();
	}
</script>

<svelte:window onkeydown={handleKey} bind:innerHeight={viewportH} />

{#snippet uploadButton()}
	<div class="shrink-0 px-4 pb-3 md:px-5">
		<input bind:this={fileInput} type="file" accept={ACCEPT.join(',')} multiple={!singleUpload} class="hidden" onchange={onFiles} />
		<button
			type="button"
			onclick={() => fileInput?.click()}
			class="flex w-full items-center justify-center gap-2 rounded-2xl bg-primary-500 py-2.5 text-sm font-semibold text-white shadow-[0_4px_0_var(--color-primary-600)] transition-all hover:bg-primary-400 active:translate-y-[2px] active:shadow-[0_2px_0_var(--color-primary-600)]"
		>
			<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
				<path d="M12 16V4M7 9l5-5 5 5M5 20h14" />
			</svg>
			อัปโหลดรูป
		</button>
		{#if uploadError}
			<p class="mt-2 text-center text-xs text-red-500" role="alert">{uploadError}</p>
		{/if}
	</div>
{/snippet}

{#snippet library()}
	<div class="flex shrink-0 items-center gap-2 border-b border-primary-100 px-4 md:px-5">
		<span class="-mb-px border-b-2 border-primary-500 pb-2 text-sm font-semibold text-gray-800">รูปภาพ</span>
	</div>

	<div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 md:px-4" data-scroll-root>
		{#if items.length === 0 && uploads.length === 0 && loading}
			<ul class="flex flex-wrap gap-1.5" aria-hidden="true">
				{#each [1, 0.75, 1.4, 0.8, 1.2, 1, 0.7, 1.5, 1, 1.3, 0.8, 1] as r}
					<li style="flex: {r} 1 {r * rowH}px">
						<div class="animate-pulse rounded-xl bg-primary-100/70" style="aspect-ratio: {r}"></div>
					</li>
				{/each}
				<li class="h-0" style="flex: 1000000 1 0px"></li>
			</ul>
		{:else if items.length === 0 && uploads.length === 0 && error}
			<div class="flex flex-col items-center gap-3 py-12 text-center">
				<p class="text-sm text-gray-500">{error}</p>
				<button
					type="button"
					onclick={loadNext}
					class="rounded-full border border-primary-200 px-4 py-1.5 text-sm font-medium text-primary-600 hover:bg-primary-50"
				>
					ลองอีกครั้ง
				</button>
			</div>
		{:else if items.length === 0 && uploads.length === 0}
			<div class="flex flex-col items-center gap-2 px-6 py-10 text-center">
				<div class="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary-50 text-primary-400">
					<svg viewBox="0 0 24 24" class="h-7 w-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
						<rect width="18" height="18" x="3" y="3" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
					</svg>
				</div>
				<p class="text-sm font-medium text-gray-600">ยังไม่มีรูปในคลัง</p>
				<p class="text-xs text-gray-400">กด "อัปโหลดรูป" ด้านบน รูปจะถูกเก็บไว้ที่นี่ ใช้ซ้ำในเกมไหนก็ได้</p>
			</div>
		{:else}
			<ul class="flex flex-wrap gap-1.5">
				{#each uploads as u (u.key)}
					{@const r = shape(null, null, u.ratio)}
					<li class="relative min-w-0" style="flex: {r} 1 {r * rowH}px">
						<div class="relative overflow-hidden rounded-xl bg-gray-100" style="aspect-ratio: {r}">
							<img src={u.previewUrl} alt="" class="h-full w-full object-cover opacity-50" onload={(e) => onPendingLoad(u, e)} />
							<span class="absolute inset-0 flex items-center justify-center">
								<span class="h-6 w-6 animate-spin rounded-full border-[3px] border-white/60 border-t-primary-500"></span>
							</span>
						</div>
					</li>
				{/each}

				{#each items as item (item.id)}
					{@const r = shape(item.width, item.height, measured[item.id])}
					{@const order = orderOf(item)}
					{@const inGame = used.has(item.url)}
					<li class="relative min-w-0" style="flex: {r} 1 {r * rowH}px">
						<button
							type="button"
							onclick={() => onTileClick(item)}
							aria-pressed={docked ? undefined : order > 0}
							aria-label={`${docked ? pickHint : (item.originalName ?? 'รูป')} · ${usageLabel(item)}${inGame ? ` · ${usedLabel}แล้ว` : ''}`}
							title={usageLabel(item)}
							class="group relative block w-full overflow-hidden rounded-xl bg-gray-100 transition-transform focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 focus-visible:ring-offset-2 active:scale-[0.97]"
							style="aspect-ratio: {r}"
						>
							<img
								src={item.posterUrl ?? item.url}
								alt=""
								loading="lazy"
								decoding="async"
								onload={(e) => onThumbLoad(item, e)}
								class="h-full w-full object-cover transition duration-200 group-hover:brightness-90 {inGame && order === 0 ? 'opacity-55' : ''}"
							/>

							{#if order > 0}
								<span class="pointer-events-none absolute inset-0 rounded-xl ring-[3px] ring-primary-500 ring-inset"></span>
								<span
									class="absolute top-1 right-1 flex h-6 min-w-6 items-center justify-center rounded-full bg-primary-500 px-1.5 text-xs font-bold text-white shadow-md ring-2 ring-white"
								>
									{#if multiple}{order}{:else}
										<svg viewBox="0 0 24 24" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>
									{/if}
								</span>
							{/if}

							{#if inGame}
								<span class="absolute top-1 left-1 rounded-full bg-white/90 px-1.5 py-px text-[10px] font-medium text-gray-600 shadow-sm">
									{usedLabel}
								</span>
							{/if}
							{#if item.kind === 'gif'}
								<span class="absolute bottom-1 left-1 rounded bg-black/55 px-1 text-[10px] font-semibold text-white">GIF</span>
							{/if}

							<!-- on hover (pointer devices): what a click does when docked, how much it is used otherwise -->
							<span
								class="pointer-events-none absolute inset-x-0 bottom-0 hidden truncate bg-gradient-to-t from-black/65 to-transparent px-2 pt-4 pb-1 text-left text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100 md:block"
							>
								{docked ? pickHint : usageLabel(item)}
							</span>
						</button>
					</li>
				{/each}
				<!-- keeps the last row at its natural size instead of stretching it -->
				<li class="h-0" style="flex: 1000000 1 0px" aria-hidden="true"></li>
			</ul>

			{#if hasMore}
				{#key page}
					<div use:loadWhenVisible class="flex justify-center py-4">
						{#if loading}
							<span class="h-5 w-5 animate-spin rounded-full border-2 border-primary-200 border-t-primary-500" aria-label="กำลังโหลด"></span>
						{:else if error}
							<button type="button" onclick={loadNext} class="text-xs text-primary-600 underline">
								โหลดไม่สำเร็จ · ลองอีกครั้ง
							</button>
						{/if}
					</div>
				{/key}
			{/if}
		{/if}
	</div>
{/snippet}

{#if docked}
	<section class="flex h-full flex-col bg-white/90 backdrop-blur-md" aria-label="คลังรูป">
		<div class="flex shrink-0 items-start justify-between gap-3 px-5 pt-5 pb-3">
			<div class="min-w-0">
				<h2 class="text-base font-semibold text-gray-900">คลังรูป</h2>
				<p class="mt-0.5 text-xs text-gray-400">
					{#if total}
						รูปของคุณ {total} รูป · {labels.subtitle ?? 'แตะรูปเพื่อเพิ่มลงเกม'}
					{:else if !loading}
						อัปโหลดครั้งเดียว ใช้ซ้ำได้ทุกเกม
					{:else}
						กำลังโหลด…
					{/if}
				</p>
			</div>
			{#if onCollapse}
				<button
					type="button"
					onclick={onCollapse}
					aria-label="ซ่อนคลังรูป"
					title="ซ่อนคลังรูป"
					class="-mt-0.5 -mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600"
				>
					<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
						<path d="m11 17-5-5 5-5M18 17l-5-5 5-5" />
					</svg>
				</button>
			{/if}
		</div>

		{#if targetBanner}
			<div
				class="mx-4 mb-3 flex shrink-0 items-center justify-between gap-2 rounded-2xl bg-primary-50 px-3 py-2 text-xs font-medium text-primary-700 ring-1 ring-primary-200"
				role="status"
				transition:fade={{ duration: 120 }}
			>
				<span>{targetBanner}</span>
				<button type="button" onclick={onCancelTarget} class="shrink-0 rounded-full px-2 py-0.5 text-gray-500 hover:bg-white">
					ยกเลิก
				</button>
			</div>
		{/if}

		{@render uploadButton()}
		{@render library()}
	</section>
{:else}
	<div class="fixed inset-0 z-[70]" role="presentation">
		<!-- backdrop: click closes -->
		<button
			type="button"
			class="absolute inset-0 h-full w-full cursor-default bg-black/35 md:bg-black/20"
			aria-label="ปิดคลังรูป"
			onclick={onCancel}
			transition:fade={{ duration: 180 }}
		></button>

		<div
			bind:this={panel}
			role="dialog"
			aria-modal="true"
			aria-labelledby="media-picker-title"
			tabindex="-1"
			class="absolute inset-x-0 bottom-0 flex flex-col overflow-hidden rounded-t-[1.75rem] bg-white shadow-[0_-8px_30px_rgba(0,0,0,0.12)] outline-none
				md:inset-y-0 md:right-auto md:left-0 md:w-[26rem] md:rounded-t-none md:rounded-r-[1.75rem] md:shadow-[8px_0_30px_rgba(0,0,0,0.12)]"
			style:height={isTablet ? null : `${sheetH}px`}
			style:transition={isTablet || dragH !== null ? 'none' : 'height 240ms cubic-bezier(0.2, 0.8, 0.2, 1)'}
			transition:fly={panelIn}
		>
			<!-- Header (on phones it is also the drag area) -->
			<div
				class="shrink-0 touch-none select-none md:touch-auto md:select-auto"
				onpointerdown={dragStart}
				onpointermove={dragMove}
				onpointerup={dragEnd}
				onpointercancel={dragEnd}
				role="presentation"
			>
				<button
					type="button"
					data-sheet-handle
					class="flex w-full justify-center pt-2.5 pb-1 md:hidden"
					aria-label={snap === 'full' ? 'ย่อแผง' : 'ขยายแผง'}
				>
					<span class="h-1.5 w-10 rounded-full bg-gray-300"></span>
				</button>
				<div class="flex items-start justify-between gap-3 px-4 pt-1 pb-3 md:px-5 md:pt-5">
					<div class="min-w-0">
						<h3 id="media-picker-title" class="text-base font-semibold text-gray-900">{title}</h3>
						<p class="mt-0.5 text-xs text-gray-400">
							{#if total}
								รูปของคุณ {total} รูป · {multiple ? 'เลือกได้หลายรูป ตามลำดับที่กด' : 'เลือก 1 รูป'}
							{:else if !loading}
								อัปโหลดครั้งเดียว ใช้ซ้ำได้ทุกเกม
							{:else}
								กำลังโหลด…
							{/if}
						</p>
					</div>
					<button
						type="button"
						onclick={onCancel}
						aria-label="ปิด"
						class="-mt-0.5 -mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600"
					>
						<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true">
							<path d="M18 6 6 18M6 6l12 12" />
						</svg>
					</button>
				</div>
			</div>

			{@render uploadButton()}
			{@render library()}

			<!-- Footer -->
			<div
				class="flex shrink-0 items-center justify-between gap-3 border-t border-primary-100 bg-primary-50/50 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-5"
			>
				<span class="text-sm text-gray-500">
					{selected.length ? `เลือกแล้ว ${selected.length} รูป` : 'แตะรูปเพื่อเลือก'}
				</span>
				<div class="flex gap-2">
					<button type="button" onclick={onCancel} class="rounded-full px-4 py-2 text-sm text-gray-500 transition-colors hover:bg-gray-100">
						ยกเลิก
					</button>
					<button
						type="button"
						onclick={confirm}
						disabled={selected.length === 0 || uploads.length > 0}
						class="rounded-full bg-primary-500 px-5 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-primary-400 disabled:cursor-not-allowed disabled:opacity-40"
					>
						{multiple ? (selected.length ? `เพิ่ม ${selected.length} รูป` : 'เพิ่มรูป') : 'ใช้รูปนี้'}
					</button>
				</div>
			</div>
		</div>
	</div>
{/if}

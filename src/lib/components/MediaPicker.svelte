<!--
  The user's media library, laid out like Canva's "Uploads" panel. Two ways to show it:

  • docked (wide screens): a panel that stays open beside the page, like Canva's side panel.
    Clicking an item uses it at once (onPick). `target` says what for: a new round by
    default, or the game cover / one round's picture / a quiz question or option after the
    page asked for that (a banner says so; clicking an item or "ยกเลิก" ends it).
  • overlay (narrower screens): a panel over the page — from the left on tablets, a bottom
    sheet on phones that opens half way, drags up to almost full height and down to close.
    Items are selected first, then confirmed (onConfirm); multiple mode keeps click order.

  Defaults to acceptedKinds=['image','gif'] so existing Reveal builders keep identical behavior.
  Passing 'audio' and/or 'youtube' adds the เสียง (upload + AudioRecorder + preview list) and
  YouTube (paste URL + thumbnail preview + library list) tabs. Guests have no library, so they
  only see upload / record / paste-YouTube actions.
-->
<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import { fade, fly } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import MediaService, { MAX_AUDIO_BYTES } from '$lib/data/services/media';
	import { authUserStore } from '$lib/data/stores/authUser';
	import { claimNowPlaying, releaseNowPlaying } from '$lib/data/stores/nowPlaying';
	import AudioRecorder from '$lib/components/media/AudioRecorder.svelte';
	import {
		parseYoutubeId,
		youtubeThumbnailUrl,
		youtubeWatchUrl
	} from '$lib/utils/youtube';
	import { formatBytes, formatDuration } from '$lib/utils/media';
	import type { IMediaItem, IUploadedMedia, LibraryKind } from '$lib/data/interface/media';

	type Target = 'rounds' | 'cover' | 'slot' | 'quiz-question' | 'quiz-option';
	type Tab = 'image' | 'audio' | 'youtube';
	type ImageFilter = 'all' | 'gif';

	let {
		docked = false,
		target = 'rounds',
		title = 'เลือกจากคลังสื่อ',
		multiple = false,
		usedUrls = [],
		uploadPurpose = 'reveal',
		acceptedKinds = ['image', 'gif'],
		refreshKey = 0,
		tabRequest = null,
		focused = false,
		labels = {},
		onPick,
		onCancelTarget,
		onCollapse,
		onConfirm,
		onCancel
	}: {
		/** Stay open beside the page (wide screens) instead of covering it. */
		docked?: boolean;
		/** Docked: what clicking an item does. */
		target?: Target;
		/** Overlay: heading. */
		title?: string;
		/** Overlay: several items can be picked (in click order). */
		multiple?: boolean;
		/** URLs already in this game: marked so the same item is not added twice by accident. */
		usedUrls?: string[];
		/** What an item uploaded from the panel is for. */
		uploadPurpose?: 'reveal' | 'game-thumbnail' | 'quiz';
		/** Which media kinds this picker accepts (defaults to images only for Reveal compatibility). */
		acceptedKinds?: LibraryKind[];
		/** Docked: change it when files were uploaded elsewhere on the page, to show them. */
		refreshKey?: number;
		/** Set to a new object to show that tab. */
		tabRequest?: { tab: Tab } | null;
		/** Docked: tint the panel while it is picking for one particular slot. */
		focused?: boolean;
		/** Wording for pages other than the Reveal builder. */
		labels?: { pick?: string; subtitle?: string; used?: string; slotBanner?: string };
		onPick?: (item: IMediaItem) => void;
		onCancelTarget?: () => void;
		onCollapse?: () => void;
		onConfirm?: (items: IMediaItem[]) => void;
		onCancel?: () => void;
	} = $props();

	const PAGE_SIZE = 40;
	const IMAGE_ACCEPT = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
	const AUDIO_ACCEPT = [
		'audio/mpeg',
		'audio/mp3',
		'audio/mp4',
		'audio/x-m4a',
		'audio/aac',
		'audio/wav',
		'audio/x-wav',
		'audio/webm',
		'audio/ogg'
	];
	const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
	const TABLET_QUERY = '(min-width: 768px)';

	const isGuest = $derived(!$authUserStore.user);
	const acceptsImage = $derived(acceptedKinds.includes('image') || acceptedKinds.includes('gif'));
	const acceptsAudio = $derived(acceptedKinds.includes('audio'));
	const acceptsYoutube = $derived(acceptedKinds.includes('youtube'));
	const availableTabs = $derived<Tab[]>([
		...(acceptsImage ? (['image'] as const) : []),
		...(acceptsAudio ? (['audio'] as const) : []),
		...(acceptsYoutube ? (['youtube'] as const) : [])
	]);
	const isMultiTab = $derived(availableTabs.length > 1);
	const mediaPurpose = $derived(uploadPurpose === 'game-thumbnail' ? 'game-thumbnail' : uploadPurpose);

	let activeTab = $state<Tab>(untrack(() => tabRequest?.tab) ?? 'image');
	let imageFilter = $state<ImageFilter>('all');

	$effect(() => {
		if (!availableTabs.includes(activeTab) && availableTabs.length > 0) {
			activeTab = availableTabs[0];
		}
	});

	function kindsForTab(tab: Tab, filter: ImageFilter): LibraryKind[] {
		if (tab === 'audio') return ['audio'];
		if (tab === 'youtube') return ['youtube'];
		if (filter === 'gif' && acceptedKinds.includes('gif')) return ['gif'];
		const out: LibraryKind[] = [];
		if (acceptedKinds.includes('image')) out.push('image');
		if (acceptedKinds.includes('gif')) out.push('gif');
		return out.length ? out : ['image', 'gif'];
	}

	// ── Per-tab library state ──────────────────────────────────────────────────
	type TabState = {
		items: IMediaItem[];
		total: number;
		page: number;
		pages: number;
		loading: boolean;
		loaded: boolean;
		error: string;
	};

	const emptyTab = (): TabState => ({
		items: [],
		total: 0,
		page: 0,
		pages: 1,
		loading: false,
		loaded: false,
		error: ''
	});

	let tabStates = $state<Record<Tab, TabState>>({
		image: emptyTab(),
		audio: emptyTab(),
		youtube: emptyTab()
	});
	let selected = $state<IMediaItem[]>([]);
	let measured = $state<Record<string, number>>({});
	let searchQuery = $state('');
	let searchTimer: ReturnType<typeof setTimeout> | null = null;

	const current = $derived(tabStates[activeTab]);
	const used = $derived(new Set(usedUrls));
	const hasMore = $derived(current.page < current.pages);

	const visibleItems = $derived(
		activeTab === 'image' && imageFilter === 'gif'
			? current.items.filter((i) => i.kind === 'gif')
			: current.items
	);

	async function loadTabNext(tab: Tab, reset = false) {
		if (isGuest) return;
		const st = tabStates[tab];
		if (st.loading && !reset) return;
		const nextPage = reset ? 1 : st.page + 1;
		tabStates[tab] = {
			...(reset ? emptyTab() : st),
			loading: true,
			error: ''
		};
		try {
			const res = await MediaService.list(nextPage, PAGE_SIZE, {
				kinds: kindsForTab(tab, tab === 'image' ? imageFilter : 'all'),
				q: searchQuery.trim() || undefined
			});
			if (res.status !== 'success') throw new Error(res.error ?? 'โหลดคลังสื่อไม่สำเร็จ');
			const base = reset ? [] : tabStates[tab].items;
			const known = new Set(base.map((i) => i.id));
			tabStates[tab] = {
				items: [...base, ...res.docs.filter((d) => !known.has(d.id))],
				total: res.total,
				pages: res.pages,
				page: res.page,
				loading: false,
				loaded: true,
				error: ''
			};
		} catch (e) {
			tabStates[tab] = {
				...tabStates[tab],
				loading: false,
				loaded: true,
				error: (e as Error).message || 'โหลดคลังสื่อไม่สำเร็จ'
			};
		}
	}

	async function refreshNewest(tab: Tab) {
		if (isGuest) return;
		try {
			const res = await MediaService.list(1, PAGE_SIZE, {
				kinds: kindsForTab(tab, tab === 'image' ? imageFilter : 'all'),
				q: searchQuery.trim() || undefined
			});
			if (res.status !== 'success') return;
			const cur = tabStates[tab];
			const known = new Set(cur.items.map((i) => i.id));
			const fresh = res.docs.filter((d) => !known.has(d.id));
			if (fresh.length) cur.items = [...fresh, ...cur.items];
			cur.total = res.total;
		} catch {
			// keep what is shown
		}
	}

	function switchTab(tab: Tab) {
		if (activeTab === tab) return;
		stopPreviewAudio();
		activeTab = tab;
		if (!isGuest && !tabStates[tab].loaded && !tabStates[tab].loading) {
			loadTabNext(tab, true);
		}
	}

	$effect(() => {
		const request = tabRequest;
		if (request) untrack(() => switchTab(request.tab));
	});

	function setImageFilter(next: ImageFilter) {
		if (imageFilter === next) return;
		imageFilter = next;
		if (!isGuest) loadTabNext('image', true);
	}

	function onSearchInput(e: Event) {
		searchQuery = (e.currentTarget as HTMLInputElement).value;
		if (searchTimer) clearTimeout(searchTimer);
		searchTimer = setTimeout(() => {
			if (!isGuest) loadTabNext(activeTab, true);
		}, 280);
	}

	let lastRefreshKey: number | undefined;
	$effect(() => {
		const key = refreshKey;
		if (lastRefreshKey === undefined || key === lastRefreshKey) {
			lastRefreshKey = key;
			return;
		}
		lastRefreshKey = key;
		// Tabs not opened yet load fresh anyway.
		untrack(() => {
			for (const tab of availableTabs) if (tabStates[tab].loaded) refreshNewest(tab);
		});
	});

	function loadWhenVisible(node: HTMLElement) {
		const io = new IntersectionObserver(
			(entries) => {
				if (entries[0]?.isIntersecting && hasMore && !current.loading && !current.error && !isGuest) {
					loadTabNext(activeTab);
				}
			},
			{ root: node.closest('[data-scroll-root]'), rootMargin: '240px' }
		);
		io.observe(node);
		return { destroy: () => io.disconnect() };
	}

	// ── Removing from the library ──────────────────────────────────────────────
	let removingIds = $state<string[]>([]);
	let removeError = $state('');

	async function removeItem(item: IMediaItem, tab: Tab) {
		const name = item.originalName ? ` "${item.originalName}"` : 'สื่อนี้';
		if (!confirm(`ลบ${name} ออกจากคลังสื่อ?\nเกมที่ใช้อยู่จะยังแสดงได้ตามเดิม`)) return;
		removeError = '';
		removingIds = [...removingIds, item.id];
		try {
			await MediaService.remove(item.id);
			if (playingAudioId === item.id) stopPreviewAudio();
			const st = tabStates[tab];
			st.items = st.items.filter((i) => i.id !== item.id);
			st.total = Math.max(0, st.total - 1);
			// Later items moved up one place: load the current page again so none is skipped.
			st.page = Math.max(0, st.page - 1);
			selected = selected.filter((i) => i.id !== item.id);
		} catch (e) {
			removeError = (e as Error).message || 'ลบสื่อไม่สำเร็จ';
		} finally {
			removingIds = removingIds.filter((id) => id !== item.id);
		}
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

	function confirmSelection() {
		if (selected.length) onConfirm?.(selected);
	}

	function usageLabel(item: IMediaItem) {
		const parts = [];
		if (item.usedInRounds) parts.push(`ใช้ใน ${item.usedInRounds} รอบ`);
		if (item.usedAsCover) parts.push(`ภาพปก ${item.usedAsCover} เกม`);
		return parts.join(' · ') || 'ยังไม่ได้ใช้';
	}

	const isQuizTarget = $derived(target === 'quiz-question' || target === 'quiz-option');
	const pickHint = $derived(
		target === 'cover'
			? 'ใช้เป็นภาพปก'
			: target === 'slot'
				? 'ใช้รูปนี้'
				: target === 'quiz-question'
					? '+ เพิ่มในคำถาม'
					: target === 'quiz-option'
						? '+ เพิ่มในตัวเลือก'
						: (labels.pick ?? '+ เพิ่มเป็นรอบใหม่')
	);
	const usedLabel = $derived(labels.used ?? 'ในเกมนี้');
	const targetBanner = $derived(
		target === 'cover'
			? 'เลือกภาพปก: แตะรูปที่ต้องการ'
			: target === 'slot'
				? (labels.slotBanner ?? 'เปลี่ยนรูปของรอบนี้: แตะรูปที่ต้องการ')
				: target === 'quiz-option'
					? (labels.slotBanner ?? 'เพิ่มสื่อในตัวเลือก: แตะสื่อที่ต้องการ')
					: target === 'quiz-question'
						? (labels.slotBanner ?? 'เพิ่มสื่อในคำถาม: แตะสื่อที่ต้องการ')
						: ''
	);

	// ── Justified rows (image tab) ─────────────────────────────────────────────
	function shape(width: number | null, height: number | null, fallback?: number) {
		const r = width && height ? width / height : (fallback ?? 1);
		return Math.min(2.2, Math.max(0.55, r));
	}

	function onThumbLoad(item: IMediaItem, e: Event) {
		if (item.width && item.height) return;
		const img = e.currentTarget as HTMLImageElement;
		if (img.naturalWidth && img.naturalHeight) measured[item.id] = img.naturalWidth / img.naturalHeight;
	}

	// ── Audio preview (single playback via nowPlaying) ─────────────────────────
	const previewUid = $props.id();
	let previewAudioEl = $state<HTMLAudioElement | null>(null);
	let playingAudioId = $state<string | null>(null);

	function stopPreviewAudio() {
		if (previewAudioEl) {
			previewAudioEl.pause();
		}
		playingAudioId = null;
		releaseNowPlaying(previewUid);
	}

	function toggleAudioPreview(item: IMediaItem, e: MouseEvent) {
		e.stopPropagation();
		if (playingAudioId === item.id) {
			stopPreviewAudio();
			return;
		}
		claimNowPlaying(previewUid, () => {
			if (previewAudioEl) previewAudioEl.pause();
			playingAudioId = null;
		});
		playingAudioId = item.id;
		if (previewAudioEl) {
			previewAudioEl.src = item.url;
			previewAudioEl.play().catch(() => {
				playingAudioId = null;
				releaseNowPlaying(previewUid);
			});
		}
	}

	// ── Uploads (image & audio) ────────────────────────────────────────────────
	type PendingUpload = { key: number; previewUrl: string; ratio: number };
	let uploads = $state<PendingUpload[]>([]);
	let audioPending = $state(0);
	const audioUploading = $derived(audioPending > 0);
	let showRecorder = $state(false);
	let uploadError = $state('');
	let imageFileInput = $state<HTMLInputElement>();
	let audioFileInput = $state<HTMLInputElement>();
	let uploadSeq = 0;

	const singleUpload = $derived(docked ? target !== 'rounds' : !multiple);

	function uploadedToMediaItem(res: IUploadedMedia, originalName: string): IMediaItem {
		return {
			id: res.mediaId ?? `guest-${crypto.randomUUID()}`,
			url: res.url,
			posterUrl: null,
			kind: res.kind,
			purpose: mediaPurpose,
			mime: res.mime,
			originalName,
			width: res.width,
			height: res.height,
			sizeBytes: res.sizeBytes,
			durationMs: res.durationMs,
			externalId: null,
			createdAt: new Date().toISOString(),
			usedInRounds: 0,
			usedAsCover: 0
		};
	}

	function handleNewItem(item: IMediaItem, tab: Tab, startedFor: Target) {
		if (!isGuest) {
			const st = tabStates[tab];
			st.items = [item, ...st.items.filter((i) => i.id !== item.id)];
			st.total += 1;
		}
		if (isGuest) {
			if (docked) onPick?.(item);
			else onConfirm?.([item]);
			return;
		}
		if (!docked) select(item);
		else if (startedFor !== 'rounds' && startedFor === target) onPick?.(item);
	}

	async function onImageFiles(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		uploadError = '';
		await Promise.all((singleUpload ? files.slice(0, 1) : files).map(uploadOneImage));
	}

	async function uploadOneImage(file: File) {
		if (!IMAGE_ACCEPT.includes(file.type)) {
			uploadError = 'รองรับเฉพาะไฟล์ PNG, JPEG, WebP หรือ GIF';
			return;
		}
		if (file.size > MAX_IMAGE_BYTES) {
			uploadError = `${file.name} ใหญ่เกิน 5 MB`;
			return;
		}
		const key = ++uploadSeq;
		const previewUrl = URL.createObjectURL(file);
		uploads = [{ key, previewUrl, ratio: 1 }, ...uploads];
		const startedFor = target;
		try {
			let item: IMediaItem;
			if (uploadPurpose === 'quiz' || isGuest) {
				const res = await MediaService.uploadMedia(file, { purpose: mediaPurpose });
				item = uploadedToMediaItem(res, file.name);
			} else {
				item = await MediaService.upload(file, uploadPurpose);
			}
			const ratio = uploads.find((u) => u.key === key)?.ratio;
			if (!(item.width && item.height) && ratio) measured[item.id] = ratio;
			handleNewItem(item, 'image', startedFor);
		} catch (err) {
			uploadError = (err as Error).message || 'อัปโหลดไม่สำเร็จ';
		} finally {
			uploads = uploads.filter((u) => u.key !== key);
			URL.revokeObjectURL(previewUrl);
		}
	}

	async function onAudioFiles(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		uploadError = '';
		await Promise.all((singleUpload ? files.slice(0, 1) : files).map(uploadOneAudio));
	}

	async function uploadOneAudio(file: File) {
		if (file.size > MAX_AUDIO_BYTES) {
			uploadError = `${file.name} ใหญ่เกิน 10 MB`;
			return;
		}
		if (file.type && !file.type.startsWith('audio/') && !AUDIO_ACCEPT.includes(file.type)) {
			uploadError = `${file.name}: รองรับเฉพาะไฟล์เสียง MP3, M4A, AAC, WAV, WebM หรือ OGG`;
			return;
		}
		const startedFor = target;
		audioPending += 1;
		try {
			const res = await MediaService.uploadMedia(file, { purpose: 'quiz' });
			handleNewItem(uploadedToMediaItem(res, file.name), 'audio', startedFor);
		} catch (err) {
			uploadError = `${file.name}: ${(err as Error).message || 'อัปโหลดไฟล์เสียงไม่สำเร็จ'}`;
		} finally {
			audioPending -= 1;
		}
	}

	function onRecorded(res: IUploadedMedia & { originalName: string }) {
		showRecorder = false;
		uploadError = '';
		const item = uploadedToMediaItem(res, res.originalName);
		handleNewItem(item, 'audio', target);
	}

	function onPendingLoad(u: PendingUpload, e: Event) {
		const img = e.currentTarget as HTMLImageElement;
		if (img.naturalWidth && img.naturalHeight) u.ratio = img.naturalWidth / img.naturalHeight;
	}

	// ── YouTube add ────────────────────────────────────────────────────────────
	let youtubeInput = $state('');
	let youtubeAdding = $state(false);
	let youtubeError = $state('');
	let youtubeWarning = $state('');
	const parsedYoutubeId = $derived(youtubeInput.trim() ? parseYoutubeId(youtubeInput) : null);

	async function submitYoutube(e?: Event) {
		e?.preventDefault();
		youtubeError = '';
		youtubeWarning = '';
		const id = parseYoutubeId(youtubeInput);
		if (!id) {
			youtubeError = 'ลิงก์ YouTube ไม่ถูกต้อง';
			return;
		}
		const startedFor = target;
		if (isGuest) {
			const item: IMediaItem = {
				id: `yt-guest-${id}-${Date.now()}`,
				url: youtubeWatchUrl(id),
				posterUrl: youtubeThumbnailUrl(id),
				kind: 'youtube',
				purpose: 'quiz',
				mime: null,
				originalName: `YouTube (${id})`,
				width: null,
				height: null,
				sizeBytes: null,
				durationMs: null,
				externalId: id,
				createdAt: new Date().toISOString(),
				usedInRounds: 0,
				usedAsCover: 0
			};
			youtubeInput = '';
			handleNewItem(item, 'youtube', startedFor);
			return;
		}

		youtubeAdding = true;
		try {
			const { item, embeddable } = await MediaService.addYoutube(
				youtubeInput.trim(),
				uploadPurpose === 'reveal' ? 'reveal' : 'quiz'
			);
			if (embeddable === false) {
				youtubeWarning = 'เจ้าของคลิปนี้ปิดการฝังวิดีโอนอก YouTube ผู้เล่นอาจต้องกด "เปิดบน YouTube"';
			}
			youtubeInput = '';
			handleNewItem(item, 'youtube', startedFor);
		} catch (err) {
			youtubeError = (err as Error).message || 'เพิ่มคลิป YouTube ไม่สำเร็จ';
		} finally {
			youtubeAdding = false;
		}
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
			snap = snap === 'full' ? 'half' : 'full';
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
		if (!isGuest) loadTabNext(activeTab, true);
		if (docked) return;
		const mq = window.matchMedia(TABLET_QUERY);
		const onMq = () => (isTablet = mq.matches);
		mq.addEventListener('change', onMq);
		const prevOverflow = document.body.style.overflow;
		document.body.style.overflow = 'hidden';
		panel?.focus();
		return () => {
			mq.removeEventListener('change', onMq);
			document.body.style.overflow = prevOverflow;
		};
	});

	onDestroy(() => {
		if (searchTimer) clearTimeout(searchTimer);
		stopPreviewAudio();
	});

	function handleKey(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		if (!docked) onCancel?.();
		else if (target !== 'rounds') onCancelTarget?.();
	}

	const headingLabel = $derived(isMultiTab ? 'คลังสื่อ' : 'คลังรูป');
	const itemNoun = $derived(
		activeTab === 'audio' ? 'ไฟล์เสียง' : activeTab === 'youtube' ? 'คลิป' : 'รูป'
	);
</script>

<svelte:window onkeydown={handleKey} bind:innerHeight={viewportH} />

<!-- Hidden single audio element shared by all preview buttons in the audio tab -->
<audio
	bind:this={previewAudioEl}
	class="hidden"
	onpause={() => {
		playingAudioId = null;
		releaseNowPlaying(previewUid);
	}}
	onended={() => {
		playingAudioId = null;
		releaseNowPlaying(previewUid);
	}}
></audio>

{#snippet topAction()}
	<div class="shrink-0 px-4 pb-3 md:px-5">
		{#if activeTab === 'image'}
			<input
				bind:this={imageFileInput}
				type="file"
				accept={IMAGE_ACCEPT.join(',')}
				multiple={!singleUpload}
				class="hidden"
				onchange={onImageFiles}
			/>
			<button
				type="button"
				onclick={() => imageFileInput?.click()}
				class="flex w-full items-center justify-center gap-2 rounded-2xl bg-primary-500 py-2.5 text-sm font-semibold text-white shadow-[0_4px_0_var(--color-primary-600)] transition-all hover:bg-primary-400 active:translate-y-[2px] active:shadow-[0_2px_0_var(--color-primary-600)]"
			>
				<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<path d="M12 16V4M7 9l5-5 5 5M5 20h14" />
				</svg>
				อัปโหลดรูป
			</button>
		{:else if activeTab === 'audio'}
			<input
				bind:this={audioFileInput}
				type="file"
				accept="audio/*,.mp3,.m4a,.aac,.wav,.webm,.ogg"
				multiple={!singleUpload}
				class="hidden"
				onchange={onAudioFiles}
			/>
			<div class="flex gap-2">
				<button
					type="button"
					onclick={() => audioFileInput?.click()}
					disabled={audioUploading}
					class="flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-primary-500 py-2.5 text-sm font-semibold text-white shadow-[0_4px_0_var(--color-primary-600)] transition-all hover:bg-primary-400 active:translate-y-[2px] active:shadow-[0_2px_0_var(--color-primary-600)] disabled:opacity-50"
				>
					{#if audioUploading}
						<span class="h-4 w-4 animate-spin rounded-full border-2 border-white/60 border-t-white"></span>
						กำลังอัปโหลด{audioPending > 1 ? ` ${audioPending} ไฟล์` : ''}...
					{:else}
						<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
							<path d="M12 16V4M7 9l5-5 5 5M5 20h14" />
						</svg>
						อัปโหลดเสียง
					{/if}
				</button>
				<button
					type="button"
					onclick={() => {
						stopPreviewAudio();
						showRecorder = !showRecorder;
					}}
					class="flex items-center justify-center gap-1.5 rounded-2xl border border-primary-200 bg-primary-50 px-3.5 py-2.5 text-sm font-semibold text-primary-700 transition hover:bg-primary-100"
				>
					<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
						<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
						<path d="M19 10v2a7 7 0 0 1-14 0v-2" />
						<line x1="12" y1="19" x2="12" y2="22" />
					</svg>
					บันทึกเสียง
				</button>
			</div>
			{#if showRecorder}
				<div class="mt-3">
					<AudioRecorder
						purpose={mediaPurpose}
						onUploaded={onRecorded}
						onCancel={() => (showRecorder = false)}
					/>
				</div>
			{/if}
		{:else if activeTab === 'youtube'}
			<form onsubmit={submitYoutube} class="flex flex-col gap-2">
				<div class="flex gap-2">
					<input
						type="url"
						bind:value={youtubeInput}
						placeholder="วางลิงก์ YouTube เช่น youtu.be/..."
						class="min-w-0 flex-1 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 outline-none placeholder:text-gray-400 focus:border-primary-400 focus:ring-2 focus:ring-primary-100"
					/>
					<button
						type="submit"
						disabled={!parsedYoutubeId || youtubeAdding}
						class="shrink-0 rounded-xl bg-primary-500 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-primary-400 disabled:cursor-not-allowed disabled:opacity-45"
					>
						{#if youtubeAdding}
							...
						{:else if isGuest}
							ใช้คลิปนี้
						{:else}
							เพิ่ม
						{/if}
					</button>
				</div>
				{#if parsedYoutubeId}
					<div class="flex items-center gap-2.5 rounded-xl border border-primary-100 bg-primary-50/50 p-2">
						<img
							src={youtubeThumbnailUrl(parsedYoutubeId)}
							alt="ตัวอย่าง YouTube"
							class="h-12 w-20 shrink-0 rounded-lg object-cover"
						/>
						<div class="min-w-0 text-xs text-gray-600">
							<p class="font-medium text-gray-800">พบคลิป YouTube</p>
							<p class="truncate text-gray-400">ID: {parsedYoutubeId}</p>
						</div>
					</div>
				{:else if youtubeInput.trim()}
					<p class="text-xs text-red-500">ลิงก์ YouTube ไม่ถูกต้อง</p>
				{/if}
				{#if youtubeError}
					<p class="text-xs text-red-500" role="alert">{youtubeError}</p>
				{/if}
				{#if youtubeWarning}
					<p class="rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-700" role="status">
						{youtubeWarning}
					</p>
				{/if}
			</form>
		{/if}

		{#if uploadError && activeTab !== 'youtube'}
			<p class="mt-2 text-center text-xs text-red-500" role="alert">{uploadError}</p>
		{/if}
	</div>
{/snippet}

{#snippet removeButton(item: IMediaItem, tab: Tab, position: string)}
	<button
		type="button"
		onclick={() => removeItem(item, tab)}
		disabled={removingIds.includes(item.id)}
		aria-label={`ลบ ${item.originalName ?? 'สื่อ'} ออกจากคลัง`}
		title="ลบออกจากคลัง"
		class="absolute z-10 flex h-7 w-7 items-center justify-center rounded-full bg-white/90 text-gray-500 shadow-sm transition-colors hover:bg-red-500 hover:text-white focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:outline-none disabled:opacity-40 {position}"
	>
		<svg viewBox="0 0 24 24" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
			<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5" />
		</svg>
	</button>
{/snippet}

{#snippet library()}
	<div class="flex shrink-0 items-center justify-between gap-2 border-b border-primary-100 px-4 md:px-5">
		<div class="flex items-center gap-4">
			{#each availableTabs as tab (tab)}
				{@const label = tab === 'image' ? 'รูปภาพ' : tab === 'audio' ? 'เสียง' : 'YouTube'}
				{#if isMultiTab}
					<button
						type="button"
						onclick={() => switchTab(tab)}
						class="-mb-px border-b-2 pb-2 text-sm font-semibold transition-colors {activeTab === tab
							? 'border-primary-500 text-gray-900'
							: 'border-transparent text-gray-400 hover:text-gray-600'}"
					>
						{label}
					</button>
				{:else}
					<span class="-mb-px border-b-2 border-primary-500 pb-2 text-sm font-semibold text-gray-800">
						{label}
					</span>
				{/if}
			{/each}
		</div>

		{#if activeTab === 'image' && acceptedKinds.includes('gif') && !isGuest && isMultiTab}
			<div class="mb-1.5 flex rounded-full bg-gray-100 p-0.5 text-[11px] font-medium">
				<button
					type="button"
					onclick={() => setImageFilter('all')}
					class="rounded-full px-2 py-0.5 transition {imageFilter === 'all'
						? 'bg-white text-gray-800 shadow-xs'
						: 'text-gray-500'}"
				>
					ทั้งหมด
				</button>
				<button
					type="button"
					onclick={() => setImageFilter('gif')}
					class="rounded-full px-2 py-0.5 transition {imageFilter === 'gif'
						? 'bg-white text-gray-800 shadow-xs'
						: 'text-gray-500'}"
				>
					GIF
				</button>
			</div>
		{/if}
	</div>

	{#if !isGuest && isMultiTab}
		<div class="shrink-0 px-4 pt-2.5 md:px-5">
			<input
				type="search"
				value={searchQuery}
				oninput={onSearchInput}
				placeholder="ค้นหาชื่อไฟล์หรือชื่อคลิป..."
				class="w-full rounded-xl border border-gray-200 bg-gray-50/70 px-3 py-1.5 text-xs text-gray-700 outline-none placeholder:text-gray-400 focus:border-primary-300 focus:bg-white"
			/>
		</div>
	{/if}

	<div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 md:px-4" data-scroll-root>
		{#if removeError}
			<p class="mb-2 text-center text-xs text-red-500" role="alert">{removeError}</p>
		{/if}
		{#if isGuest}
			<div class="flex flex-col items-center gap-2 px-6 py-10 text-center">
				<div class="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-50 text-primary-400">
					<svg viewBox="0 0 24 24" class="h-6 w-6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
						<circle cx="12" cy="8" r="4" /><path d="M4 20c0-4 3.6-6 8-6s8 2 8 6" />
					</svg>
				</div>
				<p class="text-sm font-medium text-gray-700">โหมดผู้เยี่ยมชม</p>
				<p class="text-xs text-gray-400">
					อัปโหลดรูป อัปโหลด/บันทึกเสียง หรือวางลิงก์ YouTube ด้านบนเพื่อใช้ในเกมนี้ได้ทันที (เข้าสู่ระบบเพื่อเก็บคลังสื่อใช้ซ้ำ)
				</p>
			</div>
		{:else if visibleItems.length === 0 && uploads.length === 0 && current.loading}
			{#if activeTab === 'image'}
				<ul class="flex flex-wrap gap-1.5" aria-hidden="true">
					{#each [1, 0.75, 1.4, 0.8, 1.2, 1, 0.7, 1.5, 1, 1.3, 0.8, 1] as r}
						<li style="flex: {r} 1 {r * rowH}px">
							<div class="animate-pulse rounded-xl bg-primary-100/70" style="aspect-ratio: {r}"></div>
						</li>
					{/each}
					<li class="h-0" style="flex: 1000000 1 0px"></li>
				</ul>
			{:else}
				<div class="flex flex-col gap-2" aria-hidden="true">
					{#each { length: 4 } as _}
						<div class="h-14 animate-pulse rounded-xl bg-primary-100/60"></div>
					{/each}
				</div>
			{/if}
		{:else if visibleItems.length === 0 && uploads.length === 0 && current.error}
			<div class="flex flex-col items-center gap-3 py-12 text-center">
				<p class="text-sm text-gray-500">{current.error}</p>
				<button
					type="button"
					onclick={() => loadTabNext(activeTab, true)}
					class="rounded-full border border-primary-200 px-4 py-1.5 text-sm font-medium text-primary-600 hover:bg-primary-50"
				>
					ลองอีกครั้ง
				</button>
			</div>
		{:else if visibleItems.length === 0 && uploads.length === 0}
			<div class="flex flex-col items-center gap-2 px-6 py-10 text-center">
				<div class="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary-50 text-primary-400">
					{#if activeTab === 'audio'}
						<svg viewBox="0 0 24 24" class="h-7 w-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
							<path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
						</svg>
					{:else if activeTab === 'youtube'}
						<svg viewBox="0 0 24 24" class="h-7 w-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
							<rect width="20" height="14" x="2" y="5" rx="3" /><path d="m10 9 5 3-5 3V9Z" />
						</svg>
					{:else}
						<svg viewBox="0 0 24 24" class="h-7 w-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
							<rect width="18" height="18" x="3" y="3" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
						</svg>
					{/if}
				</div>
				<p class="text-sm font-medium text-gray-600">
					{#if activeTab === 'audio'}
						ยังไม่มีไฟล์เสียงในคลัง
					{:else if activeTab === 'youtube'}
						ยังไม่มีคลิป YouTube ในคลัง
					{:else}
						ยังไม่มีรูปในคลัง
					{/if}
				</p>
				<p class="text-xs text-gray-400">
					{#if activeTab === 'audio'}
						อัปโหลดหรือบันทึกเสียงด้านบน เก็บไว้ใช้ซ้ำได้ทุกเกม
					{:else if activeTab === 'youtube'}
						วางลิงก์ YouTube ด้านบนเพื่อเพิ่มเข้าคลัง
					{:else}
						กด "อัปโหลดรูป" ด้านบน รูปจะถูกเก็บไว้ที่นี่ ใช้ซ้ำในเกมไหนก็ได้
					{/if}
				</p>
			</div>
		{:else if activeTab === 'image'}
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

				{#each visibleItems as item (item.id)}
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
								<span class="absolute right-1 bottom-1 flex h-6 min-w-6 items-center justify-center rounded-full bg-primary-500 px-1.5 text-xs font-bold text-white shadow-md ring-2 ring-white">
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

							<span class="pointer-events-none absolute inset-x-0 bottom-0 hidden truncate bg-gradient-to-t from-black/65 to-transparent px-2 pt-4 pb-1 text-left text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100 md:block">
								{docked ? pickHint : usageLabel(item)}
							</span>
						</button>
						{@render removeButton(item, 'image', 'top-1 right-1')}
					</li>
				{/each}
				<li class="h-0" style="flex: 1000000 1 0px" aria-hidden="true"></li>
			</ul>
		{:else if activeTab === 'audio'}
			<ul class="flex flex-col gap-2">
				{#each visibleItems as item (item.id)}
					{@const order = orderOf(item)}
					{@const inGame = used.has(item.url)}
					{@const isPlaying = playingAudioId === item.id}
					<li>
						<div
							class="group flex items-center gap-2.5 rounded-2xl border p-2.5 transition {order > 0
								? 'border-primary-400 bg-primary-50/80 ring-1 ring-primary-300'
								: 'border-gray-100 bg-white hover:border-primary-200 hover:bg-primary-50/30'}"
						>
							<button
								type="button"
								onclick={(e) => toggleAudioPreview(item, e)}
								aria-label={isPlaying ? 'หยุดฟังตัวอย่าง' : 'ฟังตัวอย่างเสียง'}
								class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition {isPlaying
									? 'bg-primary-500 text-white'
									: 'bg-primary-50 text-primary-600 hover:bg-primary-100'}"
							>
								{#if isPlaying}
									<svg viewBox="0 0 24 24" class="h-4 w-4" fill="currentColor" aria-hidden="true">
										<rect x="6" y="5" width="4" height="14" rx="1" />
										<rect x="14" y="5" width="4" height="14" rx="1" />
									</svg>
								{:else}
									<svg viewBox="0 0 24 24" class="h-4 w-4 translate-x-px" fill="currentColor" aria-hidden="true">
										<path d="M8 5v14l11-7z" />
									</svg>
								{/if}
							</button>

							<button
								type="button"
								onclick={() => onTileClick(item)}
								class="flex min-w-0 flex-1 flex-col text-left focus:outline-none"
							>
								<span class="truncate text-sm font-medium text-gray-800">
									{item.originalName ?? 'ไฟล์เสียง'}
								</span>
								<span class="flex items-center gap-2 text-[11px] text-gray-400">
									<span>{formatDuration(item.durationMs)}</span>
									{#if item.sizeBytes}
										<span>· {formatBytes(item.sizeBytes)}</span>
									{/if}
									{#if inGame}
										<span class="rounded-full bg-gray-100 px-1.5 text-gray-500">{usedLabel}</span>
									{/if}
								</span>
							</button>

							{#if order > 0}
								<span class="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-primary-500 px-1.5 text-xs font-bold text-white">
									{#if multiple}{order}{:else}✓{/if}
								</span>
							{/if}
							{@render removeButton(item, 'audio', 'static! shrink-0')}
						</div>
					</li>
				{/each}
			</ul>
		{:else if activeTab === 'youtube'}
			<ul class="flex flex-col gap-2">
				{#each visibleItems as item (item.id)}
					{@const order = orderOf(item)}
					{@const inGame = used.has(item.url)}
					<li class="relative">
						<button
							type="button"
							onclick={() => onTileClick(item)}
							class="group flex w-full items-center gap-3 rounded-2xl border p-2 pr-12 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 {order > 0
								? 'border-primary-400 bg-primary-50/80 ring-1 ring-primary-300'
								: 'border-gray-100 bg-white hover:border-primary-200 hover:bg-primary-50/30'}"
						>
							<div class="relative h-14 w-24 shrink-0 overflow-hidden rounded-xl bg-gray-900">
								{#if item.posterUrl || item.externalId}
									<img
										src={item.posterUrl ?? youtubeThumbnailUrl(item.externalId!)}
										alt=""
										loading="lazy"
										class="h-full w-full object-cover"
									/>
								{/if}
								<span class="absolute inset-0 flex items-center justify-center bg-black/20">
									<span class="flex h-6 w-8 items-center justify-center rounded-md bg-[#FF0000]/90 text-white">
										<svg viewBox="0 0 24 24" class="h-3.5 w-3.5" fill="currentColor" aria-hidden="true">
											<path d="M8 5v14l11-7z" />
										</svg>
									</span>
								</span>
							</div>
							<div class="min-w-0 flex-1">
								<p class="line-clamp-2 text-xs font-semibold text-gray-800">
									{item.originalName ?? item.externalId ?? 'YouTube'}
								</p>
								<p class="mt-0.5 text-[11px] text-gray-400">
									YouTube {#if inGame}· {usedLabel}{/if}
								</p>
							</div>
							{#if order > 0}
								<span class="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-primary-500 px-1.5 text-xs font-bold text-white">
									{#if multiple}{order}{:else}✓{/if}
								</span>
							{/if}
						</button>
						{@render removeButton(item, 'youtube', 'top-1/2 right-3 -translate-y-1/2')}
					</li>
				{/each}
			</ul>
		{/if}

		{#if hasMore && !isGuest}
			{#key `${activeTab}-${current.page}`}
				<div use:loadWhenVisible class="flex justify-center py-4">
					{#if current.loading}
						<span class="h-5 w-5 animate-spin rounded-full border-2 border-primary-200 border-t-primary-500" aria-label="กำลังโหลด"></span>
					{:else if current.error}
						<button type="button" onclick={() => loadTabNext(activeTab)} class="text-xs text-primary-600 underline">
							โหลดไม่สำเร็จ · ลองอีกครั้ง
						</button>
					{/if}
				</div>
			{/key}
		{/if}
	</div>
{/snippet}

{#if docked}
	<section
		class="flex h-full flex-col backdrop-blur-md transition-colors {focused
			? 'bg-violet-100/95'
			: 'bg-white/90'}"
		aria-label={headingLabel}
	>
		<div class="flex shrink-0 items-start justify-between gap-3 px-5 pt-5 pb-3">
			<div class="min-w-0">
				<h2 class="text-base font-semibold text-gray-900">{headingLabel}</h2>
				<p class="mt-0.5 text-xs text-gray-400">
					{#if isGuest}
						อัปโหลดหรือวางลิงก์เพื่อเพิ่มลงเกม
					{:else if current.total}
						{itemNoun}ของคุณ {current.total} รายการ · {labels.subtitle ?? (isQuizTarget ? 'แตะสื่อเพื่อเพิ่มลงข้อ' : 'แตะรูปเพื่อเพิ่มลงเกม')}
					{:else if !current.loading}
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
					aria-label="ซ่อนคลังสื่อ"
					title="ซ่อนคลังสื่อ"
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
				class="mx-4 mb-3 flex shrink-0 items-center justify-between gap-2 rounded-2xl px-3 py-2 text-xs font-medium ring-1 {focused
					? 'bg-violet-600 text-white ring-violet-600'
					: 'bg-primary-50 text-primary-700 ring-primary-200'}"
				role="status"
				transition:fade={{ duration: 120 }}
			>
				<span>{targetBanner}</span>
				<button type="button" onclick={onCancelTarget} class="shrink-0 rounded-full px-2 py-0.5 hover:bg-white hover:text-gray-700 {focused
					? 'text-violet-100'
					: 'text-gray-500'}">
					ยกเลิก
				</button>
			</div>
		{/if}

		{@render topAction()}
		{@render library()}
	</section>
{:else}
	<div class="fixed inset-0 z-[70]" role="presentation">
		<button
			type="button"
			class="absolute inset-0 h-full w-full cursor-default bg-black/35 md:bg-black/20"
			aria-label="ปิดคลังสื่อ"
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
							{#if isGuest}
								เพิ่มสื่อได้ทันทีในเกมนี้
							{:else if current.total}
								{itemNoun}ของคุณ {current.total} รายการ · {multiple ? 'เลือกได้หลายรายการ ตามลำดับที่กด' : 'เลือก 1 รายการ'}
							{:else if !current.loading}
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

			{@render topAction()}
			{@render library()}

			{#if !isGuest}
				<div class="flex shrink-0 items-center justify-between gap-3 border-t border-primary-100 bg-primary-50/50 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-5">
					<span class="text-sm text-gray-500">
						{selected.length ? `เลือกแล้ว ${selected.length} รายการ` : `แตะ${itemNoun}เพื่อเลือก`}
					</span>
					<div class="flex gap-2">
						<button type="button" onclick={onCancel} class="rounded-full px-4 py-2 text-sm text-gray-500 transition-colors hover:bg-gray-100">
							ยกเลิก
						</button>
						<button
							type="button"
							onclick={confirmSelection}
							disabled={selected.length === 0 || uploads.length > 0 || audioUploading}
							class="rounded-full bg-primary-500 px-5 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-primary-400 disabled:cursor-not-allowed disabled:opacity-40"
						>
							{multiple ? (selected.length ? `เพิ่ม ${selected.length} รายการ` : 'เพิ่มสื่อ') : isMultiTab ? 'ใช้สื่อนี้' : 'ใช้รูปนี้'}
						</button>
					</div>
				</div>
			{/if}
		</div>
	</div>
{/if}

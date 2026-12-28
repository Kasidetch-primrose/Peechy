<script lang="ts">
	import GameService from '$lib/data/services/game';
	import { authUserStore } from '$lib/data/stores/authUser';
	import type { IGame } from '$lib/data/interface/game';
	import Avatar from '$lib/components/Avatar.svelte';

	const COVER_COLORS = [
		'linear-gradient(135deg, #FFD4A8 0%, #FFAAB0 100%)',
		'linear-gradient(135deg, #FFE4A0 0%, #A8EDCC 100%)',
		'linear-gradient(135deg, #A8D8FF 0%, #D4B8FF 100%)',
		'linear-gradient(135deg, #D4B8FF 0%, #FFE4A0 100%)',
		'linear-gradient(135deg, #FFAAB0 0%, #FFE5DC 100%)',
		'linear-gradient(135deg, #A8EDCC 0%, #A8D8FF 100%)',
		'linear-gradient(135deg, #FFE5DC 0%, #FFD4A8 100%)',
		'linear-gradient(135deg, #A8F0E0 0%, #D4B8FF 100%)'
	];
	const EMOJIS = ['🎮', '🧩', '⚡', '🃏', '🏆', '📝', '🌍', '🎯', '🔥', '💡'];

	const DIFFICULTY_LABEL: Record<string, string> = {
		easy: 'ง่าย',
		medium: 'ปานกลาง',
		hard: 'ยาก'
	};
	const DIFFICULTY_COLOR: Record<string, string> = {
		easy: '#6BCB77',
		medium: '#FFD166',
		hard: '#FF6B6B'
	};

	// compact: a smaller card on phones (below sm) so two fit side by side.
	let {
		game,
		confirmUnlike = false,
		compact = false
	}: { game: IGame; confirmUnlike?: boolean; compact?: boolean } = $props();
	// Unique per card so each card's SVG filter id doesn't clash with the others on the page.
	const uid = $props.id();
	const glassFilterId = `glass-blur-${uid}`;
	let likeLoading = $state(false);
	let liked = $state(false);
	let likes = $state(0);
	let showUnlikeConfirm = $state(false);

	const coverGradient = $derived(COVER_COLORS[game.id % COVER_COLORS.length]);
	const emoji = $derived(EMOJIS[game.id % EMOJIS.length]);
	const difficultyKey = $derived((game.difficulty ?? '').toLowerCase());

	$effect(() => {
		liked = Boolean(game.isLiked);
		likes = game.likes ?? 0;
	});

	async function toggleLike() {
		if (!$authUserStore.accessToken || likeLoading) return;

		likeLoading = true;
		const prevLiked = liked;
		const prevLikes = likes;
		liked = !liked;
		likes = Math.max(0, likes + (liked ? 1 : -1));

		try {
			const res = await GameService.toggleLike(game.id);
			if (res.status === 'success') {
				liked = Boolean(res.liked);
				likes = res.likes ?? likes;
			} else {
				liked = prevLiked;
				likes = prevLikes;
			}
		} catch {
			liked = prevLiked;
			likes = prevLikes;
		} finally {
			likeLoading = false;
		}
	}

	function handleToggleLike(e: MouseEvent) {
		e.preventDefault();
		e.stopPropagation();
		if (confirmUnlike && liked) {
			showUnlikeConfirm = true;
			return;
		}
		toggleLike();
	}

	function confirmUnlikeAction(e: MouseEvent) {
		e.preventDefault();
		e.stopPropagation();
		showUnlikeConfirm = false;
		toggleLike();
	}

	function cancelUnlikeAction(e: MouseEvent) {
		e.preventDefault();
		e.stopPropagation();
		showUnlikeConfirm = false;
	}
</script>

{#snippet cover(decorative: boolean)}
	{#if game.thumbnailUrl}
		<img
			src={game.thumbnailUrl}
			alt={decorative ? '' : game.name}
			class="h-full w-full scale-100 object-cover transition-transform duration-550 ease-[cubic-bezier(0.25,0.46,0.45,0.94)] group-hover:scale-[1.08]"
			style="object-position: {game.thumbnailPositionX ?? 50}% {game.thumbnailPositionY ?? 50}%"
		/>
	{:else}
		<div
			class="flex h-full w-full scale-100 items-center justify-center transition-transform duration-550 ease-[cubic-bezier(0.25,0.46,0.45,0.94)] group-hover:scale-[1.08]"
			style="background: {coverGradient};"
		>
			<span
				class="-translate-y-[3.6rem] text-5xl {compact
					? 'max-sm:-translate-y-[2.125rem] max-sm:text-4xl'
					: ''} [filter:drop-shadow(0_4px_10px_rgba(0,0,0,0.15))]"
				>{emoji}</span
			>
		</div>
	{/if}
{/snippet}

<!-- group lives on the wrapper so hovering the heart keeps the card lifted, and vice versa -->
<div class="group relative block">
	<a
		href={`/game/detail/${game.id}`}
		class="relative block h-76 {compact ? 'max-sm:aspect-[9/10] max-sm:h-auto' : ''} overflow-hidden rounded-2xl [box-shadow:0_4px_16px_-2px_rgba(255,155,115,0.18),0_1px_4px_rgba(0,0,0,0.06)] transition-[translate,scale,box-shadow] duration-350 [transition-timing-function:cubic-bezier(0.34,1.56,0.64,1)] will-change-transform group-hover:-translate-y-1.5 group-hover:scale-[1.02] group-hover:[box-shadow:0_20px_40px_-8px_rgba(255,155,115,0.3),0_4px_12px_rgba(0,0,0,0.08)]"
		aria-label={`เปิดรายละเอียดเกม ${game.name}`}
	>
		<!-- Full-bleed cover. No clip of its own: the card's rounded clip crops both this and the
		     glass panel, so their edges always land on the same pixel. -->
		<div class="absolute inset-0">
			{@render cover(false)}
		</div>

		<!-- Glass blur: a blurred copy of the cover, clipped to the glass panel's area. A backdrop-filter
		     mirrors the image at the card's edges, which leaves the left/right edges visibly sharper;
		     this filter only averages real pixels, so the blur is even edge to edge. -->
		<div
			class="absolute inset-0 z-[5] [clip-path:inset(calc(100%_-_7.2rem)_0_0_0)] {compact
				? 'max-sm:[clip-path:inset(calc(100%_-_4.25rem)_0_0_0)]'
				: ''}"
			aria-hidden="true"
		>
			<div class="h-full w-full" style="filter: url(#{glassFilterId}) saturate(2) brightness(1.1)">
				{@render cover(true)}
			</div>
		</div>

		<!-- Soft edge-fade just above the glass panel -->
		<div
			class="absolute inset-x-0 bottom-[7.2rem] {compact ? 'max-sm:bottom-[4.25rem] max-sm:h-10' : ''} z-1 h-16 bg-gradient-to-b from-transparent to-black/28"
		></div>

		<!-- Game type (always), then difficulty. Each type has its own colour and icon. -->
		<div
			class="absolute top-3 right-14 left-3 z-10 flex flex-wrap items-center gap-1.5 {compact
				? 'max-sm:top-2 max-sm:left-2 max-sm:gap-1'
				: ''}"
		>
			<span
				class="inline-flex items-center gap-1 rounded-full border-2 border-white py-1 pr-2.5 pl-2 text-xs font-bold whitespace-nowrap text-white shadow-[0_3px_10px_rgba(0,0,0,0.28)] {compact
					? 'max-sm:py-0.5 max-sm:pr-2 max-sm:pl-1.5 max-sm:text-[0.65rem]'
					: ''} {game.type === 'quiz' ? 'bg-[#7c4ddb]' : 'bg-[#0f8f7e]'}"
			>
				<svg
					viewBox="0 0 24 24"
					class="h-3.5 w-3.5 {compact ? 'max-sm:h-3 max-sm:w-3' : ''}"
					fill="none"
					stroke="currentColor"
					stroke-width="2.4"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					{#if game.type === 'quiz'}
						<path d="M9 9a3 3 0 1 1 4.5 2.6c-1 .6-1.5 1.2-1.5 2.4" />
						<path d="M12 18.5v.01" />
					{:else}
						<!-- a picture half hidden behind tiles -->
						<rect x="3" y="3" width="8" height="8" rx="1.5" fill="currentColor" />
						<rect x="13" y="3" width="8" height="8" rx="1.5" />
						<rect x="3" y="13" width="8" height="8" rx="1.5" />
						<rect x="13" y="13" width="8" height="8" rx="1.5" fill="currentColor" />
					{/if}
				</svg>
				{game.type === 'quiz' ? 'ควิซ' : 'เปิดป้าย'}
			</span>
			{#if game.type !== 'quiz' && game.difficulty}
				<span
					class="inline-flex items-center gap-1 rounded-full bg-white/90 px-2 py-1 text-[0.68rem] font-bold whitespace-nowrap text-gray-900 shadow-sm {compact
						? 'max-sm:px-1.5 max-sm:py-0.5 max-sm:text-[0.6rem]'
						: ''}"
				>
					<span
						class="h-2 w-2 rounded-full"
						style="background: {DIFFICULTY_COLOR[difficultyKey] ?? '#9ca3af'}"
					></span>
					{DIFFICULTY_LABEL[difficultyKey] ?? game.difficulty}
				</span>
			{/if}
		</div>

		<!-- Glass panel -->
		<div
			class="absolute inset-x-0 bottom-0 z-10 flex h-[7.2rem] flex-col gap-[0.28rem] border-t border-white/35 bg-white/18 px-4 pt-[0.85rem] pb-[0.9rem] {compact
				? 'max-sm:h-[4.25rem] max-sm:gap-[0.15rem] max-sm:px-2.5 max-sm:pt-[0.5rem] max-sm:pb-[0.5rem]'
				: ''}"
		>
			<h3
				class="m-0 animate-rise overflow-hidden text-base {compact ? 'max-sm:text-sm' : ''} leading-tight font-bold text-ellipsis whitespace-nowrap text-gray-900 [animation-delay:0.04s]"
			>
				{game.name}
			</h3>

			{#if game.description}
				<p
					class="m-0 line-clamp-1 animate-rise text-[0.76rem] {compact ? 'max-sm:hidden' : ''} leading-snug text-gray-900/75 [animation-delay:0.09s]"
				>
					{game.description}
				</p>
			{/if}

			<div class="mt-auto flex animate-rise items-center justify-between gap-2 [animation-delay:0.14s]">
				<span
					class="flex shrink-0 items-center gap-1.5 text-[0.73rem] {compact
						? 'max-sm:gap-1 max-sm:text-[0.65rem]'
						: ''} text-gray-900/60"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						width="13"
						height="13"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
						<circle cx="9" cy="7" r="4" />
						<path d="M22 21v-2a4 4 0 0 0-3-3.87" />
						<path d="M16 3.13a4 4 0 0 1 0 7.75" />
					</svg>
					{game.playCount?.toLocaleString() ?? 0} ผู้เล่น
				</span>

				<!-- Creator chip (skipped for games made by guests) -->
				{#if game.creatorUsername}
					<span
						class="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-white/60 bg-white/65 py-[0.2rem] pr-[0.65rem] pl-[0.2rem] text-[0.72rem] font-medium text-gray-700 shadow-[0_2px_8px_rgba(255,155,115,0.25)] backdrop-blur-sm transition-[background-color,scale] duration-200 group-hover:scale-105 group-hover:bg-white/85 {compact
							? 'max-sm:gap-1 max-sm:pr-2 max-sm:pl-[0.15rem] max-sm:text-[0.62rem]'
							: ''}"
						title={game.creatorUsername}
					>
						<Avatar
							url={game.creatorAvatarUrl}
							crop={game.creatorAvatarCrop}
							name={game.creatorUsername.charAt(0)}
							class="h-5 w-5 text-[0.62rem] {compact ? 'max-sm:h-4 max-sm:w-4 max-sm:text-[0.55rem]' : ''}"
						/>
						<span class="truncate">{game.creatorUsername}</span>
					</span>
				{/if}
			</div>
		</div>
	</a>

	<!-- Blur that ignores everything outside the image: blurring treats the outside as transparent,
	     and forcing alpha back to 1 divides that out, so edge pixels average only real image pixels. -->
	<svg class="absolute h-0 w-0" aria-hidden="true">
		<filter id={glassFilterId} color-interpolation-filters="sRGB">
			<feGaussianBlur stdDeviation="20" />
			<feComponentTransfer><feFuncA type="table" tableValues="1 1" /></feComponentTransfer>
		</filter>
	</svg>

	<!-- Like button. It sits on a layer the size of the card that lifts and scales exactly like the
	     card on hover, so the heart stays pinned to the card's corner instead of being left behind. -->
	{#if $authUserStore.user}
		<div
			class="pointer-events-none absolute inset-0 z-20 transition-[translate,scale] duration-350 [transition-timing-function:cubic-bezier(0.34,1.56,0.64,1)] will-change-transform group-hover:-translate-y-1.5 group-hover:scale-[1.02]"
		>
			<button
				type="button"
				onclick={handleToggleLike}
				aria-label={liked ? `ยกเลิกถูกใจเกม ${game.name}` : `ถูกใจเกม ${game.name}`}
				disabled={likeLoading}
				class="pointer-events-auto absolute top-[0.7rem] right-[0.7rem] flex items-center gap-1 rounded-full border-none bg-white/85 px-[0.55rem] py-[0.32rem] text-gray-400 shadow-[0_2px_8px_rgba(0,0,0,0.1)] backdrop-blur-sm transition-[color,scale] duration-200 [transition-timing-function:cubic-bezier(0.34,1.56,0.64,1)] hover:scale-[1.14] hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-50 {liked
					? 'text-red-500'
					: ''}"
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					width="15"
					height="15"
					viewBox="0 0 24 24"
					fill={liked ? 'currentColor' : 'none'}
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<path
						d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"
					/>
				</svg>
				{#if likes > 0}
					<span class="text-[0.68rem] font-semibold text-inherit">{likes.toLocaleString()}</span>
				{/if}
			</button>
		</div>
	{/if}

	<!-- Unlike confirmation modal -->
	{#if showUnlikeConfirm}
		<div
			class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
			role="presentation"
			onclick={cancelUnlikeAction}
		>
			<div
				class="w-1/2 rounded-2xl bg-white p-lg text-center shadow-lg"
				role="dialog"
				aria-modal="true"
				aria-label="ยืนยันการยกเลิกถูกใจ"
				onclick={(e) => e.stopPropagation()}
			>
				<span class="text-4xl">💔</span>
				<p class="mt-md font-semibold text-gray-900">ยกเลิกถูกใจเกมนี้ ?</p>
				<p class="mt-2xs text-sm text-gray-500">
					"{game.name}" จะถูกนำออกจากรายการเกมที่ถูกใจของคุณ
				</p>
				<div class="mt-lg flex gap-sm">
					<button
						type="button"
						onclick={cancelUnlikeAction}
						class="flex-1 rounded-lg border border-gray-200 px-md py-sm text-sm font-medium text-gray-600 transition-colors hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:outline-none"
					>
						ยกเลิก
					</button>
					<button
						type="button"
						onclick={confirmUnlikeAction}
						class="flex-1 rounded-lg bg-red-500 px-md py-sm text-sm font-medium text-white transition-colors hover:bg-red-600 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:outline-none"
					>
						ยืนยัน
					</button>
				</div>
			</div>
		</div>
	{/if}
</div>

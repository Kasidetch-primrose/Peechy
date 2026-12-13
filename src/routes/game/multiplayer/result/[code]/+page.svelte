<script lang="ts">
	import { goto } from '$app/navigation';
	import { multiplayerStore, resetMultiplayerStore } from '$lib/data/stores/multiplayer';
	import { totalScore, type IMultiplayerPlayer } from '$lib/data/interface/multiplayer';

	const players = $derived($multiplayerStore.players);
	const rounds = $derived($multiplayerStore.rounds);
	const selfId = $derived($multiplayerStore.selfId);
	const sortedPlayers = $derived([...players].sort((a, b) => totalScore(b) - totalScore(a)));
	const nameOf = (id: string | null) => players.find((p) => p.id === id)?.name ?? 'ผู้เล่น';

	function best(key: 'guessScore' | 'uploadScore'): IMultiplayerPlayer | null {
		const top = [...players].sort((a, b) => b[key] - a[key])[0];
		return top && top[key] > 0 ? top : null;
	}

	const bestGuesser = $derived(best('guessScore'));
	const bestCreator = $derived(best('uploadScore'));
	// The solved picture that needed the most tiles opened.
	const hardest = $derived(
		[...rounds].filter((r) => r.solverId).sort((a, b) => b.revealed - a.revealed)[0] ?? null
	);

	function handleExit() {
		resetMultiplayerStore();
		goto('/game/multiplayer');
	}
</script>

<svelte:head><title>ผลการแข่งขัน · Peechy</title></svelte:head>

<div
	class="flex min-h-screen flex-col items-center gap-6 bg-linear-to-br from-primary-100/40 via-white to-primary-100/20 px-4 py-10"
>
	<div class="flex flex-col items-center gap-2">
		<span class="text-6xl">🏆</span>
		<h1 class="text-3xl font-bold">จบเกมแล้ว!</h1>
	</div>

	{#if players.length === 0}
		<p class="text-sm text-gray-500">ไม่พบผลของห้องนี้ (อาจรีเฟรชหน้าไปแล้ว)</p>
	{:else}
		<div class="w-full max-w-[36rem] rounded-2xl border border-primary-100 bg-white/80 p-5 shadow-md backdrop-blur-sm">
			<div class="mb-2 flex justify-end gap-4 px-4 text-[11px] font-medium text-gray-400">
				<span class="w-10 text-right">ทาย</span>
				<span class="w-10 text-right">โจทย์</span>
				<span class="w-10 text-right">รวม</span>
			</div>
			<ul class="flex flex-col gap-2">
				{#each sortedPlayers as player, i (player.id)}
					<li
						class="flex items-center justify-between rounded-xl px-4 py-3 {i === 0
							? 'bg-primary-500 text-white'
							: 'bg-primary-100/40 text-gray-800'}"
					>
						<span class="flex min-w-0 items-center gap-2 font-medium">
							<span class="text-sm">#{i + 1}</span>
							<span class="truncate">{player.name}</span>
							{#if player.id === selfId}<span class="text-xs opacity-70">(คุณ)</span>{/if}
							{#if i === 0}🏆{/if}
						</span>
						<span class="flex shrink-0 gap-4 text-sm tabular-nums">
							<span class="w-10 text-right opacity-80">{player.guessScore}</span>
							<span class="w-10 text-right opacity-80">{player.uploadScore}</span>
							<span class="w-10 text-right font-bold">{totalScore(player)}</span>
						</span>
					</li>
				{/each}
			</ul>
		</div>

		<div class="grid w-full max-w-[36rem] gap-3 sm:grid-cols-3">
			<div class="rounded-2xl bg-white/80 p-4 text-center shadow-sm">
				<div class="text-2xl">🎯</div>
				<div class="text-xs text-gray-400">นักทายตัวท็อป</div>
				<div class="truncate text-sm font-semibold text-gray-800">{bestGuesser?.name ?? '-'}</div>
			</div>
			<div class="rounded-2xl bg-white/80 p-4 text-center shadow-sm">
				<div class="text-2xl">🎨</div>
				<div class="text-xs text-gray-400">นักสร้างโจทย์</div>
				<div class="truncate text-sm font-semibold text-gray-800">{bestCreator?.name ?? '-'}</div>
			</div>
			<div class="rounded-2xl bg-white/80 p-4 text-center shadow-sm">
				<div class="text-2xl">🔥</div>
				<div class="text-xs text-gray-400">รูปที่ยากที่สุด</div>
				<div class="truncate text-sm font-semibold text-gray-800">
					{hardest ? `${hardest.answer} (${hardest.revealed} ช่อง)` : '-'}
				</div>
			</div>
		</div>

		{#if rounds.length > 0}
			<div class="w-full max-w-[36rem] rounded-2xl border border-primary-100 bg-white/80 p-5 shadow-sm">
				<h2 class="mb-3 text-sm font-semibold text-gray-700">ทุกรูปในเกมนี้</h2>
				<ul class="flex flex-col gap-2">
					{#each rounds as round (round.imageId)}
						<li class="flex items-center gap-3 rounded-xl bg-primary-100/30 p-2">
							<img src={round.imageUrl} alt={round.answer} class="h-14 w-14 shrink-0 rounded-lg object-cover" />
							<div class="min-w-0 flex-1 text-xs text-gray-500">
								<p class="truncate text-sm font-semibold text-gray-800">{round.answer}</p>
								<p class="truncate">รูปของ {nameOf(round.uploaderId)}</p>
								<p class="truncate">
									{#if round.solverId}
										{nameOf(round.solverId)} ทายถูก (เปิด {round.revealed} ช่อง) +{round.guessScore} · โจทย์
										+{round.uploaderScore}
									{:else}
										ไม่มีใครทายถูก
									{/if}
								</p>
							</div>
						</li>
					{/each}
				</ul>
			</div>
		{/if}
	{/if}

	<button
		type="button"
		onclick={handleExit}
		class="rounded-xl bg-primary-500 px-8 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-primary-400 active:bg-primary-600"
	>
		เล่นอีกครั้ง
	</button>
</div>

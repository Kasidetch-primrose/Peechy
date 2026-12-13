<script lang="ts">
	import type { IRoomConfig, TurnDuration } from '$lib/data/interface/multiplayer';

	// Room-wide rules picked by the host. Everyone else in the lobby sees the same form, greyed out
	// and locked (`editable={false}`) — the server only accepts changes from the host anyway.
	let {
		config,
		editable = true,
		onChange
	}: {
		config: IRoomConfig;
		editable?: boolean;
		onChange: (patch: Partial<IRoomConfig>) => void;
	} = $props();

	const durations: TurnDuration[] = [15, 30, 60];
	const grids = [3, 4, 5, 6];

	// No setting for the reveal limit: it follows the grid, ~60% of the tiles (the server's
	// defaultMaxReveal), and players see it during play as "เปิดแล้ว x/y ช่อง".
	function setGrid(size: number) {
		if (size === config.gridSize) return;
		onChange({ gridSize: size, maxReveal: Math.round(size * size * 0.6) });
	}

	function setMaxImages(value: number) {
		const next = Math.min(10, Math.max(1, value));
		if (next !== config.maxImagesPerPlayer) onChange({ maxImagesPerPlayer: next });
	}

	const chip = (active: boolean) =>
		`flex-1 rounded-xl border py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed ${
			active
				? 'border-primary-500 bg-primary-500 text-white disabled:border-primary-200 disabled:bg-primary-200'
				: 'border-gray-200 bg-white text-gray-600 enabled:hover:border-primary-300 disabled:bg-gray-50 disabled:text-gray-400'
		}`;
	const stepper =
		'h-8 w-8 rounded-full border border-gray-200 bg-white text-gray-600 enabled:hover:border-primary-300 disabled:cursor-not-allowed disabled:bg-gray-50 disabled:text-gray-300';
</script>

<!-- A disabled fieldset locks every control inside it at once. -->
<fieldset disabled={!editable} class="flex min-w-0 flex-col gap-4">
	<div>
		<span class="mb-1.5 block text-sm font-medium text-gray-700">เวลาต่อตา</span>
		<div class="flex gap-2">
			{#each durations as sec (sec)}
				<button
					type="button"
					class={chip(config.turnDurationSec === sec)}
					disabled={!editable}
					onclick={() => onChange({ turnDurationSec: sec })}>{sec} วิ</button
				>
			{/each}
		</div>
	</div>

	<div>
		<span class="mb-1.5 block text-sm font-medium text-gray-700">ขนาดตาราง (ใช้กับทุกรูป)</span>
		<div class="flex gap-2">
			{#each grids as size (size)}
				<button
					type="button"
					class={chip(config.gridSize === size)}
					disabled={!editable}
					onclick={() => setGrid(size)}>{size}×{size}</button
				>
			{/each}
		</div>
	</div>

	<div class="flex items-center justify-between">
		<span class="text-sm font-medium text-gray-700">อัปโหลดได้คนละไม่เกิน</span>
		<div class="flex items-center gap-2">
			<button
				type="button"
				class={stepper}
				onclick={() => setMaxImages(config.maxImagesPerPlayer - 1)}
				aria-label="ลดจำนวนรูป">−</button
			>
			<span class="min-w-[3.5rem] text-center text-sm font-semibold text-gray-700"
				>{config.maxImagesPerPlayer} รูป</span
			>
			<button
				type="button"
				class={stepper}
				onclick={() => setMaxImages(config.maxImagesPerPlayer + 1)}
				aria-label="เพิ่มจำนวนรูป">+</button
			>
		</div>
	</div>
</fieldset>

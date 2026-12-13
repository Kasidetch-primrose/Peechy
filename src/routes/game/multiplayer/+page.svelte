<script lang="ts">
	import { goto } from '$app/navigation';
	import { authUserStore } from '$lib/data/stores/authUser';
	import { multiplayerStore, connect, createRoom } from '$lib/data/stores/multiplayer';
	import { getGuestId, saveGuestName } from '$lib/utils/guest-identity';
	import GuestNameModal from '$lib/components/GuestNameModal.svelte';
	import RoomConfigForm from '$lib/components/multiplayer/RoomConfigForm.svelte';
	import type { IRoomConfig } from '$lib/data/interface/multiplayer';

	let config = $state<IRoomConfig>({ turnDurationSec: 30, gridSize: 5, maxReveal: 25, maxImagesPerPlayer: 3 });
	let joinCode = $state('');
	let creating = $state(false);
	let error = $state('');
	let showGuestModal = $state(false);
	let pending: 'create' | null = null;

	async function proceedCreate(id: string, name: string) {
		creating = true;
		error = '';
		connect(id, name);
		const code = await createRoom(config);
		creating = false;
		if (code) goto(`/game/multiplayer/lobby/${code}`);
		else error = $multiplayerStore.error || 'สร้างห้องไม่สำเร็จ ลองอีกครั้ง';
	}

	function handleCreate() {
		const user = $authUserStore.user;
		if (user) {
			void proceedCreate(String(user.id), user.username);
			return;
		}
		pending = 'create';
		showGuestModal = true;
	}

	async function handleGuestConfirm(name: string) {
		saveGuestName(name);
		if (pending !== 'create') return;
		pending = null;
		try {
			await proceedCreate(await getGuestId(), name);
		} catch (e) {
			creating = false;
			error = (e as Error).message;
		}
	}

	function handleJoin(e: SubmitEvent) {
		e.preventDefault();
		const code = joinCode.trim();
		if (!/^\d{5}$/.test(code)) {
			error = 'รหัสห้องต้องเป็นตัวเลข 5 หลัก';
			return;
		}
		goto(`/game/multiplayer/lobby/${code}`);
	}
</script>

<svelte:head><title>เล่นหลายคน · Peechy</title></svelte:head>

<div
	class="flex min-h-screen flex-col items-center gap-6 bg-linear-to-br from-primary-100/40 via-white to-primary-100/20 px-4 py-10"
>
	<div class="flex max-w-[36rem] flex-col items-center gap-2 text-center">
		<span class="text-5xl">👥🖼️</span>
		<h1 class="text-2xl font-bold text-gray-800">เปิดป้ายทายภาพ · เล่นหลายคน</h1>
		<p class="text-sm text-gray-500">
			ทุกคนอัปโหลดรูปของตัวเองเข้ากองกลาง แล้วผลัดกันเปิดป้ายทายรูปของเพื่อน
		</p>
	</div>

	<ul
		class="flex w-full max-w-[36rem] flex-col gap-2 rounded-2xl border border-primary-100 bg-white/80 p-5 text-sm text-gray-600 shadow-sm"
	>
		<li>🎨 อัปโหลดรูปพร้อมคำตอบและคำใบ้ได้ตามจำนวนที่หัวห้องกำหนด (ไม่บังคับ)</li>
		<li>🔄 ทุกคนวนเปิดป้ายและทายทีละตา — <b>เจ้าของรูปจะไม่ได้เล่นรอบรูปของตัวเอง</b></li>
		<li>🏆 ทายถูกเร็วได้คะแนนเยอะ · รูปของคุณยิ่งยากแต่ยังมีคนทายได้ ยิ่งได้คะแนนโจทย์</li>
	</ul>

	<div class="w-full max-w-[36rem] rounded-2xl border border-primary-100 bg-white/80 p-5 shadow-sm">
		<h2 class="mb-4 text-sm font-semibold text-gray-700">สร้างห้องใหม่</h2>
		<RoomConfigForm {config} onChange={(patch) => (config = { ...config, ...patch })} />
		<button
			type="button"
			onclick={handleCreate}
			disabled={creating}
			class="mt-5 w-full rounded-xl bg-primary-500 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-primary-400 active:bg-primary-600 disabled:bg-btn-primary-disabled"
		>
			{creating ? 'กำลังสร้างห้อง...' : 'สร้างห้อง'}
		</button>
	</div>

	<form
		onsubmit={handleJoin}
		class="flex w-full max-w-[36rem] gap-2 rounded-2xl border border-primary-100 bg-white/80 p-3 shadow-sm"
	>
		<input
			type="text"
			inputmode="numeric"
			maxlength="5"
			bind:value={joinCode}
			placeholder="มีรหัสห้องแล้ว? ใส่ 5 หลัก"
			class="flex-1 rounded-xl bg-transparent px-3 text-sm outline-none"
		/>
		<button
			type="submit"
			class="rounded-xl border border-primary-500 px-5 py-2 text-sm font-semibold text-primary-600 hover:bg-primary-100"
			>เข้าร่วม</button
		>
	</form>

	{#if error}
		<p class="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-600">{error}</p>
	{/if}
</div>

<GuestNameModal bind:open={showGuestModal} onConfirm={handleGuestConfirm} onCancel={() => (pending = null)} />

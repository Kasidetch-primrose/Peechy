<script lang="ts">
	import { goto } from '$app/navigation';
	import { authUserStore } from '$lib/data/stores/authUser';
	import { multiplayerStore, connect, createRoom } from '$lib/data/stores/multiplayer';
	import { getGuestId, saveGuestName } from '$lib/utils/guest-identity';
	import GuestNameModal from '$lib/components/GuestNameModal.svelte';
	import RoomConfigForm from '$lib/components/multiplayer/RoomConfigForm.svelte';
	import type { IRoomConfig } from '$lib/data/interface/multiplayer';

	let config = $state<IRoomConfig>({
		turnDurationSec: 30,
		gridSize: 5,
		maxReveal: 25,
		maxImagesPerPlayer: 3
	});
	let joinCode = $state('');
	let creating = $state(false);
	let error = $state('');
	let joinError = $state('');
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

	// "12345" is a guess-game room; "D12345" is a Draw Together room.
	const isValidCode = $derived(/^D?\d{5}$/.test(joinCode));

	function handleCodeInput(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const typed = input.value.toUpperCase().replace(/[^D0-9]/g, '');
		joinCode = (typed.startsWith('D') ? 'D' : '') + typed.replace(/D/g, '').slice(0, 5);
		input.value = joinCode;
		joinError = '';
	}

	function handleJoin(e: SubmitEvent) {
		e.preventDefault();
		if (!isValidCode) {
			joinError = 'รหัสห้องต้องเป็นตัวเลข 5 หลัก';
			return;
		}
		goto(
			joinCode.startsWith('D') ? `/game/draw/${joinCode}` : `/game/multiplayer/lobby/${joinCode}`
		);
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

	<!-- Create on the left, join on the right; stacked on small screens -->
	<div class="flex w-full max-w-4xl flex-col gap-5 md:flex-row md:items-stretch md:gap-6">
		<section
			class="min-w-0 flex-1 rounded-2xl border border-primary-100 bg-white/80 p-5 shadow-sm"
			aria-labelledby="create-title"
		>
			<h2 id="create-title" class="mb-4 text-base font-bold text-gray-800">สร้างห้องใหม่</h2>
			<RoomConfigForm {config} onChange={(patch) => (config = { ...config, ...patch })} />
			<button
				type="button"
				onclick={handleCreate}
				disabled={creating}
				class="mt-5 w-full cursor-pointer rounded-xl bg-primary-500 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-primary-400 active:bg-primary-600 disabled:cursor-default disabled:bg-btn-primary-disabled"
			>
				{creating ? 'กำลังสร้างห้อง...' : 'สร้างห้อง'}
			</button>
			{#if error}
				<p class="mt-3 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-600" role="alert">{error}</p>
			{/if}
		</section>

		<div class="flex items-center gap-3 md:flex-col" aria-hidden="true">
			<span class="h-px flex-1 bg-primary-300 md:h-auto md:w-px"></span>
			<span class="text-sm font-medium text-gray-400">หรือ</span>
			<span class="h-px flex-1 bg-primary-300 md:h-auto md:w-px"></span>
		</div>

		<section
			class="flex min-w-0 flex-1 flex-col justify-center rounded-2xl border border-primary-100 bg-white/80 p-5 shadow-sm"
			aria-labelledby="join-title"
		>
			<form onsubmit={handleJoin} class="flex flex-col gap-3">
				<div class="flex flex-col items-center gap-1 text-center">
					<span class="text-4xl" aria-hidden="true">🔑</span>
					<h2 id="join-title" class="text-base font-bold text-gray-800">เข้าร่วมห้อง</h2>
					<p class="text-sm text-gray-500">ใส่รหัสห้องที่ได้จากเพื่อน</p>
				</div>
				<label for="room-code" class="text-xs font-semibold text-gray-600">รหัสห้อง</label>
				<input
					id="room-code"
					type="text"
					autocomplete="off"
					maxlength="6"
					value={joinCode}
					oninput={handleCodeInput}
					placeholder="12345"
					aria-invalid={joinError !== ''}
					class="-mt-2 w-full min-w-0 rounded-xl border-2 border-primary-300 bg-white px-3 py-4 text-center font-mono text-3xl font-bold tracking-[0.35em] text-gray-900 shadow-inner transition outline-none placeholder:text-gray-200 hover:border-primary-500 focus:border-primary-500 focus:ring-4 focus:ring-primary-100"
				/>
				{#if joinError}
					<p class="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-600" role="alert">
						{joinError}
					</p>
				{/if}
				<button
					type="submit"
					disabled={!isValidCode}
					class="w-full cursor-pointer rounded-xl bg-primary-500 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-primary-400 active:bg-primary-600 disabled:cursor-default disabled:bg-btn-primary-disabled"
				>
					เข้าร่วม
				</button>
			</form>
		</section>
	</div>
</div>

<GuestNameModal
	bind:open={showGuestModal}
	onConfirm={handleGuestConfirm}
	onCancel={() => (pending = null)}
/>

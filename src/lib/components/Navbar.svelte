<script lang="ts">
	import { goto } from '$app/navigation';
	import { slide } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import logo from '$lib/assets/logo.png';
	import AuthService from '$lib/data/services/auth';
	import { authUserStore } from '$lib/data/stores/authUser';
	import { connect, joinRoom } from '$lib/data/stores/multiplayer';
	import { saveGuestName, getGuestId, type PlayerIdentity } from '$lib/utils/guest-identity';
	import GuestNameModal from '$lib/components/GuestNameModal.svelte';
	import Avatar from '$lib/components/Avatar.svelte';

	let mobileMenuOpen = $state(false);
	let joinCode = $state('');
	let joining = $state(false);
	let showGuestModal = $state(false);

	async function proceedJoin(identity: PlayerIdentity) {
		const code = joinCode.trim();
		joining = true;
		connect(identity.id, identity.name);
		const ok = await joinRoom(code);
		joining = false;
		if (ok) {
			joinCode = '';
			mobileMenuOpen = false;
			goto(`/game/multiplayer/lobby/${code}`);
		}
	}

	const isDrawCode = (c: string) => /^d\d{5}$/i.test(c);
	const isValidCode = (c: string) => /^\d{5}$/.test(c) || isDrawCode(c);

	async function handleJoinRoom() {
		const code = joinCode.trim();
		if (!isValidCode(code)) return;
		// One box, two kinds of rooms: "D12345" (any case) is a Draw Together room,
		// plain digits are a guess-game room.
		if (isDrawCode(code)) {
			joinCode = '';
			mobileMenuOpen = false;
			goto(`/game/draw/${code.toUpperCase()}`);
			return;
		}
		const user = $authUserStore.user;
		if (user) {
			await proceedJoin({ id: String(user.id), name: user.username });
			return;
		}
		// Guests are always prompted for a nickname, even if they've played before.
		showGuestModal = true;
	}

	async function handleGuestConfirm(name: string) {
		saveGuestName(name);
		try {
			await proceedJoin({ id: await getGuestId(), name });
		} catch {
			joining = false;
		}
	}

	type NavItem =
		| { href: string; label: string }
		| { label: string; children: { href: string; label: string }[] };

	const navLinks: NavItem[] = [
		{ href: '/', label: 'หน้าหลัก' },
		{ href: '/game/create', label: 'สร้างเกม' },
		{
			label: 'เล่นเกม',
			children: [
				{ href: '/games', label: 'ทั้งหมด' },
				{ href: '/games?type=reveal', label: 'เปิดป้ายทายภาพ' },
				{ href: '/games?type=quiz', label: 'ตอบคำถาม' }
			]
		},
		{ href: '/game/multiplayer', label: 'เล่นหลายคน' },
		{ href: '/artworks', label: 'วาดรูปด้วยกัน' }
	];

	// Which desktop dropdown is open (by label), null = none.
	let openMenu = $state<string | null>(null);
	// Which mobile group is expanded.
	let openMobileGroup = $state<string | null>(null);

	async function handleLogout() {
		const { user, accessToken, refreshToken } = $authUserStore;

		if (user) {
			await AuthService.logout(accessToken, refreshToken);
		}

		authUserStore.set({ accessToken: '', refreshToken: '', user: null });
		mobileMenuOpen = false;
		goto('/auth/login');
	}
</script>

<svelte:window
	onclick={() => (openMenu = null)}
	onkeydown={(e) => e.key === 'Escape' && (openMenu = null)}
/>

<header
	class="sticky top-0 z-50 border-b border-primary-200/60 bg-primary-100/80 shadow-sm shadow-primary-200/40 backdrop-blur-md"
>
	<nav class="mx-auto flex max-w-[90rem] items-center justify-between px-lg py-sm">
		<!-- Logo -->
		<a
			href="/"
			class="flex items-center gap-sm text-xl font-bold text-primary-500
                   focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:outline-none"
		>
			<img src={logo} alt="Peechy logo" class="h-8 w-8 object-contain" />
			Peechy 🍑
		</a>

		<!-- Desktop links -->
		<ul class="hidden items-center gap-sm lg:flex" role="list">
			{#each navLinks as link}
				<li class="flex">
					{#if 'children' in link}
						<div class="relative">
							<button
								type="button"
								aria-haspopup="menu"
								aria-expanded={openMenu === link.label}
								onclick={(e) => {
									e.stopPropagation();
									openMenu = openMenu === link.label ? null : link.label;
								}}
								class="flex items-center gap-1 rounded-full px-sm py-xs text-sm font-medium whitespace-nowrap text-gray-700 transition-colors hover:bg-primary-100 hover:text-primary-500 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:outline-none"
							>
								{link.label}
								<svg
									class="h-3 w-3 transition-transform {openMenu === link.label ? 'rotate-180' : ''}"
									viewBox="0 0 20 20"
									fill="currentColor"
									aria-hidden="true"
								>
									<path d="M5.5 7.5 10 12l4.5-4.5-1.4-1.4L10 9.2 6.9 6.1z" />
								</svg>
							</button>
							{#if openMenu === link.label}
								<ul
									role="menu"
									class="absolute top-full left-0 z-50 mt-2 min-w-44 overflow-hidden rounded-2xl border border-primary-200 bg-white p-1 shadow-lg shadow-primary-200/40"
									transition:slide={{ duration: 150, easing: cubicOut }}
								>
									{#each link.children as child}
										<li role="none">
											<a
												role="menuitem"
												href={child.href}
												onclick={() => (openMenu = null)}
												class="block rounded-xl px-md py-xs text-sm font-medium whitespace-nowrap text-gray-700 hover:bg-primary-100 hover:text-primary-500"
											>
												{child.label}
											</a>
										</li>
									{/each}
								</ul>
							{/if}
						</div>
					{:else}
						<a
							href={link.href}
							class="rounded-full px-sm py-xs text-sm font-medium whitespace-nowrap text-gray-700 transition-colors hover:bg-primary-100 hover:text-primary-500 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:outline-none"
						>
							{link.label}
						</a>
					{/if}
				</li>
			{/each}
		</ul>

		<!-- Desktop CTA -->
		<div class="hidden items-center gap-sm lg:flex">
			<!-- Join multiplayer room by code -->
			<div
				class="flex items-center overflow-hidden rounded-full border border-primary-300 bg-white"
			>
				<input
					type="text"
					bind:value={joinCode}
					maxlength="6"
					placeholder="รหัสห้อง"
					class="w-36 bg-transparent px-3 py-1.5 text-sm text-gray-700 outline-none placeholder:text-gray-400"
					onkeydown={(e) => e.key === 'Enter' && handleJoinRoom()}
				/>
				<button
					type="button"
					onclick={handleJoinRoom}
					disabled={joining || !isValidCode(joinCode.trim())}
					class="flex shrink-0 items-center justify-center bg-primary-500 px-3 py-1.5 text-sm font-medium whitespace-nowrap text-white transition-colors hover:bg-primary-400 disabled:cursor-not-allowed disabled:bg-btn-primary-disabled"
				>
					{#if joining}
						<svg class="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
							<circle
								class="opacity-25"
								cx="12"
								cy="12"
								r="10"
								stroke="currentColor"
								stroke-width="4"
							/>
							<path
								class="opacity-75"
								fill="currentColor"
								d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
							/>
						</svg>
					{:else}
						เข้าร่วม
					{/if}
				</button>
			</div>
			{#if $authUserStore.user}
				<div class="flex items-center gap-3">
					{#if $authUserStore.user.isAdmin}
						<a
							href="/admin"
							class="rounded-full border border-primary-300 bg-white px-md py-xs text-sm font-medium whitespace-nowrap text-primary-600
                                   hover:bg-primary-100 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:outline-none"
						>
							CMS
						</a>
					{/if}
					<a
						href={`/profile/${$authUserStore.user.id}`}
						class="flex items-center gap-2 rounded-full border border-primary-300 bg-primary-100 py-1 pr-3 pl-1 text-sm text-primary-600
                               hover:bg-primary-200 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:outline-none"
					>
						<Avatar
							url={$authUserStore.user.avatarUrl}
							crop={$authUserStore.user.avatarCrop}
							name={$authUserStore.user.username}
							class="h-6 w-6 text-[0.65rem]"
						/>
						<span class="font-medium">{$authUserStore.user.username}</span>
					</a>
					<button
						type="button"
						onclick={handleLogout}
						class="rounded-full border border-red-200 px-md py-xs text-sm font-medium text-red-500 transition-colors hover:bg-red-50 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:outline-none"
					>
						ออกจากระบบ
					</button>
				</div>
			{:else}
				<a
					href="/auth/login"
					class="rounded-full border border-primary-500 px-md py-xs text-sm font-medium text-primary-500
                       transition-colors hover:bg-primary-100
                       focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:outline-none"
				>
					เข้าสู่ระบบ
				</a>
				<a
					href="/auth/register"
					class="rounded-full bg-primary-500 px-md py-xs text-sm font-medium text-white
                       transition-colors hover:bg-primary-400 focus-visible:ring-2
                       focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:outline-none active:bg-primary-600"
				>
					สมัครสมาชิก
				</a>
			{/if}
		</div>

		<!-- Mobile hamburger -->
		<button
			class="flex items-center justify-center rounded-full p-xs text-primary-500 transition-colors
                   hover:bg-primary-100 focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none lg:hidden"
			onclick={() => (mobileMenuOpen = !mobileMenuOpen)}
			aria-label="Toggle menu"
			aria-expanded={mobileMenuOpen}
		>
			<!-- Three bars that morph into an X -->
			<span class="relative block h-[22px] w-[22px]" aria-hidden="true">
				{#each ['top-[5px]', 'top-[10px]', 'top-[15px]'] as pos, i}
					<span
						class="absolute left-[3px] h-0.5 w-4 rounded-full bg-current transition-all duration-300 ease-out {pos}
							{mobileMenuOpen
							? i === 0
								? 'translate-y-[5px] rotate-45'
								: i === 1
									? 'scale-x-0 opacity-0'
									: '-translate-y-[5px] -rotate-45'
							: ''}"
					></span>
				{/each}
			</span>
		</button>
	</nav>

	<!-- Mobile menu -->
	{#if mobileMenuOpen}
		<div
			class="border-t border-primary-200/60 bg-primary-100/90 px-lg py-md backdrop-blur-md lg:hidden"
			transition:slide={{ duration: 280, easing: cubicOut }}
		>
			<ul class="flex flex-col gap-md" role="list">
				{#each navLinks as link}
					<li>
						{#if 'children' in link}
							<button
								type="button"
								aria-expanded={openMobileGroup === link.label}
								onclick={() =>
									(openMobileGroup = openMobileGroup === link.label ? null : link.label)}
								class="flex w-full items-center justify-between rounded-full px-sm py-xs text-sm font-medium text-gray-700 hover:bg-primary-100 hover:text-primary-500"
							>
								{link.label}
								<svg
									class="h-3 w-3 transition-transform {openMobileGroup === link.label
										? 'rotate-180'
										: ''}"
									viewBox="0 0 20 20"
									fill="currentColor"
									aria-hidden="true"
								>
									<path d="M5.5 7.5 10 12l4.5-4.5-1.4-1.4L10 9.2 6.9 6.1z" />
								</svg>
							</button>
							{#if openMobileGroup === link.label}
								<ul
									class="mt-1 flex flex-col gap-1 pl-md"
									transition:slide={{ duration: 180, easing: cubicOut }}
								>
									{#each link.children as child}
										<li>
											<a
												href={child.href}
												class="block rounded-full px-sm py-xs text-sm text-gray-600 hover:bg-primary-100 hover:text-primary-500"
												onclick={() => (mobileMenuOpen = false)}
											>
												{child.label}
											</a>
										</li>
									{/each}
								</ul>
							{/if}
						{:else}
							<a
								href={link.href}
								class="block rounded-full px-sm py-xs text-sm font-medium text-gray-700 hover:bg-primary-100 hover:text-primary-500"
								onclick={() => (mobileMenuOpen = false)}
							>
								{link.label}
							</a>
						{/if}
					</li>
				{/each}
				<li>
					<div
						class="flex items-center overflow-hidden rounded-full border border-primary-300 bg-white"
					>
						<input
							type="text"
							bind:value={joinCode}
							maxlength="6"
							placeholder="รหัสห้อง"
							class="w-full min-w-0 bg-transparent px-3 py-2 text-sm text-gray-700 outline-none placeholder:text-gray-400"
							onkeydown={(e) => e.key === 'Enter' && handleJoinRoom()}
						/>
						<button
							type="button"
							onclick={handleJoinRoom}
							disabled={joining || !isValidCode(joinCode.trim())}
							class="flex shrink-0 items-center justify-center bg-primary-500 px-3 py-2 text-sm font-medium whitespace-nowrap text-white transition-colors hover:bg-primary-400 disabled:cursor-not-allowed disabled:bg-btn-primary-disabled"
						>
							{#if joining}
								<svg
									class="h-4 w-4 animate-spin"
									viewBox="0 0 24 24"
									fill="none"
									aria-hidden="true"
								>
									<circle
										class="opacity-25"
										cx="12"
										cy="12"
										r="10"
										stroke="currentColor"
										stroke-width="4"
									/>
									<path
										class="opacity-75"
										fill="currentColor"
										d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
									/>
								</svg>
							{:else}
								เข้าร่วม
							{/if}
						</button>
					</div>
				</li>
				<li class="border-t border-primary-200/50 pt-md">
					{#if $authUserStore.user}
						<div class="flex flex-col gap-2">
							<div
								class="flex items-center gap-2 rounded-2xl border border-primary-300 bg-primary-100 px-4 py-3 text-sm text-primary-600"
							>
								<Avatar
									url={$authUserStore.user.avatarUrl}
									crop={$authUserStore.user.avatarCrop}
									name={$authUserStore.user.username}
									class="h-7 w-7 text-xs"
								/>
								<span class="font-medium">{$authUserStore.user.username}</span>
							</div>
							{#if $authUserStore.user.isAdmin}
								<a
									href="/admin"
									class="rounded-full border border-primary-300 bg-white px-md py-sm text-center text-sm font-medium text-primary-600 hover:bg-primary-100"
									onclick={() => (mobileMenuOpen = false)}
								>
									CMS จัดการประกาศ
								</a>
							{/if}
							<button
								type="button"
								onclick={handleLogout}
								class="rounded-full border border-red-200 px-md py-sm text-center text-sm font-medium text-red-500 hover:bg-red-50"
							>
								ออกจากระบบ
							</button>
						</div>
					{:else}
						<div class="flex flex-col gap-sm">
							<a
								href="/auth/login"
								class="rounded-full border border-primary-500 px-md py-sm text-center text-sm font-medium text-primary-500 hover:bg-primary-100"
								onclick={() => (mobileMenuOpen = false)}
							>
								เข้าสู่ระบบ
							</a>
							<a
								href="/auth/register"
								class="rounded-full bg-primary-500 px-md py-sm text-center text-sm font-medium text-white hover:bg-primary-400"
								onclick={() => (mobileMenuOpen = false)}
							>
								สมัครสมาชิก
							</a>
						</div>
					{/if}
				</li>
			</ul>
		</div>
	{/if}
</header>

<GuestNameModal
	bind:open={showGuestModal}
	onConfirm={handleGuestConfirm}
	onCancel={() => (showGuestModal = false)}
/>

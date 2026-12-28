<script lang="ts">
	import { goto } from '$app/navigation';
</script>

<div class="mx-auto flex min-h-[75vh] w-full max-w-4xl flex-col items-center justify-center px-4 py-12 sm:px-6">
	<div class="mb-10 w-full text-center">
		<span class="mb-3 inline-flex items-center gap-1.5 rounded-full border border-primary-200 bg-primary-100/90 px-4 py-1 text-xs font-semibold text-primary-700 shadow-xs">
			สร้างเกมใหม่
		</span>
		<h1 class="text-2xl font-bold text-gray-900 sm:text-3xl">เลือกประเภทเกมที่อยากสร้าง</h1>
		<p class="mx-auto mt-2.5 max-w-[36rem] text-sm leading-relaxed text-gray-600">
			เลือกได้ทั้งเกมเปิดป้ายทายภาพแบบคลาสสิก หรือเกมตอบคำถามใส่รูป เสียง และ YouTube
		</p>
	</div>

	<div class="grid w-full grid-cols-1 gap-6 md:grid-cols-2">
		<button
			type="button"
			onclick={() => goto('/game/create/reveal')}
			class="group flex h-full w-full cursor-pointer flex-col items-start gap-4 rounded-3xl border-2 border-primary-100 bg-white/90 p-7 text-left shadow-[0_8px_28px_rgba(255,155,115,0.16)] backdrop-blur-sm transition-all duration-200 hover:-translate-y-1 hover:border-primary-300 hover:shadow-[0_14px_34px_rgba(255,155,115,0.24)] active:translate-y-0"
		>
			<div class="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-primary-100 to-secondary-coral text-3xl shadow-sm transition-transform group-hover:scale-105">
				🖼️
			</div>
			<div class="w-full">
				<h2 class="text-lg font-bold text-gray-900">เปิดป้ายทายภาพ</h2>
				<p class="mt-1.5 text-sm leading-relaxed text-gray-500">
					ซ่อนรูปหลังแผ่นป้าย ให้ผู้เล่นค่อยๆ เปิดทีละช่องแล้วพิมพ์ทายคำตอบ พร้อมคำใบ้และระดับความยาก
				</p>
			</div>
			<span class="mt-auto inline-flex items-center gap-1.5 pt-2 text-sm font-semibold text-primary-600">
				สร้างเกมเปิดป้าย
				<svg viewBox="0 0 24 24" class="h-4 w-4 transition-transform group-hover:translate-x-1" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<path d="M5 12h14M12 5l7 7-7 7" />
				</svg>
			</span>
		</button>

		<button
			type="button"
			onclick={() => goto('/game/create/quiz')}
			class="group flex h-full w-full cursor-pointer flex-col items-start gap-4 rounded-3xl border-2 border-primary-100 bg-white/90 p-7 text-left shadow-[0_8px_28px_rgba(255,155,115,0.16)] backdrop-blur-sm transition-all duration-200 hover:-translate-y-1 hover:border-primary-300 hover:shadow-[0_14px_34px_rgba(255,155,115,0.24)] active:translate-y-0"
		>
			<div class="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FFE4A0] to-[#FFAAB0] text-3xl shadow-sm transition-transform group-hover:scale-105">
				📝
			</div>
			<div class="w-full">
				<div class="flex flex-wrap items-center gap-2">
					<h2 class="text-lg font-bold text-gray-900">ตอบคำถาม (Quiz)</h2>
					<span class="rounded-full bg-primary-500 px-2.5 py-0.5 text-[10px] font-bold text-white shadow-xs">ใหม่</span>
				</div>
				<p class="mt-1.5 text-sm leading-relaxed text-gray-500">
					สร้างคำถามปรนัย 2–6 ตัวเลือก ใส่รูปภาพ ไฟล์เสียง อัดเสียง หรือคลิป YouTube ได้ทั้งคำถามและตัวเลือก
				</p>
			</div>
			<span class="mt-auto inline-flex items-center gap-1.5 pt-2 text-sm font-semibold text-primary-600">
				สร้างเกม Quiz
				<svg viewBox="0 0 24 24" class="h-4 w-4 transition-transform group-hover:translate-x-1" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<path d="M5 12h14M12 5l7 7-7 7" />
				</svg>
			</span>
		</button>
	</div>
</div>

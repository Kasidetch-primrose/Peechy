<!--
  Browser microphone recorder (spec §1.5 & §0 #10).
  Prefers audio/mp4 (plays on iOS Safari) then audio/webm;codecs=opus.
  Caps recording at 2 minutes with a live countdown, lets the user preview,
  and uploads via POST /api/upload-media on confirm.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import MediaService, { MAX_AUDIO_MS } from '$lib/data/services/media';
	import { claimNowPlaying, releaseNowPlaying } from '$lib/data/stores/nowPlaying';
	import { formatDuration, recordingFileName } from '$lib/utils/media';
	import type { IUploadedMedia, MediaPurpose } from '$lib/data/interface/media';

	let {
		purpose = 'quiz',
		onUploaded,
		onCancel
	}: {
		purpose?: MediaPurpose;
		onUploaded: (result: IUploadedMedia & { originalName: string }) => void;
		onCancel?: () => void;
	} = $props();

	const uid = $props.id();
	const PREFERRED_MIMES = [
		'audio/mp4',
		'audio/webm;codecs=opus',
		'audio/webm',
		'audio/ogg;codecs=opus',
		'audio/ogg'
	];

	type Phase = 'idle' | 'recording' | 'preview' | 'uploading';
	let phase = $state<Phase>('idle');
	let error = $state('');
	let elapsedMs = $state(0);
	let recordedBlob = $state<Blob | null>(null);
	let recordedMime = $state('');
	let previewUrl = $state<string | null>(null);
	let previewAudio = $state<HTMLAudioElement | null>(null);

	let stream: MediaStream | null = null;
	let recorder: MediaRecorder | null = null;
	let chunks: BlobPart[] = [];
	let timer: ReturnType<typeof setInterval> | null = null;
	let startedAt = 0;

	const remainingMs = $derived(Math.max(0, MAX_AUDIO_MS - elapsedMs));
	const progressPct = $derived(Math.min(100, (elapsedMs / MAX_AUDIO_MS) * 100));

	function pickMimeType(): string {
		if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
			return '';
		}
		return PREFERRED_MIMES.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
	}

	function stopStream() {
		if (stream) {
			stream.getTracks().forEach((t) => t.stop());
			stream = null;
		}
	}

	function clearTimer() {
		if (timer) {
			clearInterval(timer);
			timer = null;
		}
	}

	function clearPreview() {
		releaseNowPlaying(uid);
		if (previewUrl) {
			URL.revokeObjectURL(previewUrl);
			previewUrl = null;
		}
		recordedBlob = null;
		recordedMime = '';
		elapsedMs = 0;
	}

	async function startRecording() {
		error = '';
		if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
			error = 'เบราว์เซอร์นี้ไม่รองรับการบันทึกเสียง';
			return;
		}
		if (typeof MediaRecorder === 'undefined') {
			error = 'เบราว์เซอร์นี้ไม่รองรับการบันทึกเสียง';
			return;
		}

		clearPreview();
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: true });
		} catch (e) {
			const name = (e as DOMException)?.name;
			error =
				name === 'NotAllowedError' || name === 'PermissionDeniedError'
					? 'กรุณาอนุญาตการใช้ไมโครโฟนในเบราว์เซอร์'
					: 'ไม่สามารถเข้าถึงไมโครโฟนได้';
			return;
		}

		const mimeType = pickMimeType();
		try {
			recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
		} catch {
			stopStream();
			error = 'ไม่สามารถเริ่มบันทึกเสียงได้';
			return;
		}

		chunks = [];
		const activeMime = recorder.mimeType || mimeType || 'audio/webm';
		recorder.ondataavailable = (ev) => {
			if (ev.data && ev.data.size > 0) chunks.push(ev.data);
		};
		recorder.onstop = () => {
			clearTimer();
			stopStream();
			const finalElapsed = Math.min(MAX_AUDIO_MS, Date.now() - startedAt);
			if (chunks.length === 0) {
				phase = 'idle';
				error = 'ไม่ได้รับข้อมูลเสียง ลองบันทึกใหม่อีกครั้ง';
				return;
			}
			const blob = new Blob(chunks, { type: activeMime });
			recordedBlob = blob;
			recordedMime = activeMime;
			elapsedMs = finalElapsed;
			previewUrl = URL.createObjectURL(blob);
			phase = 'preview';
		};

		startedAt = Date.now();
		elapsedMs = 0;
		phase = 'recording';
		recorder.start(250);

		timer = setInterval(() => {
			const next = Date.now() - startedAt;
			elapsedMs = Math.min(MAX_AUDIO_MS, next);
			if (next >= MAX_AUDIO_MS) {
				stopRecording();
			}
		}, 150);
	}

	function stopRecording() {
		clearTimer();
		if (recorder && recorder.state !== 'inactive') {
			recorder.stop();
		} else {
			stopStream();
		}
	}

	function reRecord() {
		error = '';
		clearPreview();
		phase = 'idle';
	}

	async function confirmUpload() {
		if (!recordedBlob || phase === 'uploading') return;
		error = '';
		phase = 'uploading';
		const name = recordingFileName(recordedMime);
		const file = new File([recordedBlob], name, { type: recordedMime.split(';')[0] || 'audio/webm' });
		try {
			const uploaded = await MediaService.uploadMedia(file, {
				purpose,
				durationMs: elapsedMs > 0 ? elapsedMs : null
			});
			clearPreview();
			phase = 'idle';
			onUploaded({ ...uploaded, originalName: name });
		} catch (e) {
			phase = 'preview';
			error = (e as Error).message || 'อัปโหลดเสียงไม่สำเร็จ';
		}
	}

	onDestroy(() => {
		clearTimer();
		if (recorder && recorder.state !== 'inactive') {
			recorder.onstop = null;
			recorder.stop();
		}
		stopStream();
		clearPreview();
	});
</script>

<div class="rounded-2xl border border-primary-200 bg-primary-50/60 p-3.5">
	<div class="mb-2.5 flex items-center justify-between gap-2">
		<span class="flex items-center gap-1.5 text-sm font-semibold text-gray-800">
			<span
				class="h-2.5 w-2.5 rounded-full {phase === 'recording'
					? 'animate-pulse bg-red-500'
					: 'bg-primary-400'}"
			></span>
			บันทึกเสียง
		</span>
		<span class="text-[11px] text-gray-500">สูงสุด 2 นาที</span>
	</div>

	{#if phase === 'idle'}
		<div class="flex items-center gap-2">
			<button
				type="button"
				onclick={startRecording}
				class="flex flex-1 items-center justify-center gap-2 rounded-xl bg-red-500 px-3 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-red-400 active:scale-[0.98]"
			>
				<svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
					<path d="M19 10v2a7 7 0 0 1-14 0v-2" />
					<line x1="12" y1="19" x2="12" y2="22" />
				</svg>
				เริ่มบันทึก
			</button>
			{#if onCancel}
				<button
					type="button"
					onclick={onCancel}
					class="rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-600 transition hover:bg-gray-50"
				>
					ปิด
				</button>
			{/if}
		</div>
	{:else if phase === 'recording'}
		<div class="flex flex-col gap-2.5">
			<div class="flex items-center justify-between text-xs font-medium text-gray-700">
				<span>กำลังบันทึก {formatDuration(elapsedMs)}</span>
				<span class="text-red-500">เหลือ {formatDuration(remainingMs)}</span>
			</div>
			<div class="h-2 w-full overflow-hidden rounded-full bg-white">
				<div
					class="h-full rounded-full bg-red-500 transition-[width] duration-150"
					style="width: {progressPct}%"
				></div>
			</div>
			<button
				type="button"
				onclick={stopRecording}
				class="flex w-full items-center justify-center gap-2 rounded-xl bg-gray-800 px-3 py-2 text-sm font-semibold text-white transition hover:bg-gray-700"
			>
				<span class="h-3 w-3 rounded-xs bg-white"></span>
				หยุดบันทึก
			</button>
		</div>
	{:else}
		<div class="flex flex-col gap-2.5">
			{#if previewUrl}
				<audio
					bind:this={previewAudio}
					src={previewUrl}
					controls
					preload="metadata"
					class="h-9 w-full"
					onplay={() =>
						claimNowPlaying(uid, () => {
							if (previewAudio && !previewAudio.paused) previewAudio.pause();
						})}
					onpause={() => releaseNowPlaying(uid)}
					onended={() => releaseNowPlaying(uid)}
				></audio>
			{/if}
			<p class="text-center text-xs text-gray-500">ความยาวประมาณ {formatDuration(elapsedMs)}</p>
			<div class="flex items-center gap-2">
				<button
					type="button"
					onclick={reRecord}
					disabled={phase === 'uploading'}
					class="flex-1 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-600 transition hover:bg-gray-50 disabled:opacity-50"
				>
					บันทึกใหม่
				</button>
				<button
					type="button"
					onclick={confirmUpload}
					disabled={phase === 'uploading'}
					class="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary-500 px-3 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-primary-400 disabled:opacity-50"
				>
					{#if phase === 'uploading'}
						<span class="h-4 w-4 animate-spin rounded-full border-2 border-white/60 border-t-white"></span>
						กำลังอัปโหลด...
					{:else}
						ใช้เสียงนี้
					{/if}
				</button>
			</div>
		</div>
	{/if}

	{#if error}
		<p class="mt-2 text-center text-xs text-red-500" role="alert">{error}</p>
	{/if}
</div>

<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import MultiplayerService from '$lib/data/services/multiplayer';
	import DrawingService from '$lib/data/services/multiplayer/drawing';
	import { floodFill } from '$lib/utils/flood-fill';
	import {
		DRAW_RATIO_VALUE,
		boxAspect,
		cropOf,
		type DrawRatio,
		type IDrawCrop,
		type DrawTool,
		type IDrawReference,
		type IPoint,
		type IRefController,
		type IStroke
	} from '$lib/data/interface/drawing';

	interface Props {
		code: string;
		selfId: string;
		ratio: DrawRatio;
		initialStrokes: IStroke[];
		tool: DrawTool;
		color: string;
		strokeWidth: number;
		// True while this player has at least one stroke that undo could remove.
		canUndo?: boolean;
		// Changes when the parent has replaced initialStrokes (reconnect re-sync).
		syncVersion?: number;
		// The trace-image layers to show, bottom → top, drawn under the strokes.
		// (The server only sends public layers and this player's own private ones.)
		layers?: IDrawReference[];
		// Who is currently dragging each layer.
		refControllers?: Record<string, IRefController>;
		// The selected layer: shows resize/rotate handles while it is unlocked.
		selectedId?: string | null;
		// Clicking an unlocked image selects it; clicking empty paper passes null.
		onSelect?: (id: string | null) => void;
		// Lock the selected image (trace mode) straight from its toolbar.
		onLock?: (id: string) => void;
		// A panel/selection is focused: the next press on the paper only un-focuses it (no stroke).
		blockDraw?: boolean;
	}

	let {
		code,
		selfId,
		ratio,
		initialStrokes,
		tool,
		color,
		strokeWidth,
		canUndo = $bindable(false),
		syncVersion = 0,
		layers = [],
		refControllers = {},
		selectedId = null,
		onSelect = () => {},
		onLock = () => {},
		blockDraw = false
	}: Props = $props();

	// The eraser is easier to use with a wider tip than the pen at the same slider value.
	const ERASER_WIDTH_FACTOR = 2.5;

	// Pen width is stored in "paper units": 1000 units == the paper's full
	// width, so a stroke keeps the same proportion on every screen.
	const PAPER_WIDTH_UNITS = 1000;

	// Everything is drawn onto ONE offscreen "world" canvas that has the same pixel size on every
	// screen (WORLD_W wide, same shape as the paper); the visible canvas only shows a scaled copy.
	// Bucket fills depend on exact pixels (is that gap in the outline wide enough to leak through?),
	// so drawing at each screen's own size made identical strokes produce different pictures:
	// a fill that stayed inside an outline on a laptop flooded the whole paper on a big monitor.
	const WORLD_W = 1600;
	let world: HTMLCanvasElement | null = null;
	let wctx: CanvasRenderingContext2D | null = null;
	let worldH = 0;
	let worldRendered = false; // has the world been replayed from allStrokes at least once?

	let canvasEl: HTMLCanvasElement;
	let containerEl: HTMLDivElement;
	let ctx: CanvasRenderingContext2D; // the visible canvas

	// Fitted size of the paper (largest box with the room's ratio that fits
	// inside the available area). Purely local — never synced.
	let paperSize = $state({ width: 0, height: 0 });

	// Brush-size ring that follows the pointer (local only, never synced).
	// Its diameter is the exact on-screen width of the stroke being made.
	let cursor = $state({ x: 0, y: 0, visible: false });
	const brushDiameter = $derived(
		tool === 'bucket'
			? 14
			: Math.max(
					4,
					((paperSize.width - 2) * (tool === 'eraser' ? strokeWidth * ERASER_WIDTH_FACTOR : strokeWidth)) /
						PAPER_WIDTH_UNITS
				)
	);

	function updateCursor(e: PointerEvent) {
		const rect = canvasEl.getBoundingClientRect();
		cursor = { x: e.clientX - rect.left, y: e.clientY - rect.top, visible: true };
	}

	// Full stroke history, kept locally so the canvas can be fully redrawn
	// after a resize (the socket only ever sends incremental updates).
	// Seeded once from the initialStrokes snapshot in onMount below —
	// intentionally not reactive to later prop changes.
	let allStrokes: IStroke[] = [];

	function syncCanUndo() {
		canUndo = allStrokes.some((s) => s.playerId === selfId);
	}

	// Stroke points are stored/transmitted as fractions (0..1) of the paper,
	// NOT raw pixels — different players' screens (and this same window
	// across a resize) have different canvas sizes. Pixel coordinates only
	// exist transiently, right before a canvas draw call.
	// "Pixel" coordinates here are positions on the fixed-size world canvas, not on screen.
	function toPixelPoint(point: IPoint): IPoint {
		ensureWorld();
		return { x: point.x * WORLD_W, y: point.y * worldH };
	}

	function toPixelWidth(units: number): number {
		return (units * WORLD_W) / PAPER_WIDTH_UNITS;
	}

	function clamp01(n: number): number {
		return Math.min(1, Math.max(0, n));
	}

	// 5 decimals = 1/60 of a world pixel: invisible, and a third of the bytes of a full float.
	// Rounded before we draw it ourselves, so every screen works from the same numbers.
	const roundCoord = (n: number) => Math.round(clamp01(n) * 1e5) / 1e5;

	function toNormalizedPoint(clientX: number, clientY: number): IPoint {
		const rect = canvasEl.getBoundingClientRect();
		return {
			x: rect.width > 0 ? roundCoord((clientX - rect.left) / rect.width) : 0,
			y: rect.height > 0 ? roundCoord((clientY - rect.top) / rect.height) : 0
		};
	}

	// Last rendered (pixel-space) point of our own in-flight stroke, so new points can be
	// drawn as short line segments instead of redrawing everything.
	let lastPoint: IPoint | null = null;

	let activeStrokeId: string | null = null;
	let activeStroke: IStroke | null = null;
	let pendingPoints: IPoint[] = [];
	// Pointer moves shorter than this (world pixels) add nothing visible: skip them. The latest
	// skipped one is kept so the line still ends exactly where the pointer was lifted.
	const MIN_MOVE = 2;
	let skippedPoint: IPoint | null = null;
	let flushTimer: ReturnType<typeof setTimeout> | null = null;
	let resizeObserver: ResizeObserver | null = null;

	function ensureWorld() {
		const h = Math.round(WORLD_W / DRAW_RATIO_VALUE[ratio]);
		if (world && worldH === h) return;
		worldH = h;
		({ canvas: world, ctx: wctx } = newLayer());
		checkpoints = [];
		sparePool = [];
		builder = null;
		worldRendered = false;
	}

	// An offscreen canvas of the world's size.
	type Layer = { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
	function newLayer(): Layer {
		const canvas = document.createElement('canvas');
		canvas.width = WORLD_W;
		canvas.height = worldH;
		const c = canvas.getContext('2d', { willReadFrequently: true })!;
		c.lineCap = 'round';
		c.lineJoin = 'round';
		return { canvas, ctx: c };
	}

	// Make `to` an exact copy of `from` (or blank).
	function copyLayer(from: HTMLCanvasElement | null, to: CanvasRenderingContext2D) {
		to.globalCompositeOperation = 'source-over';
		to.clearRect(0, 0, WORLD_W, worldH);
		if (from) to.drawImage(from, 0, 0);
	}

	type WorldRect = { x0: number; y0: number; x1: number; y1: number };

	// Copy (part of) the world onto the visible canvas, scaled to its size. The world is
	// transparent where nothing is drawn (the white paper and trace images are CSS behind),
	// so the target area is cleared first.
	function present(rect?: WorldRect) {
		if (!ctx || !world || !canvasEl || canvasEl.width === 0 || canvasEl.height === 0) return;
		const bw = canvasEl.width;
		const bh = canvasEl.height;
		const sx = bw / WORLD_W;
		const sy = bh / worldH;
		let dx0 = 0;
		let dy0 = 0;
		let dx1 = bw;
		let dy1 = bh;
		if (rect) {
			dx0 = Math.max(0, Math.floor(rect.x0 * sx) - 2);
			dy0 = Math.max(0, Math.floor(rect.y0 * sy) - 2);
			dx1 = Math.min(bw, Math.ceil(rect.x1 * sx) + 2);
			dy1 = Math.min(bh, Math.ceil(rect.y1 * sy) + 2);
			if (dx1 <= dx0 || dy1 <= dy0) return;
		}
		ctx.clearRect(dx0, dy0, dx1 - dx0, dy1 - dy0);
		ctx.drawImage(world, dx0 / sx, dy0 / sy, (dx1 - dx0) / sx, (dy1 - dy0) / sy, dx0, dy0, dx1 - dx0, dy1 - dy0);
	}

	// Strokes are drawn into the world immediately but shown at most once per frame.
	let dirty: WorldRect | null = null;
	let presentRaf: number | null = null;
	function markDirty(rect: WorldRect) {
		dirty = dirty
			? {
					x0: Math.min(dirty.x0, rect.x0),
					y0: Math.min(dirty.y0, rect.y0),
					x1: Math.max(dirty.x1, rect.x1),
					y1: Math.max(dirty.y1, rect.y1)
				}
			: rect;
		if (presentRaf !== null) return;
		presentRaf = requestAnimationFrame(() => {
			presentRaf = null;
			const r = dirty;
			dirty = null;
			if (r) present(r);
		});
	}

	let batching = false; // true while strokes are replayed: the result is shown once at the end

	// The world is transparent where nothing is drawn, so destination-out erases back to plain paper.
	function drawDot(point: IPoint, stroke: Pick<IStroke, 'color' | 'width' | 'erase'>, c = wctx!) {
		const radius = toPixelWidth(stroke.width) / 2;
		c.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
		c.beginPath();
		c.fillStyle = stroke.color;
		c.arc(point.x, point.y, radius, 0, Math.PI * 2);
		c.fill();
		if (!batching) {
			markDirty({ x0: point.x - radius, y0: point.y - radius, x1: point.x + radius, y1: point.y + radius });
		}
	}

	function drawSegment(
		from: IPoint,
		to: IPoint,
		stroke: Pick<IStroke, 'color' | 'width' | 'erase'>,
		c = wctx!
	) {
		const lineWidth = toPixelWidth(stroke.width);
		c.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
		c.beginPath();
		c.strokeStyle = stroke.color;
		c.lineWidth = lineWidth;
		c.moveTo(from.x, from.y);
		c.lineTo(to.x, to.y);
		c.stroke();
		if (!batching) {
			const pad = lineWidth / 2;
			markDirty({
				x0: Math.min(from.x, to.x) - pad,
				y0: Math.min(from.y, to.y) - pad,
				x1: Math.max(from.x, to.x) + pad,
				y1: Math.max(from.y, to.y) + pad
			});
		}
	}

	function applyFill(pixel: IPoint, fillColor: string, c = wctx!) {
		const changed = floodFill(c, WORLD_W, worldH, pixel.x, pixel.y, fillColor);
		if (changed && !batching) markDirty(changed);
	}

	function renderStroke(stroke: IStroke, c: CanvasRenderingContext2D) {
		const { points } = stroke;
		if (points.length === 0) return;
		if (stroke.fill) {
			applyFill(toPixelPoint(points[0]), stroke.color, c);
		} else if (points.length === 1) {
			drawDot(toPixelPoint(points[0]), stroke, c);
		} else {
			for (let i = 1; i < points.length; i++) {
				drawSegment(toPixelPoint(points[i - 1]), toPixelPoint(points[i]), stroke, c);
			}
		}
	}

	// ── Checkpoints ──────────────────────────────────────────────────────────
	// Undo has to replay the drawing (ink can't be un-drawn), and replaying a room with many
	// fills from the start froze every player's screen for seconds. So we keep a few pictures
	// of "the first N strokes, replayed in order" and replay only what comes after one.
	// They are always made by replaying, never copied from the live world: strokes drawn at the
	// same moment reach each screen interleaved differently, and that must not get baked in.
	type Checkpoint = Layer & { count: number; cost: number };
	const MAX_CHECKPOINTS = 6; // ~8 MB each
	const CHECKPOINT_SPACING = 25; // in cost units (roughly milliseconds of replay)
	const QUIET_MS = 1500; // a stroke that got points this recently is probably still being drawn
	let checkpoints: Checkpoint[] = []; // ascending by count
	let sparePool: Layer[] = []; // canvases of dropped checkpoints, for reuse
	let builder: Checkpoint | null = null; // replays ahead in the background to make new ones
	let settleTimer: ReturnType<typeof setTimeout> | null = null;
	const lastTouched = new Map<string, number>(); // remote stroke id -> when it last grew

	const strokeCost = (s: IStroke) => (s.fill ? 25 : s.points.length * 0.005);

	// Will this stroke keep its place and its points? (Undo aside.)
	function isSettled(s: IStroke): boolean {
		return (
			s.seq !== undefined &&
			s.id !== activeStrokeId &&
			performance.now() - (lastTouched.get(s.id) ?? -Infinity) > QUIET_MS
		);
	}

	function saveCheckpoint(from: HTMLCanvasElement, count: number, cost: number) {
		const last = checkpoints[checkpoints.length - 1];
		if (count <= (last?.count ?? 0) || cost - (last?.cost ?? 0) < CHECKPOINT_SPACING) return;
		if (checkpoints.length >= MAX_CHECKPOINTS) {
			// Thin out: drop the one we'd miss least. Recent ones stay close together (undo mostly
			// hits recent strokes), older ones spread apart.
			let drop = 0;
			let best = Infinity;
			for (let i = 0; i < checkpoints.length; i++) {
				const before = i > 0 ? checkpoints[i - 1].cost : 0;
				const after = i < checkpoints.length - 1 ? checkpoints[i + 1].cost : cost;
				const score = (after - before) / (cost - before + CHECKPOINT_SPACING);
				if (score < best) {
					best = score;
					drop = i;
				}
			}
			sparePool.push(...checkpoints.splice(drop, 1));
		}
		const layer = sparePool.pop() ?? newLayer();
		copyLayer(from, layer.ctx);
		checkpoints.push({ canvas: layer.canvas, ctx: layer.ctx, count, cost });
	}

	// The stroke at `index` changed, moved or went away: pictures that include it are wrong now.
	function invalidateFrom(index: number) {
		while (checkpoints.length > 0 && checkpoints[checkpoints.length - 1].count > index) {
			sparePool.push(checkpoints.pop()!);
		}
		if (builder && builder.count > index) builder.count = -1; // restarted by settle()
		scheduleSettle();
	}

	function scheduleSettle(delay = 300) {
		if (settleTimer === null) settleTimer = setTimeout(settle, delay);
	}

	// Background work, a few milliseconds at a time and never while this player is drawing.
	function settle() {
		settleTimer = null;
		if (activeStrokeId || replay || playbackRaf !== null) return scheduleSettle();
		ensureWorld();
		if (!builder) builder = { ...newLayer(), count: -1, cost: 0 };
		const last = checkpoints[checkpoints.length - 1];
		if (builder.count < (last?.count ?? 0)) {
			copyLayer(last?.canvas ?? null, builder.ctx);
			builder.count = last?.count ?? 0;
			builder.cost = last?.cost ?? 0;
		}
		const started = performance.now();
		batching = true;
		try {
			while (performance.now() - started < 6) {
				const stroke = allStrokes[builder.count];
				if (!stroke) return; // caught up; the next stroke schedules us again
				if (!isSettled(stroke)) return scheduleSettle(1000);
				renderStroke(stroke, builder.ctx);
				builder.count++;
				builder.cost += strokeCost(stroke);
				saveCheckpoint(builder.canvas, builder.count, builder.cost);
			}
		} finally {
			batching = false;
		}
		scheduleSettle(16);
	}

	// ── Replaying ────────────────────────────────────────────────────────────
	// Drawing allStrokes again from some point. Joining a room with a lot in it can take a while,
	// so that is done in slices (loadGradually) and the page stays responsive; undo needs only the
	// last few strokes and is done in one go (redrawFrom).
	interface Replay {
		at: number; // index of the next stroke to draw
		cost: number;
		settled: boolean;
		progressive: boolean; // show the drawing as it builds up, or only when it's complete
		timer: ReturnType<typeof setTimeout> | null;
	}
	const SLICE_MS = 12;
	let replay: Replay | null = null;
	let loadPercent = $state<number | null>(null); // null = not loading

	function stopReplay() {
		if (replay?.timer != null) clearTimeout(replay.timer);
		replay = null;
		loadPercent = null;
	}

	function beginReplay(index: number, progressive: boolean): Replay {
		stopReplay();
		ensureWorld();
		invalidateFrom(index);
		const start = checkpoints[checkpoints.length - 1];
		copyLayer(start?.canvas ?? null, wctx!);
		playback.clear(); // each stroke is drawn with every point it has by then
		worldRendered = false;
		dirty = null;
		replay = { at: start?.count ?? 0, cost: start?.cost ?? 0, settled: true, progressive, timer: null };
		return replay;
	}

	function continueReplay(run: Replay, budget: number) {
		run.timer = null;
		const started = performance.now();
		batching = true;
		try {
			while (run.at < allStrokes.length) {
				const stroke = allStrokes[run.at];
				if (orderSensitive(stroke)) finishPlayback();
				renderStroke(stroke, wctx!);
				run.at++;
				run.cost += strokeCost(stroke);
				run.settled = run.settled && isSettled(stroke);
				if (run.settled) saveCheckpoint(world!, run.at, run.cost);
				if (performance.now() - started >= budget) break;
			}
		} finally {
			batching = false;
		}
		if (run.at < allStrokes.length) {
			if (run.progressive) present();
			loadPercent = Math.floor((run.at / allStrokes.length) * 100);
			run.timer = setTimeout(() => continueReplay(run, document.hidden ? Infinity : SLICE_MS), 0);
			return;
		}
		stopReplay();
		worldRendered = true;
		dirty = null;
		present();
	}

	// Replay the drawing after the stroke at `index` was removed or its place changed.
	function redrawFrom(index: number) {
		continueReplay(beginReplay(index, false), Infinity);
	}

	const redrawAll = () => redrawFrom(0);

	// Same result as redrawFrom, spread over many short slices. Events that arrive meanwhile only
	// update allStrokes; the replay draws them when it gets there.
	function loadGradually(index: number, progressive: boolean) {
		continueReplay(beginReplay(index, progressive), SLICE_MS);
	}

	// ── Other players' strokes ───────────────────────────────────────────────
	// Their points arrive in batches, unevenly spaced by the network. Points go into the stroke
	// right away; drawing them is spread over the next few frames so the line grows smoothly.
	const PLAYBACK_MS = 60; // aim to have a batch drawn within about this long
	const playback = new Map<string, { stroke: IStroke; drawn: number }>(); // strokes with undrawn points
	let playbackRaf: number | null = null;
	let playbackAt = 0;

	function drawQueued(entry: { stroke: IStroke; drawn: number }, count: number) {
		const { stroke } = entry;
		const end = Math.min(stroke.points.length, entry.drawn + count);
		for (let i = Math.max(1, entry.drawn); i < end; i++) {
			drawSegment(toPixelPoint(stroke.points[i - 1]), toPixelPoint(stroke.points[i]), stroke);
		}
		entry.drawn = end;
		if (end >= stroke.points.length) playback.delete(stroke.id);
	}

	function playFrame(now: number) {
		playbackRaf = null;
		if (replay) {
			playbackRaf = requestAnimationFrame(playFrame); // wait until the drawing is loaded
			return;
		}
		const elapsed = Math.min(PLAYBACK_MS, Math.max(1, now - playbackAt));
		playbackAt = now;
		for (const entry of [...playback.values()]) {
			const waiting = entry.stroke.points.length - entry.drawn;
			drawQueued(entry, Math.ceil((waiting * elapsed) / PLAYBACK_MS));
		}
		if (playback.size > 0) playbackRaf = requestAnimationFrame(playFrame);
	}

	// Draw what is still queued (of one player, or everyone) before something that must go on top.
	function finishPlayback(playerId?: string) {
		for (const entry of [...playback.values()]) {
			if (playerId === undefined || entry.stroke.playerId === playerId) drawQueued(entry, Infinity);
		}
	}

	function fitPaper() {
		if (!containerEl) return;
		const rect = containerEl.getBoundingClientRect();
		const target = DRAW_RATIO_VALUE[ratio];
		let width = rect.width;
		let height = width / target;
		if (height > rect.height) {
			height = rect.height;
			width = height * target;
		}
		paperSize = { width: Math.floor(width), height: Math.floor(height) };
	}

	function resizeCanvas() {
		if (!canvasEl) return;
		const rect = canvasEl.getBoundingClientRect();
		if (rect.width === 0 || rect.height === 0) return;
		const dpr = window.devicePixelRatio || 1;
		canvasEl.width = Math.round(rect.width * dpr);
		canvasEl.height = Math.round(rect.height * dpr);
		ctx = canvasEl.getContext('2d')!;
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = 'high';
		ensureWorld();
		// Only the scale changed: no need to replay anything (and so no chance of the fills coming out differently).
		if (worldRendered || replay) present();
		else loadGradually(0, true);
	}

	// paperSize drives the paper element's CSS size; once Svelte has applied
	// it, re-measure and redraw at the new resolution.
	$effect(() => {
		void paperSize.width;
		void paperSize.height;
		queueMicrotask(resizeCanvas);
	});

	// Reconnect re-sync: throw away local history and reload the server's.
	let seenSyncVersion = 0;
	$effect(() => {
		const version = syncVersion;
		if (version === seenSyncVersion) return;
		seenSyncVersion = version;
		allStrokes = [...initialStrokes];
		lastPoint = null;
		activeStrokeId = null;
		activeStroke = null;
		pendingPoints = [];
		syncCanUndo();
		loadGradually(0, false);
	});

	// Trace images live on R2, which sends no CORS headers: drawing them straight onto a canvas
	// would "taint" it and toBlob() would throw. Fetch them through our own origin instead.
	const layerBitmaps = new Map<string, Promise<ImageBitmap | null>>();
	function loadLayerBitmap(url: string): Promise<ImageBitmap | null> {
		let pending = layerBitmaps.get(url);
		if (!pending) {
			pending = fetch(`/api/draw-image?url=${encodeURIComponent(url)}`)
				.then((res) => (res.ok ? res.blob() : Promise.reject(new Error(`HTTP ${res.status}`))))
				.then((blob) => createImageBitmap(blob))
				.catch((e) => {
					console.warn('[draw] could not load a trace image for export', e);
					layerBitmaps.delete(url); // try again next time
					return null;
				});
			layerBitmaps.set(url, pending);
		}
		return pending;
	}

	// One trace image onto the export canvas, exactly as it sits on the paper: cropped,
	// rotated about its centre, at its opacity.
	function drawLayer(c: CanvasRenderingContext2D, layer: IDrawReference, bmp: ImageBitmap) {
		const crop = cropOf(layer);
		const w = layer.width * WORLD_W;
		const h = w / boxAspect(layer);
		c.save();
		c.globalAlpha = layer.opacity;
		c.translate(layer.x * WORLD_W + w / 2, layer.y * worldH + h / 2);
		c.rotate((layer.rotation * Math.PI) / 180);
		c.drawImage(
			bmp,
			crop.left * bmp.width,
			crop.top * bmp.height,
			(1 - crop.left - crop.right) * bmp.width,
			(1 - crop.top - crop.bottom) * bmp.height,
			-w / 2,
			-h / 2,
			w,
			h
		);
		c.restore();
	}

	// PNG of the picture on the white paper, always at the world's fixed size (so a saved or
	// published picture doesn't depend on the screen it was exported from): white paper, then
	// the trace images this player has showing (eye open, bottom → top), then the drawing.
	// The world is transparent (the white is CSS behind it), so composite onto white first —
	// otherwise erased areas and empty paper would come out black/transparent.
	export async function exportPng(): Promise<Blob | null> {
		ensureWorld();
		if (!world) return null;
		const shown = [...renderLayers];
		const bitmaps = await Promise.all(shown.map((l) => loadLayerBitmap(l.url)));
		// Only after the wait: a replay may have started, or new strokes arrived, meanwhile.
		if (!worldRendered) redrawAll();
		finishPlayback();
		const out = document.createElement('canvas');
		out.width = world.width;
		out.height = world.height;
		const outCtx = out.getContext('2d');
		if (!outCtx) return null;
		outCtx.imageSmoothingQuality = 'high';
		outCtx.fillStyle = '#ffffff';
		outCtx.fillRect(0, 0, out.width, out.height);
		shown.forEach((layer, i) => {
			const bmp = bitmaps[i];
			if (bmp) drawLayer(outCtx, layer, bmp);
		});
		outCtx.drawImage(world, 0, 0);
		return new Promise((resolve) => out.toBlob((blob) => resolve(blob), 'image/png'));
	}

	// Points are sent in small batches: once per frame meant up to 180 messages a second per
	// player on a fast screen, relayed to everyone in the room.
	const SEND_INTERVAL_MS = 33;

	function flushPending() {
		if (flushTimer !== null) clearTimeout(flushTimer);
		flushTimer = null;
		if (!activeStrokeId || pendingPoints.length === 0) return;
		const points = pendingPoints;
		pendingPoints = [];
		DrawingService.strokePoints(code, activeStrokeId, points);
	}

	function schedulePendingFlush() {
		if (flushTimer === null) flushTimer = setTimeout(flushPending, SEND_INTERVAL_MS);
	}

	// Two-finger gestures belong to the browser (pinch-zoom / pan, allowed by
	// touch-action: pinch-zoom on the canvas). Track fingers so a second touch
	// never draws and cancels whatever the first finger had just started.
	const touchPointers = new Set<number>();
	let pendingFill: { pointerId: number; point: IPoint } | null = null;

	// crypto.randomUUID() only exists in secure contexts (HTTPS/localhost),
	// so it's undefined for a phone opening the dev server over http://<LAN-IP>.
	function newStrokeId(): string {
		return `${selfId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
	}

	// A second finger landed (or the browser cancelled the pointer): throw away
	// the in-progress stroke. The server's undo drops this player's latest
	// stroke, which is exactly that one, and tells everyone else to drop it too.
	function abortForMultiTouch() {
		pendingFill = null;
		cursor.visible = false;
		if (!activeStrokeId) return;
		lastPoint = null;
		activeStrokeId = null;
		activeStroke = null;
		pendingPoints = [];
		DrawingService.undo(code);
	}

	function commitFill(point: IPoint) {
		if (replay) return; // still loading
		const strokeId = newStrokeId();
		const fillStroke: IStroke = {
			id: strokeId,
			playerId: selfId,
			color,
			width: 0,
			fill: true,
			points: [point]
		};
		finishPlayback();
		allStrokes = [...allStrokes, fillStroke];
		syncCanUndo();
		scheduleSettle();
		applyFill(toPixelPoint(point), color);
		DrawingService.strokeStart(code, fillStroke, (seq) => noteAck(strokeId, seq));
		DrawingService.strokeEnd(code, strokeId);
	}

	function handlePointerDown(e: PointerEvent) {
		if (e.button !== 0 && e.pointerType === 'mouse') return;
		if (replay) return; // still loading: a stroke would end up underneath

		if (e.pointerType === 'touch') {
			// The first finger of a gesture is "primary"; use it to drop any stale ids.
			if (e.isPrimary) touchPointers.clear();
			touchPointers.add(e.pointerId);
			if (touchPointers.size > 1) {
				abortForMultiTouch();
				return;
			}
		}
		updateCursor(e);

		const point = toNormalizedPoint(e.clientX, e.clientY);
		canvasEl.setPointerCapture(e.pointerId);

		// Bucket fills on release, so a pinch that starts with the bucket
		// tool never leaves a fill behind.
		if (tool === 'bucket') {
			pendingFill = { pointerId: e.pointerId, point };
			return;
		}

		const strokeId = newStrokeId();
		const erasing = tool === 'eraser';
		const stroke: IStroke = {
			id: strokeId,
			playerId: selfId,
			color: erasing ? '#000000' : color,
			width: erasing ? strokeWidth * ERASER_WIDTH_FACTOR : strokeWidth,
			...(erasing ? { erase: true } : {}),
			points: [point]
		};

		skippedPoint = null;
		if (erasing) finishPlayback();
		activeStrokeId = strokeId;
		activeStroke = stroke;
		allStrokes = [...allStrokes, stroke];
		syncCanUndo();
		const pixelPoint = toPixelPoint(point);
		lastPoint = pixelPoint;
		drawDot(pixelPoint, stroke);
		scheduleSettle();

		DrawingService.strokeStart(code, stroke, (seq) => noteAck(strokeId, seq));
	}

	function handlePointerMove(e: PointerEvent) {
		updateCursor(e);
		if (!activeStrokeId || !activeStroke) return;
		const point = toNormalizedPoint(e.clientX, e.clientY);
		const pixelPoint = toPixelPoint(point);
		if (lastPoint && Math.hypot(pixelPoint.x - lastPoint.x, pixelPoint.y - lastPoint.y) < MIN_MOVE) {
			skippedPoint = point;
			return;
		}
		addOwnPoint(point);
	}

	function addOwnPoint(point: IPoint) {
		if (!activeStroke) return;
		skippedPoint = null;
		const pixelPoint = toPixelPoint(point);
		if (lastPoint) drawSegment(lastPoint, pixelPoint, activeStroke);
		lastPoint = pixelPoint;

		activeStroke.points.push(point);

		pendingPoints.push(point);
		schedulePendingFlush();
	}

	function handlePointerUp() {
		if (!activeStrokeId) return;
		if (skippedPoint) addOwnPoint(skippedPoint);
		flushPending();
		DrawingService.strokeEnd(code, activeStrokeId);
		lastPoint = null;
		activeStrokeId = null;
		activeStroke = null;
	}

	// A finger has no hover state, so its ring only shows while touching.
	function handlePointerEnd(e: PointerEvent) {
		if (e.pointerType === 'touch') touchPointers.delete(e.pointerId);

		// The browser cancels the pointer when it takes the touch over (pinch
		// zoom, system gesture): treat whatever was in progress as abandoned.
		if (e.type === 'pointercancel') {
			abortForMultiTouch();
			return;
		}

		if (pendingFill?.pointerId === e.pointerId) {
			commitFill(pendingFill.point);
			pendingFill = null;
		}

		handlePointerUp();
		if (e.pointerType === 'touch') cursor.visible = false;
	}

	function handlePointerLeave(e: PointerEvent) {
		if (e.pointerType === 'touch') touchPointers.delete(e.pointerId);
		handlePointerUp();
		cursor.visible = false;
	}

	// The server numbers every stroke in the order it received them (stroke.seq). Fills and
	// erasers depend on what was drawn before them, so every screen must replay in THAT order,
	// not in the order things happened to reach this screen. Our own strokes that the server
	// hasn't numbered yet always sit last (it will number them after anything it has sent us).
	function noteAck(id: string, seq: number) {
		for (let i = allStrokes.length - 1; i >= 0; i--) {
			if (allStrokes[i].id === id) {
				allStrokes[i].seq = seq;
				return;
			}
		}
	}

	const orderSensitive = (s: IStroke) => !!s.fill || !!s.erase;

	function onRemoteStrokeStart({ stroke }: { stroke: IStroke }) {
		if (allStrokes.some((s) => s.id === stroke.id)) return; // e.g. a snapshot raced the live event

		// Finish what this player drew before (a fill or eraser: what everyone drew before).
		if (!replay) finishPlayback(orderSensitive(stroke) ? undefined : stroke.playerId);
		lastTouched.set(stroke.id, performance.now());

		let reordered = false;
		let at = allStrokes.length;
		if (stroke.seq === undefined) {
			allStrokes = [...allStrokes, stroke];
		} else {
			while (at > 0 && allStrokes[at - 1].seq === undefined) at--;
			const after = allStrokes.slice(at); // our unacknowledged strokes: the server will put them after this one
			allStrokes = [...allStrokes.slice(0, at), stroke, ...after];
			reordered = after.length > 0 && (orderSensitive(stroke) || after.some(orderSensitive));
		}
		invalidateFrom(at);
		if (replay) {
			if (at < replay.at) loadGradually(at, replay.progressive);
			return;
		}

		if (reordered) {
			// What is on screen has these in the wrong order, and a fill/eraser would come out
			// differently: replay from there in the server's order.
			redrawFrom(at);
			return;
		}
		if (stroke.fill) {
			applyFill(toPixelPoint(stroke.points[0]), stroke.color);
			return;
		}
		if (stroke.points.length === 1) drawDot(toPixelPoint(stroke.points[0]), stroke);
	}

	function onRemoteStrokePoints({ strokeId, points }: { strokeId: string; points: IPoint[] }) {
		const index = allStrokes.findIndex((s) => s.id === strokeId);
		if (index < 0) return;
		const stroke = allStrokes[index];
		if (replay && index >= replay.at) {
			for (const point of points) stroke.points.push(point); // drawn when the replay gets there
			lastTouched.set(strokeId, performance.now());
			return;
		}
		if (replay) replay.settled = false; // what is drawn so far now lacks these points
		if (!playback.has(strokeId)) playback.set(strokeId, { stroke, drawn: stroke.points.length });
		for (const point of points) stroke.points.push(point);
		lastTouched.set(strokeId, performance.now());
		invalidateFrom(index);
		if (playbackRaf === null) {
			playbackAt = performance.now();
			playbackRaf = requestAnimationFrame(playFrame);
		}
	}

	function onCleared() {
		stopReplay();
		worldRendered = true;
		allStrokes = [];
		playback.clear();
		lastTouched.clear();
		invalidateFrom(0);
		lastPoint = null;
		activeStrokeId = null;
		activeStroke = null;
		pendingPoints = [];
		syncCanUndo();
		if (wctx) {
			wctx.globalCompositeOperation = 'source-over';
			wctx.clearRect(0, 0, WORLD_W, worldH);
		}
		dirty = null;
		present();
	}

	// Someone's undo removed one of their strokes. Ink can't be un-drawn on
	// a raster canvas, so replay what's left (fills are recomputed in order).
	function onUndone({ strokeId }: { strokeId: string }) {
		const index = allStrokes.findIndex((s) => s.id === strokeId);
		if (index < 0) return;
		allStrokes = allStrokes.filter((s) => s.id !== strokeId);
		lastTouched.delete(strokeId);
		if (activeStrokeId === strokeId) {
			lastPoint = null;
			activeStrokeId = null;
			activeStroke = null;
			pendingPoints = [];
		}
		syncCanUndo();
		if (replay) {
			if (index < replay.at) loadGradually(index, replay.progressive);
			return;
		}
		redrawFrom(index);
	}

	// ── Staying in step with the server ──────────────────────────────────────
	// Every few seconds the server sends a fingerprint of the room's strokes (their order, and how
	// many points each other player's strokes have). If ours differs — an event never arrived, the
	// order drifted — fetch the room again instead of silently showing a different picture.
	function fnv1a(text: string): string {
		let h = 0x811c9dc5;
		for (let i = 0; i < text.length; i++) {
			h ^= text.charCodeAt(i);
			h = Math.imul(h, 0x01000193);
		}
		return (h >>> 0).toString(16);
	}

	interface SyncMessage {
		droppedUpTo: number;
		lastSeq: number;
		ids: string;
		byPlayer: Record<string, string>;
	}

	let resyncing = false;
	let lastResyncAt = 0;

	function matchesServer(msg: SyncMessage): boolean {
		const mine = allStrokes.filter((s) => s.seq !== undefined && s.seq > msg.droppedUpTo && s.seq <= msg.lastSeq);
		if (fnv1a(mine.map((s) => `${s.seq}:${s.id}`).join(',')) !== msg.ids) return false;
		// Other players' strokes may still be growing; ours are authoritative on our own screen.
		for (const [playerId, hash] of Object.entries(msg.byPlayer)) {
			if (playerId === selfId) continue;
			const theirs = mine.filter((s) => s.playerId === playerId).map((s) => `${s.id}:${s.points.length}`);
			if (fnv1a(theirs.join(',')) !== hash) return false;
		}
		return true;
	}

	function onSync(msg: SyncMessage) {
		if (resyncing || activeStrokeId || replay) return; // never yank the canvas from under a stroke in progress
		if (matchesServer(msg)) return;
		if (Date.now() - lastResyncAt < 30_000) return; // don't thrash if something keeps differing
		void resyncStrokes();
	}

	async function resyncStrokes() {
		resyncing = true;
		lastResyncAt = Date.now();
		try {
			const res = await DrawingService.joinRoom(code);
			if (!res.ok) return;
			console.warn('[draw] strokes differed from the server — re-synced');
			allStrokes = [...(res.strokes ?? [])];
			lastPoint = null;
			activeStrokeId = null;
			activeStroke = null;
			pendingPoints = [];
			syncCanUndo();
			loadGradually(0, false);
		} finally {
			resyncing = false;
		}
	}

	// ── Trace-image layers: move / resize the selected one ───────────────────
	// While dragging, the layer follows the pointer locally (dragRef) and its
	// position is relayed once per frame. The server only accepts moves from
	// whoever holds the layer, so this is optimistic: if someone else already has
	// it, the effect below drops the local drag.
	type Corner = 'nw' | 'ne' | 'sw' | 'se';
	type Edge = 'n' | 's' | 'e' | 'w';
	let dragRef = $state<IDrawReference | null>(null);
	const renderLayers = $derived(layers.map((l) => (dragRef && dragRef.id === l.id ? dragRef : l)));
	// Unlocked images take the pointer directly (drag / resize / rotate); locked ones are
	// static and let drawing through.
	const interactiveLayers = $derived(renderLayers.filter((l) => !l.locked));
	const controlledByOther = (id: string) =>
		!!refControllers[id] && refControllers[id].playerId !== selfId;
	// sx/sy: which side of the image's centre the corner is on (-1 = left/top, +1 = right/bottom).
	const CORNERS: { id: Corner; sx: -1 | 1; sy: -1 | 1; classes: string }[] = [
		{ id: 'nw', sx: -1, sy: -1, classes: 'top-0 left-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize' },
		{ id: 'ne', sx: 1, sy: -1, classes: 'top-0 right-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize' },
		{ id: 'sw', sx: -1, sy: 1, classes: 'bottom-0 left-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize' },
		{ id: 'se', sx: 1, sy: 1, classes: 'right-0 bottom-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize' }
	];

	// Crop handles sit on the middle of each side. Dragging one moves that side of the picture
	// in or out (along the image's own, possibly rotated, axis); the opposite side stays put.
	// sign: which way along the axis the side faces (-1 = left/top, +1 = right/bottom).
	const MIN_VISIBLE = 0.05; // same as the server: cropping always leaves 5% of the picture
	const EDGES: {
		id: Edge;
		axis: 'x' | 'y';
		sign: -1 | 1;
		side: keyof IDrawCrop;
		classes: string;
	}[] = [
		{ id: 'n', axis: 'y', sign: -1, side: 'top', classes: 'top-0 left-1/2 -translate-x-1/2 -translate-y-1/2 h-7 w-12 cursor-ns-resize' },
		{ id: 's', axis: 'y', sign: 1, side: 'bottom', classes: 'bottom-0 left-1/2 -translate-x-1/2 translate-y-1/2 h-7 w-12 cursor-ns-resize' },
		{ id: 'w', axis: 'x', sign: -1, side: 'left', classes: 'left-0 top-1/2 -translate-x-1/2 -translate-y-1/2 h-12 w-7 cursor-ew-resize' },
		{ id: 'e', axis: 'x', sign: 1, side: 'right', classes: 'right-0 top-1/2 translate-x-1/2 -translate-y-1/2 h-12 w-7 cursor-ew-resize' }
	];
	const isEdge = (kind: string): kind is Edge => kind === 'n' || kind === 's' || kind === 'e' || kind === 'w';
	// The layer this player is cropping right now: shows the cut-off part faintly as a guide.
	let croppingId = $state<string | null>(null);

	let refDrag: {
		pointerId: number;
		layerId: string;
		kind: 'move' | 'rotate' | Corner | Edge;
		start: IDrawReference;
		startPx: number;
		startPy: number;
	} | null = null;
	let refPending: IDrawReference | null = null;
	let refRaf: number | null = null;

	function paperPointer(e: PointerEvent) {
		const rect = canvasEl.getBoundingClientRect();
		return {
			px: (e.clientX - rect.left) / rect.width,
			py: (e.clientY - rect.top) / rect.height,
			ratio: rect.width / rect.height, // paper width / height, to turn width into height
			pw: rect.width,
			ph: rect.height
		};
	}

	const clampNum = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

	// Where the whole (uncropped) picture sits inside a layer's cropped box, in % of that box.
	function pictureStyle(layer: IDrawReference): string {
		const c = cropOf(layer);
		const keepX = 1 - c.left - c.right;
		const keepY = 1 - c.top - c.bottom;
		return `left: ${(-c.left / keepX) * 100}%; top: ${(-c.top / keepY) * 100}%; width: ${100 / keepX}%;`;
	}

	// Ghost of the cut-off part while cropping: the whole picture, with the visible box punched out.
	function ghostClip(layer: IDrawReference): string {
		const c = cropOf(layer);
		const l = c.left * 100;
		const t = c.top * 100;
		const r = (1 - c.right) * 100;
		const b = (1 - c.bottom) * 100;
		return `clip-path: polygon(evenodd, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, ${l}% ${t}%, ${l}% ${b}%, ${r}% ${b}%, ${r}% ${t}%, ${l}% ${t}%);`;
	}

	// Any angle -> degrees in (-180, 180].
	function normalizeAngle(deg: number): number {
		const wrapped = ((((deg + 180) % 360) + 360) % 360) - 180;
		return wrapped === -180 ? 180 : wrapped;
	}

	function beginRefDrag(e: PointerEvent, layer: IDrawReference, kind: 'move' | 'rotate' | Corner | Edge) {
		if (refDrag || layer.locked) return;
		if (e.pointerType === 'mouse' && e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();
		onSelect(layer.id);
		if (controlledByOther(layer.id)) return;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		const { px, py } = paperPointer(e);
		refDrag = {
			pointerId: e.pointerId,
			layerId: layer.id,
			kind,
			start: { ...layer },
			startPx: px,
			startPy: py
		};
		dragRef = { ...layer };
		croppingId = isEdge(kind) ? layer.id : null;
		DrawingService.refGrab(code, layer.id);
	}

	function moveRefDrag(e: PointerEvent) {
		if (!refDrag || e.pointerId !== refDrag.pointerId) return;
		const { px, py, ratio: paperRatio, pw, ph } = paperPointer(e);
		const s = refDrag.start;
		let next: IDrawReference;

		// Rotation is about the image's centre, so resizing and rotating are done in
		// pixels (the paper isn't square) and converted back to paper fractions.
		const startWidthPx = s.width * pw;
		const startHeightPx = startWidthPx / boxAspect(s);
		const centerX = s.x * pw + startWidthPx / 2;
		const centerY = s.y * ph + startHeightPx / 2;

		if (refDrag.kind === 'move') {
			next = { ...s, x: s.x + (px - refDrag.startPx), y: s.y + (py - refDrag.startPy) };
		} else if (refDrag.kind === 'rotate') {
			// The handle sits straight above the centre (angle -90°), so add 90° back.
			let degrees = (Math.atan2(py * ph - centerY, px * pw - centerX) * 180) / Math.PI + 90;
			const snapped = Math.round(degrees / 15) * 15; // gentle snap to 15° steps
			if (Math.abs(degrees - snapped) < 4) degrees = snapped;
			next = { ...s, rotation: normalizeAngle(degrees) };
		} else if (isEdge(refDrag.kind)) {
			const edge = EDGES.find((ed) => ed.id === refDrag!.kind)!;
			const crop = cropOf(s);
			const theta = (s.rotation * Math.PI) / 180;
			const horizontal = edge.axis === 'x';
			// The image's own x axis is (cos, sin); its y axis is (-sin, cos).
			const ax = horizontal ? Math.cos(theta) : -Math.sin(theta);
			const ay = horizontal ? Math.sin(theta) : Math.cos(theta);
			const fullWidthPx = startWidthPx / (1 - crop.left - crop.right); // the uncropped picture
			const len = horizontal ? startWidthPx : startHeightPx;
			const full = horizontal ? fullWidthPx : fullWidthPx / s.aspect;
			// Pointer position along that axis, measured from the box's centre.
			const along = (px * pw - centerX) * ax + (py * ph - centerY) * ay;
			// Can grow back out to the picture's real edge; never below 5% of it
			// (nor, sideways, below the server's minimum width of 5% of the paper).
			const maxLen = len + crop[edge.side] * full;
			const minLen = Math.min(len, Math.max(MIN_VISIBLE * full, horizontal ? 0.05 * pw : 0));
			const newLen = clampNum(edge.sign * along + len / 2, minLen, maxLen);
			const nextCrop = { ...crop, [edge.side]: clampNum(crop[edge.side] + (len - newLen) / full, 0, 1) };
			// The opposite side stays put, so the centre moves half the change towards the dragged side.
			const shift = (edge.sign * (newLen - len)) / 2;
			const newCenterX = centerX + shift * ax;
			const newCenterY = centerY + shift * ay;
			const widthPx = horizontal ? newLen : startWidthPx;
			const heightPx = horizontal ? startHeightPx : newLen;
			next = {
				...s,
				crop: nextCrop,
				width: widthPx / pw,
				x: (newCenterX - widthPx / 2) / pw,
				y: (newCenterY - heightPx / 2) / ph
			};
		} else {
			// The corner opposite the dragged one stays put; aspect ratio is preserved.
			const corner = CORNERS.find((c) => c.id === refDrag!.kind)!;
			const theta = (s.rotation * Math.PI) / 180;
			const cos = Math.cos(theta);
			const sin = Math.sin(theta);
			// Fixed corner in paper pixels: centre + R(θ)·(−corner offset).
			const offX = -corner.sx * (startWidthPx / 2);
			const offY = -corner.sy * (startHeightPx / 2);
			const fixedX = centerX + offX * cos - offY * sin;
			const fixedY = centerY + offX * sin + offY * cos;
			// Pointer relative to the fixed corner, in the image's own (unrotated) axes.
			const relX = px * pw - fixedX;
			const relY = py * ph - fixedY;
			const alongWidth = relX * cos + relY * sin;
			const widthPx = clampNum(corner.sx * alongWidth, 0.05 * pw, 1.5 * pw);
			const heightPx = widthPx / boxAspect(s);
			// New centre = fixed corner + R(θ)·(half of the new size, towards the dragged corner).
			const halfX = corner.sx * (widthPx / 2);
			const halfY = corner.sy * (heightPx / 2);
			const newCenterX = fixedX + halfX * cos - halfY * sin;
			const newCenterY = fixedY + halfX * sin + halfY * cos;
			next = {
				...s,
				width: widthPx / pw,
				x: (newCenterX - widthPx / 2) / pw,
				y: (newCenterY - heightPx / 2) / ph
			};
		}

		// Same limits as the server so the image never visibly jumps back.
		const height = (next.width * paperRatio) / boxAspect(next);
		next.x = clampNum(next.x, -next.width + 0.1, 0.9);
		next.y = clampNum(next.y, -height + 0.1, 0.9);

		dragRef = next;
		refPending = next;
		if (refRaf === null) {
			refRaf = requestAnimationFrame(() => {
				refRaf = null;
				flushRefMove();
			});
		}
	}

	function flushRefMove() {
		if (!refPending) return;
		DrawingService.refMove(
			code,
			refPending.id,
			refPending.x,
			refPending.y,
			refPending.width,
			refPending.rotation,
			cropOf(refPending)
		);
		refPending = null;
	}

	function endRefDrag(e: PointerEvent) {
		if (!refDrag || e.pointerId !== refDrag.pointerId) return;
		const { layerId } = refDrag;
		refDrag = null;
		croppingId = null;
		flushRefMove();
		DrawingService.refRelease(code, layerId);
		// Keep showing the dropped position until the server's final state arrives.
		setTimeout(() => {
			if (!refDrag) dragRef = null;
		}, 1200);
	}

	function abortRefDrag() {
		if (refRaf !== null) cancelAnimationFrame(refRaf);
		refRaf = null;
		refPending = null;
		refDrag = null;
		dragRef = null;
		croppingId = null;
	}

	// The server's authoritative state arrived (or the drag can no longer continue).
	$effect(() => {
		void layers;
		if (!refDrag) dragRef = null;
	});
	$effect(() => {
		if (refDrag) {
			const cur = layers.find((l) => l.id === refDrag!.layerId);
			if (!cur || cur.locked || controlledByOther(cur.id)) abortRefDrag();
		}
	});

	onMount(() => {
		allStrokes = [...initialStrokes];
		syncCanUndo();
		fitPaper();
		resizeObserver = new ResizeObserver(() => fitPaper());
		resizeObserver.observe(containerEl);

		const socket = MultiplayerService.getSocket();
		socket.on('draw:stroke:start', onRemoteStrokeStart);
		socket.on('draw:stroke:points', onRemoteStrokePoints);
		socket.on('draw:cleared', onCleared);
		socket.on('draw:undone', onUndone);
		socket.on('draw:sync', onSync);

		return () => {
			socket.off('draw:stroke:start', onRemoteStrokeStart);
			socket.off('draw:stroke:points', onRemoteStrokePoints);
			socket.off('draw:cleared', onCleared);
			socket.off('draw:undone', onUndone);
			socket.off('draw:sync', onSync);
		};
	});

	onDestroy(() => {
		resizeObserver?.disconnect();
		stopReplay();
		if (flushTimer !== null) clearTimeout(flushTimer);
		if (settleTimer !== null) clearTimeout(settleTimer);
		if (playbackRaf !== null) cancelAnimationFrame(playbackRaf);
		if (presentRaf !== null) cancelAnimationFrame(presentRaf);
	});
</script>

<div bind:this={containerEl} class="absolute inset-2 flex items-center justify-center">
	<div
		class="relative overflow-hidden rounded-xl border border-primary-200 bg-white shadow-md"
		style="width: {paperSize.width}px; height: {paperSize.height}px;"
	>
		<!-- Trace images: a stack of layers under the drawing (later = higher), so strokes
		     (and the eraser) never touch them. -->
		{#each renderLayers as layer (layer.id)}
			<!-- The box is the visible (cropped) part; the whole picture sits inside it, shifted
			     and clipped. -->
			<div
				class="pointer-events-none absolute z-0 overflow-hidden select-none"
				style="left: {layer.x * 100}%; top: {layer.y * 100}%; width: {layer.width *
					100}%; aspect-ratio: {boxAspect(layer)}; opacity: {layer.opacity}; transform: rotate({layer.rotation}deg);"
			>
				<img
					src={layer.url}
					alt=""
					draggable="false"
					class="absolute max-w-none select-none"
					style={pictureStyle(layer)}
				/>
			</div>
		{/each}
		<canvas
			bind:this={canvasEl}
			class="relative z-[1] block h-full w-full cursor-none select-none"
			style="touch-action: pinch-zoom; -webkit-touch-callout: none; -webkit-user-select: none;"
			oncontextmenu={(e) => e.preventDefault()}
			onpointerdown={(e) => {
				if (selectedId || blockDraw) {
					// First click only drops the focus; the next one draws.
					e.preventDefault();
					onSelect(null);
					return;
				}
				handlePointerDown(e);
			}}
			onpointermove={handlePointerMove}
			onpointerup={handlePointerEnd}
			onpointercancel={handlePointerEnd}
			onpointerleave={handlePointerLeave}
		></canvas>
		<!-- Unlocked images sit above the drawing and take the pointer: click to select,
		     drag to move; the selected one also gets resize / rotate handles. -->
		{#each interactiveLayers as layer (layer.id)}
			{@const selected = layer.id === selectedId}
			{@const busy = controlledByOther(layer.id)}
			<div
				class="absolute cursor-move {selected ? 'z-10' : 'z-[5]'} {selected
					? busy
						? 'border-2 border-dashed border-amber-400'
						: 'border-2 border-dashed border-primary-500'
					: 'border border-transparent hover:border-primary-300'}"
				style="left: {layer.x * 100}%; top: {layer.y * 100}%; width: {layer.width * 100}%; aspect-ratio: {boxAspect(layer)}; transform: rotate({layer.rotation}deg); touch-action: none;"
				role="presentation"
				onpointerdown={(e) => beginRefDrag(e, layer, 'move')}
				onpointermove={moveRefDrag}
				onpointerup={endRefDrag}
				onpointercancel={endRefDrag}
			>
				{#if selected && busy}
					<span class="absolute top-1 left-1 rounded bg-amber-400/90 px-2 py-0.5 text-[10px] font-medium text-gray-900">
						{refControllers[layer.id]?.name ?? 'เพื่อน'} กำลังจัดรูป
					</span>
				{:else if selected}
					{#if croppingId === layer.id}
						<!-- -inset-[2px]: line up with the picture box, not the inside of the 2px border -->
						<span class="pointer-events-none absolute -inset-[2px]">
							<img
								src={layer.url}
								alt=""
								draggable="false"
								class="absolute max-w-none opacity-30 select-none"
								style="{pictureStyle(layer)} {ghostClip(layer)}"
							/>
						</span>
					{/if}
					<!-- Rotate handle: drag around the image's centre (snaps to 15° steps) -->
					<span
						class="absolute top-4 left-1/2 flex h-7 w-7 -translate-x-1/2 cursor-grab items-center justify-center rounded-full border-2 border-white bg-primary-500 text-sm leading-none text-white shadow-md active:cursor-grabbing"
						role="presentation"
						title="หมุนรูป"
						onpointerdown={(e) => beginRefDrag(e, layer, 'rotate')}
					>
						↻
					</span>
					<button
						type="button"
						class="absolute right-2 bottom-2 cursor-pointer rounded-full border-2 border-white bg-primary-500 px-2.5 py-1 text-xs font-medium text-white shadow-md"
						title="ล็อกรูป (ลอกลาย) แล้ววาดทับได้เลย"
						onpointerdown={(e) => e.stopPropagation()}
						onclick={() => onLock(layer.id)}
					>
						🔒 ล็อก
					</button>
					{#each CORNERS as corner (corner.id)}
						<span
							class="absolute h-6 w-6 rounded-full border-2 border-white bg-primary-500 shadow-md {corner.classes}"
							role="presentation"
							title="ย่อ/ขยายรูป"
							onpointerdown={(e) => beginRefDrag(e, layer, corner.id)}
						></span>
					{/each}
					<!-- Crop handles: a solid bar on the middle of each side (wider invisible hit area). -->
					{#each EDGES as edge (edge.id)}
						<span
							class="absolute flex items-center justify-center {edge.classes}"
							role="presentation"
							title="ครอปรูป (ลากเพื่อตัดขอบ)"
							onpointerdown={(e) => beginRefDrag(e, layer, edge.id)}
						>
							<span
								class="block rounded-full border-2 border-white bg-primary-500 shadow-md {edge.axis === 'y'
									? 'h-3.5 w-9'
									: 'h-9 w-3.5'}"
							></span>
						</span>
					{/each}
				{/if}
			</div>
		{/each}
		{#if loadPercent !== null}
			<div
				class="pointer-events-none absolute top-3 left-1/2 z-20 -translate-x-1/2 rounded-full bg-white/90 px-3 py-1 text-xs font-medium text-primary-600 shadow-md"
				role="status"
			>
				กำลังโหลดภาพ {loadPercent}%
			</div>
		{/if}
		{#if cursor.visible && tool === 'bucket'}
			<!-- Tilted bucket pouring the chosen colour; the drip at its lower-left is the fill point (3, 25). -->
			<svg
				class="pointer-events-none absolute z-20 overflow-visible"
				style="left: {cursor.x - 3}px; top: {cursor.y - 25}px; width: 28px; height: 28px;"
				viewBox="0 0 28 28"
				aria-hidden="true"
			>
				<g transform="rotate(-35 14 14)" stroke="#1f2937" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">
					<path d="M9 9 Q14 2 19 9" fill="none" />
					<path d="M7 10 L21 10 L19 23 Q14 25 9 23 Z" fill="white" />
					<ellipse cx="14" cy="10" rx="7" ry="2.2" fill={color} />
				</g>
				<path d="M3 15 Q1 20 3 22.5 Q5 20 3 15 Z" fill={color} stroke="#1f2937" stroke-width="1.2" stroke-linejoin="round" />
				<circle cx="3" cy="25" r="2" fill={color} stroke="white" stroke-width="1" />
			</svg>
		{:else if cursor.visible}
			<div
				class="pointer-events-none absolute z-20 rounded-full"
				style="left: {cursor.x - brushDiameter / 2}px; top: {cursor.y - brushDiameter / 2}px; width: {brushDiameter}px; height: {brushDiameter}px; border: 1.5px {tool ===
				'eraser'
					? 'dashed'
					: 'solid'} rgba(31, 41, 55, 0.75); box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.9); background-color: {tool ===
				'eraser'
					? 'rgba(255, 255, 255, 0.5)'
					: `${color}55`};"
			></div>
		{/if}
	</div>
</div>

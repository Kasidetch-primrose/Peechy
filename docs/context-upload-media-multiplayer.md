# Peechy — Context Prompt: ระบบ Upload, คลังรูป (Media Library), Multiplayer และโครงสร้างข้อมูล

> ใช้ไฟล์นี้เป็น context ให้ AI/นักพัฒนาที่จะมาทำงานต่อ · อิงโค้ดจริง ณ 2026-12-15 (หลัง merge PR #7 multiplayer)
> หมายเหตุ: `CLAUDE.md` บางส่วนล้าสมัยแล้ว (ยังเรียกตาราง `images` / `image_hints`) — ให้ยึดไฟล์นี้และ `src/lib/server/db/*Model.ts` เป็นหลัก

---

## 1. ภาพรวม

Peechy มี 2 process:

| Process | ที่อยู่ | หน้าที่ |
|---|---|---|
| **เว็บแอป** SvelteKit | `src/` | หน้าเว็บ, REST API, อัปโหลดไฟล์ไป R2, ออก token ให้ realtime |
| **realtime-server** Node + Socket.IO | `realtime-server/` | Multiplayer (โหมดกองรูป) และ Draw Together — state อยู่ใน Redis, เขียนผลลง Postgres ตอนจบเกม |

ทั้งสองใช้ Postgres ตัวเดียวกัน ไฟล์รูปทั้งหมดอยู่ Cloudflare R2 (public URL = `R2_PUBLIC_URL`)

---

## 2. ระบบ Upload

### 2.1 จุดอัปโหลด

| Endpoint | ใช้กับ | หมายเหตุ |
|---|---|---|
| `POST /api/upload-image` | รูปในเกม (reveal), ปกเกม, รูป reference, รูปในกอง multiplayer | รับ `multipart/form-data`: `file` + `purpose` (`reveal` \| `game-thumbnail` \| `reference`, ค่าอื่น → `reveal`) ใช้ได้ทั้ง guest และ user |
| `POST /api/upload-media` | รูป + **ไฟล์เสียง** (คลังสื่อ / Quiz) | `file` + `purpose` (`quiz` default \| `reveal` \| `game-thumbnail` \| `reference`) + `durationMs` (เสียง, browser วัด, ≤ 2 นาที) · เสียง MP3/M4A/AAC/WAV/WebM/OGG ≤ 10 MB เข้า `media-audio/` · ตรวจชนิดจาก magic bytes (`media-sniff.ts`) |
| `POST /api/media/youtube` | เพิ่มคลิป YouTube เข้าคลัง (login) | `{ url }` → แถว `kind='youtube'` 1 แถวต่อเจ้าของต่อคลิป, ชื่อคลิปจาก oEmbed |
| `POST /api/users/me/avatar` | รูปโปรไฟล์ | endpoint แยก, ลบไฟล์เก่าใน R2 ได้ |
| `POST /api/artworks` | ผลงาน Draw Together | ใช้ `putObject()` เขียน key ตายตัว + JSON เส้นวาด |

### 2.2 ขั้นตอน (`src/lib/server/upload.ts` → `uploadImage()`)

1. ตรวจชนิดไฟล์จาก **magic bytes** (ไม่เชื่อ `file.type`): `image/png`, `image/jpeg`, `image/webp`, `image/gif` และขนาด ≤ 5 MB (client ตรวจซ้ำใน `MediaPicker` / `stores/multiplayer`) — `uploadImage()` เป็น wrapper ของ `uploadMedia()` กลาง
2. เขียนลง R2 ที่ key `game-images/{uuid}.{ext}` (ทุก purpose ใช้โฟลเดอร์เดียวกัน)
3. คำนวณ `sha256`, `width`/`height` (`image-dimensions.ts`)
4. คืน `{ key, url, mime, sizeBytes, sha256, width, height }`

### 2.3 การบันทึกลง DB หลังอัปโหลด

- **User ที่ login** → `mediaLogic.recordUpload()` สร้างแถว `media` ทันที `status = 'ready'` (รูปเข้าคลังเลย แม้จะไม่ได้เซฟเกม) → response มี `mediaId`
- **Guest** → ไม่มีแถว `media` ตอนอัปโหลด จะถูกสร้างตอนเซฟเกมผ่าน `ensureMediaForUrl()` โดยใช้ `owner_token = games.creator_token`
- ถ้าสร้างแถว media ล้มเหลว **ไม่ทำให้การอัปโหลดล้ม** (เซฟเกมทีหลังจะลิงก์ให้เอง)

`ensureMediaForUrl(exec, url, owner, purpose)` (`src/lib/server/logic/media/index.ts`) — idempotent:
หา/สร้างแถว media ตาม URL (หรือ storage key) แล้วคืน id; ถ้าแถวเคยถูกซ่อน (`deleted_at`) จะเอากลับมา
ถูกเรียกตอน: สร้าง/แก้รูปในเกม (`logic/images`), สร้าง/แก้ปกเกม (`logic/games`), เปลี่ยน avatar (`logic/users`), publish artwork

### 2.4 การลบไฟล์

- ลบจริงใน R2 มีแค่กรณีเปลี่ยน avatar (`deleteImage()` + `markFileDeleted()` → `status = 'deleted'`)
- **ยังไม่มี GC**: `status = 'pending'` + index `media_pending_idx` เตรียมไว้แล้วแต่ยังไม่ได้ใช้ (`recordUpload` ตั้ง `ready` ตรงๆ)
- ไฟล์ของ guest ที่อัปโหลดแล้วไม่ได้เซฟเกม และรูปในกอง multiplayer ของ guest → ค้างใน R2 โดยไม่มีแถว media

---

## 3. คลังรูป (Media Library)

- **API**: `GET /api/media?page=1&limit=40&kind=image,gif&q=` — login เท่านั้น (guest ไม่มีคลัง เพราะไฟล์ของ guest ผูกกับเกม ไม่ใช่ผูกกับคน)
  - `kind`: comma list ของ `image|gif|audio|youtube` หรือ `all` · **default `image,gif`** (client เดิมได้ผลเหมือนเดิม) · `q`: ค้นชื่อไฟล์/ชื่อคลิป
- **เงื่อนไขที่แสดง** (`listForOwner`): `owner_id = ฉัน`, `deleted_at IS NULL`, `status <> 'deleted'`, `kind IN (...)`, `purpose NOT IN ('avatar','artwork')` เรียงใหม่สุดก่อน
- คืน `usedInRounds` (จำนวนรอบใน reveal_images ที่ยังไม่ถูกลบ) และ `usedAsCover` (จำนวนเกมที่ใช้เป็นปก)
- **Client**: `MediaService.list()` / `MediaService.upload()` (`src/lib/data/services/media`), type `IMediaItem` (`src/lib/data/interface/media`)
- **UI**: `src/lib/components/MediaPicker.svelte` (สไตล์ Canva "Uploads")
  - `docked` (จอกว้าง): แผงข้างหน้า คลิกรูป = ใช้ทันที (`onPick`), `target` = `rounds` | `cover` | `slot`
  - overlay (จอแคบ): slide จากซ้าย / bottom sheet บนมือถือ เลือกแล้วกดยืนยัน (`onConfirm`), รองรับ `multiple`
  - อัปโหลดจากในแผงได้ (เข้าคลังทันที), จัดเป็น justified rows ตามสัดส่วนจริง
  - ใช้ใน `/game/create` และ lobby multiplayer
- **ยังไม่มี**: API ลบ/ซ่อนรูปออกจากคลัง (คอลัมน์ `deleted_at` มีแล้ว), dedupe ด้วย sha256 (มี index `media_sha256_idx` แล้ว)

---

## 4. Multiplayer — โหมดกองรูปส่วนกลาง (Pool Mode)

Spec เต็ม: `docs/multiplayer-pool-spec.md` · โหมดนี้ **แทนที่** โหมดเดิม (เล่นเกมของคนอื่น) ทั้งหมด
จุดเข้า: Navbar → `/game/multiplayer` (สร้างห้อง) หรือกรอกรหัสห้อง 5 ตัว

### 4.1 หน้าเว็บ / โค้ดฝั่งแอป

| ไฟล์ | หน้าที่ |
|---|---|
| `src/routes/game/multiplayer/+page.svelte` | สร้างห้อง (`RoomConfigForm`) |
| `.../lobby/[code]` | lobby: อัปโหลด/เลือกรูปจากคลัง, ใส่คำตอบ/คำใบ้, ปุ่มพร้อม, host แก้ config |
| `.../play/[code]`, `.../result/[code]` | หน้าเล่น / หน้าผล |
| `src/lib/data/stores/multiplayer` | store หลัก + `resolveImageSource()`, `addPoolImage()`, `updatePoolImage()` |
| `src/lib/data/services/multiplayer` | socket.io client (ขอ token ใหม่ทุกครั้งที่ connect) |
| `src/lib/components/multiplayer/PoolImageCard.svelte` | การ์ดรูปของตัวเองใน lobby |
| `src/lib/utils/guest-identity.ts` | ชื่อเล่น guest + `fetchRealtimeIdentity()` |
| `src/routes/api/realtime/token/+server.ts` | ออก token ให้ realtime-server |

### 4.2 Identity

`POST /api/realtime/token` sign JWT HS256 ด้วย `REALTIME_TOKEN_SECRET` (audience `peechy-realtime`, secret แยกจาก auth ของแอป)
- login → `{ sub: userId, kind: 'user' }` อายุ 12 ชม.
- guest → server สุ่ม `guest_xxxxxxxx` → `{ sub, kind: 'guest' }` อายุ 180 วัน เก็บ token ใน localStorage

realtime-server ตรวจใน `io.use()` (`realtime-server/src/auth.ts`) → `socket.data.playerId` **ทุก handler ใช้ id จาก token เท่านั้น** ชื่อเล่นมาจาก handshake (แค่ trim ≤ 24 ตัว)

### 4.3 Flow การเพิ่มรูปเข้ากอง

1. ไฟล์ใหม่ → client `POST /api/upload-image` (purpose `reveal`) ได้ URL (ถ้า login รูปเข้าคลังด้วย) / หรือเลือก URL จากคลัง
2. ส่งแค่ URL ผ่าน socket `pool:add { code, url, answer?, hints? }` — **ไฟล์ไม่วิ่งผ่าน socket**
3. server ตรวจ `isAllowedImageUrl` (ต้องขึ้นต้นด้วย `R2_PUBLIC_URL`), ประทับ `uploaderId` จาก socket, เช็คเพดานต่อคนและ ≤ 60 รูปต่อห้อง
4. รูปเข้ากองทันที คำตอบว่างได้ก่อน → แก้ทีหลังด้วย `pool:update` (url/answer/hints แยกส่วนได้, autosave)
5. server ส่ง `pool:counts { counts, missing }` ให้ทั้งห้อง (**แค่จำนวน ไม่มีรูป** กัน spoil) และ `pool:mine` ให้เจ้าของทาง room ส่วนตัว `player:{id}`

ข้อจำกัด: คำตอบ ≤ 100 ตัว, คำใบ้ ≤ 5 ข้อ × ≤ 120 ตัว

### 4.4 Lobby → เริ่มเกม

- `room:ready` (ไม่ใช่ host): ได้เมื่อรูปของตัวเองมีคำตอบครบ — ระหว่างพร้อมแก้รูปไม่ได้
- `room:start` (host): ต้อง ≥ 2 คนออนไลน์, ทุกคนที่ออนไลน์ (ยกเว้น host) พร้อม, รูปของคนออนไลน์มีคำตอบครบ — รูปไม่มีคำตอบของคนที่หลุดถูกตัดทิ้ง
- เริ่มแล้วห้ามแก้รูป/config

**Room Config** (`realtime-server/src/roomConfig.ts`, host ตั้งตอนสร้าง หรือ `room:updateConfig` ใน lobby)

| ค่า | ช่วง | default |
|---|---|---|
| `turnDurationSec` | 15 / 30 / 60 | 30 |
| `gridSize` | 3–6 | 5 |
| `maxReveal` | ตั้งไม่ได้ = gridSize² เสมอ | 25 |
| `maxImagesPerPlayer` | 1–10 | 3 |

### 4.5 กติกาการเล่น

- 1 รูป = 1 Image Round ที่มีหลาย Turn, ทุกคนผลัดกันเล่นรูปเดียวกัน **ยกเว้นเจ้าของรูป** (นั่งดู)
- 1 Turn: เปิดได้ 1 ช่อง, ทายได้ 2 ครั้ง, ใช้ hint ได้ (hint เปิดแล้วทุกคนเห็น)
- ลำดับ: queue สุ่มครั้งเดียวตอนเริ่ม วนต่อเนื่องข้ามรูป ข้ามเจ้าของรูปและคนที่หลุด (`turnOrder.ts` → `nextEligibleIndex`)
- เลือกรูปถัดไป (`imagePool.ts` → `pickNextImage`): เลี่ยงเจ้าของเดียวกับรูปก่อน → เลือกจากคนที่เหลือรูปมากสุด → สุ่ม
- รูปจบเมื่อมีคนทายถูก หรือเปิดครบทั้งกระดาน (ไม่มีผู้ชนะ); รูปที่ไม่มีใครมีสิทธิ์เล่นจบแบบ "ไม่มีใครทายถูก"
- เกมจบเมื่อหมดรูป หรือคนออนไลน์ < 2
- Reconnect: หลุดได้ไม่เกิน 15 วิ (`RECONNECT_GRACE_SEC`) ยังถือว่าอยู่ กลับมาเห็น state เดิม (`room:state` snapshot); กด "ออกจากเกม" = หมดตาทันที

### 4.6 คะแนน (`realtime-server/src/scoring.ts`)

- **Guess**: `round((1 − R/T) × 100)` — R = ช่องที่เปิด, T = gridSize²
- **Hint**: หัก `round(100 / T)` จากคนกด
- **Uploader**: ทายถูก ? `round(100 × R/T ÷ G)` : 0 — G = จำนวนคนที่มีสิทธิ์ทายรูปนั้นตอนเริ่มรอบ
- **รวม** = guessScore + uploadScore ใช้จัดอันดับ

### 4.7 การเก็บข้อมูลของ Multiplayer

**ระหว่างเล่น → Redis เท่านั้น** (`realtime-server/src/roomManager.ts`, TTL 4 ชม. ต่ออายุทุก activity)

| Key | ชนิด | เนื้อหา |
|---|---|---|
| `room:{code}` | hash | `RoomState`: config, hostId, status (`lobby`/`playing`/`finished`), roundNumber, currentImageId, currentUploaderId, roundEligibleCount, currentTurnPlayerIndex, globalRevealedTiles, revealedHintCount |
| `room:{code}:players` | hash | playerId → `Player { id, name, guessScore, uploadScore, connected, joinedAt, ready?, disconnectedAt? }` |
| `room:{code}:queue` | list | ลำดับผู้เล่น |
| `room:{code}:turn` | hash | `TurnState { playerId, startedAt, tileOpened, guessAttempts }` |
| `room:{code}:images` | hash | imageId → `PoolImage { id, uploaderId, url, answer, hints[], status: pending/playing/done, result? }` — **มีคำตอบ ห้ามส่งให้ client ตรงๆ** (ใช้ `publicImage` / `ownImage`) |

- Timer และ room lock (`roomLock.ts` → `withRoomLock`) อยู่ใน memory → **realtime-server ต้องรัน process เดียว**
- ไม่มีตาราง Postgres สำหรับรูปในห้อง (อายุแค่ช่วงห้อง)

**ตอนจบเกม → Postgres** (`realtime-server/src/db.ts` → `persistMultiplayerResults`, แอปอ่านอย่างเดียว)
- สร้างแถว `multiplayer_rooms` เสมอ (`mode='pool'`, `game_id = null`, `host_id = null` ถ้า host เป็น guest)
- สร้างแถว `multiplayer_results` เฉพาะผู้เล่นที่ login (rank นับ guest ด้วย)

### 4.8 ข้อจำกัด/งานค้างที่รู้อยู่

- `imageUrl` เป็น R2 URL สาธารณะ — เปิด devtools ดูรูปเต็มได้ (อนาคต: ตัด tile ฝั่ง server)
- ยังไม่มีตารางผลรายรูป (`multiplayer_round_results`) — สรุปรายรูปอยู่ใน Redis/`game:finished` เท่านั้น
- ไฟล์รูปของห้องที่จบแล้วค้างใน R2 — แผน: เพิ่ม purpose `'room'` + GC
- realtime-server ต้อง deploy แยก (Railway) และต้องตั้ง env: `DATABASE_URL`, `REDIS_URL`, `REALTIME_TOKEN_SECRET`, `R2_PUBLIC_URL`, `CORS_ORIGIN`
- dev: ต้องมี Redis ที่ `localhost:6379`; ทดสอบ logic ด้วย `npm test` ใน `realtime-server/`

### 4.9 Socket events หลัก

- Client → Server: `room:create`, `room:join`, `room:leave`, `room:updateConfig`, `room:ready`, `room:start`, `pool:add`, `pool:update`, `pool:remove`, `turn:revealTile`, `turn:submitGuess`, `turn:useHint`
- Server → Client: `room:playerJoined`, `room:playerLeft`, `room:playerRemoved`, `room:playerReady`, `room:hostChanged`, `room:configChanged`, `room:state`, `room:error`, `pool:counts`, `pool:mine`, `game:started`, `image:advanced`, `round:prepare`, `turn:started`, `tile:revealed`, `turn:forceReveal`, `turn:hintUsed`, `round:revealAnswer`, `game:finished`
- Draw Together ใช้ server/socket เดียวกัน prefix `draw:*` (`draw.ts`, `drawRoomManager.ts`)

---

## 5. โครงสร้างฐานข้อมูล (Postgres / Drizzle)

Schema อยู่ที่ `src/lib/server/db/*Model.ts` (รวมใน `schema.ts`) · `baseColumns` = `id serial`, `created_at`, `deleted_at` (soft delete: null = ใช้งานอยู่)
Migration ตั้งแต่ 0008 เป็นต้นไปรันด้วยสคริปต์ `scripts/migrate-00xx-*.mjs` (dry-run เป็นค่าเริ่มต้น, ใส่ `--apply` เพื่อรันจริง, idempotent) ไม่ได้ใช้ `drizzle-kit migrate`

### 5.1 ชนิดของเกม (Game Type) — แพทเทิร์น core + extension table

```
games (core, ทุกชนิดเกม)                 reveal_games (extension 1:1 ของ type='reveal')
├─ id serial PK                          ├─ game_id  PK ─┐
├─ type varchar(32) default 'reveal'     ├─ game_type = 'reveal' (CHECK) ─┤ composite FK
│   CHECK type IN ('reveal')             │                                 └→ games(id, type)
├─ UNIQUE (id, type)  ← ให้ FK อ้างได้   ├─ difficulty   ← source of truth
└─ ...                                   └─ created_at
```

- `games.type` บอกชนิดเกม ตอนนี้มีแค่ `'reveal'` (เกมเปิดช่องทายภาพ) — type ใน TS: `GameType = 'reveal'`
- ข้อมูลเฉพาะชนิดเกมอยู่ในตาราง extension ที่ key ด้วย `game_id` + composite FK `(game_id, game_type) → games(id, type)` รับประกันว่าแถวใน `reveal_games` ชี้ไปที่เกมชนิด reveal เท่านั้น
- `games.difficulty` เป็น **LEGACY** ยังเขียนอยู่ และ trigger `games_sync_reveal_games` sync ไป `reveal_games.difficulty` (รอ contract phase ค่อยลบ)
- **ถ้าจะเพิ่มชนิดเกมใหม่**: เพิ่มค่าใน CHECK `games_type_check` + `GameType`, สร้างตาราง `<type>_games` แบบเดียวกับ `reveal_games` และตารางรอบ/ข้อมูลของชนิดนั้น
- multiplayer pool mode **ไม่ผูกกับ games** (`game_id` null)

### 5.2 ตารางทั้งหมด

**เกม (Reveal)**

| ตาราง | คอลัมน์สำคัญ | หมายเหตุ |
|---|---|---|
| `games` | type, name, description, creator_id→users (null = guest), creator_token (guest), difficulty (legacy), is_public, likes, play_count, thumbnail_url, thumbnail_media_id→media, thumbnail_position_x/y | core ของทุกชนิดเกม |
| `reveal_games` | game_id PK, game_type, difficulty | extension 1:1 |
| `reveal_images` | game_id→games, name, image_url, media_id→media, thumbnail_url, fit (`contain`/`cover`), answer, hint, grid_size, order_index, time_limit (วิ, null = ไม่จำกัด), max_reveal | 1 แถว = 1 รูป/รอบ (เดิมชื่อ `images`) |
| `reveal_image_hints` | image_id→reveal_images, hint, order_index | คำใบ้หลายข้อต่อรูป (เดิมชื่อ `image_hints`) |
| view `images`, `image_hints` | — | compat view จาก migration 0011 **แอปห้ามใช้** realtime-server เลิกใช้แล้ว → ลบได้ |
| `game_sessions` | user_id, game_id, current_image_index, revealed_tiles jsonb, undo_stack jsonb, score, is_finished | เล่นคนเดียว |

**คลังรูป**

| ตาราง | คอลัมน์สำคัญ | หมายเหตุ |
|---|---|---|
| `media` | id uuid, owner_id→users (null = guest), owner_token (creator_token ของเกม guest), kind, purpose, status, storage_key (R2 key; null = external/YouTube), url, mime, size_bytes, width, height, duration_ms, poster_url/key, external_id (YouTube), sha256, original_name, updated_at, deleted_at | 1 แถว = 1 ไฟล์ |

ค่าใน `media` (CHECK constraint):
- `kind`: `image` \| `gif` \| `audio` \| `video` \| `youtube` (video เตรียมไว้ ยังไม่ใช้) — audio/youtube เพิ่มใน migration 0013
- `purpose`: `reveal` \| `game-thumbnail` \| `avatar` \| `artwork` \| `reference` \| `quiz`
- `status`: `pending` (อัปแล้วยังไม่ยืนยัน, GC ลบได้) \| `ready` \| `deleted` (ไฟล์ใน R2 ถูกลบแล้ว)
- `deleted_at` = ซ่อนจากคลังของเจ้าของ (ไฟล์อาจยังถูกใช้อยู่) — คนละความหมายกับ `status='deleted'`
- Unique: `url` (ยกเว้น youtube), `storage_key`, `(coalesce(owner_id, owner_token), external_id)` สำหรับ youtube · youtube ต้องมี `external_id` และไม่มี `storage_key` (`ensureYoutubeMedia()`)
- ถูกอ้างโดย: `reveal_images.media_id`, `games.thumbnail_media_id`, `users.avatar_media_id`, `artworks.media_id`

**Multiplayer**

| ตาราง | คอลัมน์สำคัญ | หมายเหตุ |
|---|---|---|
| `multiplayer_rooms` | code (5), game_id (null ใน pool), host_id (null = guest), mode (`game` เก่า / `pool`), grid_size, max_reveal, image_count, finished_at | เขียนโดย realtime-server ตอนจบเกม |
| `multiplayer_results` | room_id, user_id, score (= guess + upload), guess_score, upload_score, rank | เฉพาะผู้เล่นที่ login |

**ผู้ใช้ / อื่นๆ**

| ตาราง | หมายเหตุ |
|---|---|
| `users` | username, email, password, is_verified, is_admin, avatar_url, avatar_crop jsonb `{x,y,zoom,aspect}`, avatar_media_id |
| `user_game_likes`, `user_saved_games` | PK (user_id, game_id) |
| `user_oauth_accounts` | provider + provider_user_id (unique) |
| `artworks` | ผลงาน Draw Together (id uuid กันเดา link), image_url, media_id, source_url (JSON เส้นวาดใน R2), canvas_ratio, creator_id/creator_name |
| `artwork_collaborators` | ทุกคนในห้องตอน publish, role `creator`/`collaborator` |
| `announcements` | ประกาศจาก /admin (tone, display banner/popup/both, ช่วงเวลา) |
| `site_settings` | key → value jsonb |

---

## 6. กฎที่ต้องรักษาเวลาแก้โค้ดส่วนนี้

1. ไม่ส่ง answer / hint ที่ยังไม่เปิดให้ client ก่อนเวลา (เจ้าของรูปเห็นของตัวเองใน lobby ได้)
2. ไม่โชว์รูปของคนอื่นใน lobby — ส่งแค่จำนวน
3. realtime-server ใช้ `socket.data.playerId` เท่านั้น ไม่เชื่อ id จาก payload
4. handler ที่อ่าน-แล้ว-เขียน state ของห้องต้องห่อ `withRoomLock` และห้ามเรียกซ้อนในห้องเดียวกัน
5. URL รูปที่รับจาก client ต้องผ่าน `isAllowedImageUrl` (เป็นไฟล์ใน R2 ของเราเท่านั้น)
6. เวลาลิงก์รูปกับเกม/ปก/avatar/artwork ให้ผ่าน `ensureMediaForUrl()` เสมอ เพื่อให้มีแถว `media`
7. Soft delete ทุกตาราง — query ต้องกรอง `deleted_at IS NULL`
8. UI เป็นภาษาไทย, error message ฝั่ง server ที่ผู้ใช้เห็นเป็นภาษาไทย

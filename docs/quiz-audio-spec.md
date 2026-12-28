# Peechy — Spec: เกม Quiz (เลือกคำตอบ) + เสียง/YouTube ในคลังสื่อ

> แบบออกแบบที่ตรวจเทียบโค้ดจริงแล้ว ณ 2026-12-15 · อิงแนวคิดจากเอกสารออกแบบ Quiz ที่คุยกันไว้
> แต่แก้จุดที่ไม่ตรงกับระบบจริง (ดูหัวข้อ 0) · อ่านคู่กับ `docs/context-upload-media-multiplayer.md`

> [!WARNING]
> **ต้องรัน migration 0013 กับฐานข้อมูลจริงก่อน deploy โค้ด Phase 1** (ยังไม่ได้รัน ณ 2026-12-15)
> ถ้าไม่รัน การบันทึกไฟล์เสียง / YouTube / purpose `quiz` จะติด CHECK constraint เดิม
> ```bash
> node --env-file=.env scripts/migrate-0013-media-audio.mjs          # dry run (rollback)
> node --env-file=.env scripts/migrate-0013-media-audio.mjs --apply  # รันจริง
> ```
> รันแล้วให้ลบกล่องนี้ออก (และบรรทัด Pending migrations ใน `CLAUDE.md`)

---

## 0. จุดที่แก้จากแบบเดิม (สำคัญ)

| # | แบบเดิมเสนอ | ปัญหาเมื่อเทียบโค้ดจริง | ที่ใช้ใน spec นี้ |
|---|---|---|---|
| 1 | Builder ส่ง `mediaId` ของสื่อมาตอนบันทึก | Guest **ไม่มีแถว media ตอนอัปโหลด** (`/api/upload-image` คืน `mediaId: null`) จึงไม่มี id ให้ส่ง และการรับ `mediaId` ตรงๆ จาก client ต้องตรวจเจ้าของเพิ่ม | Client ส่ง **`url`** (ไฟล์ R2) หรือ **`youtubeUrl`** · server แปลงเป็น `media_id` เองผ่าน `ensureMediaForUrl()` / `ensureYoutubeMedia()` โดยใช้เจ้าของเกมเป็นเจ้าของสื่อ (กฎข้อ 6 เดิม) |
| 2 | ตาราง Quiz มี `display_mode` | ชนิดการแสดงผลรู้ได้จาก `media.kind` อยู่แล้ว ค่าซ้ำซ้อนและขัดกันได้ | **ตัดออก** — `MediaRenderer` เลือกจาก `kind` |
| 3 | จับเวลาฝั่ง server | ไม่มีคอลัมน์ไหนบอกว่าข้อนั้นถูกส่งให้ผู้เล่นเมื่อไร → server ตรวจหมดเวลาไม่ได้ | `quiz_sessions.current_question_started_at` ตั้งตอน server ส่งข้อถัดไป |
| 4 | `shuffle_questions` | ถ้าสุ่มทุกครั้งที่โหลด รีเฟรชหน้าแล้วลำดับเปลี่ยน / ข้ามข้อได้ | สุ่มครั้งเดียวตอนสร้าง session เก็บใน `quiz_sessions.question_order jsonb` |
| 5 | Guest เล่นได้ด้วย `guest_token` | ยังไม่มี guest identity ฝั่งแอป (ของ realtime ใช้ secret แยก) | `POST /api/quiz/sessions` คืน **`sessionToken`** สุ่ม (เก็บ sha256 ใน DB) ทุกคำขอของ session ต้องแนบ token — ใช้ได้ทั้ง guest และ user |
| 6 | คำตอบถูกได้ 1 ข้อ (ตรวจในแอป) | ตรวจแค่ในโค้ดพลาดได้ | partial unique index `(question_id) WHERE is_correct AND deleted_at IS NULL` |
| 7 | `purpose` ใหม่ไม่ระบุชัด | `listForOwner` กรอง `purpose IN ('reveal','game-thumbnail','reference')` ถ้าไม่แก้ สื่อของ Quiz จะไม่โผล่ในคลัง | เพิ่ม `purpose = 'quiz'` และคลังกรองตาม **kind** เป็นหลัก (ไม่กรอง purpose ยกเว้นตัด `avatar`/`artwork`) |
| 8 | ความยาวเสียงตรวจที่ server | Node ไม่มี ffprobe ในโปรเจกต์ การ parse ทุก format เองไม่คุ้ม | Client วัด `durationMs` ด้วย `<audio>` แล้วส่งมา ใช้แสดงผลเท่านั้น · server บังคับ **ขนาดไฟล์ + magic bytes** (สิ่งที่มีผลด้านความปลอดภัย/ค่าใช้จ่าย) |
| 9 | `ensureMediaForUrl` ใช้ต่อได้เลย | ตอนนี้เดา kind จากนามสกุลแค่ `gif` / `image` | ขยาย `MIME_BY_EXT` + kind ให้รู้จัก `mp3/m4a/wav/webm/ogg` → `audio` |
| 10 | บันทึกเสียงด้วย MediaRecorder | Chrome/Firefox ได้ `audio/webm;codecs=opus`, Safari ได้ `audio/mp4` — ไฟล์ webm จาก Chrome **อาจเล่นไม่ได้บน iOS รุ่นเก่า** และเราไม่มี transcode | เลือก `mimeType` ตามลำดับ `audio/mp4` → `audio/webm;codecs=opus` · เทสต์บน iOS ก่อนปล่อย · transcode เป็นงาน Phase หลัง |

สิ่งที่แบบเดิม **ถูกต้องและใช้ตามนั้น**: core `games` + extension `quiz_games` (composite FK แบบ `reveal_games`), แยก `quiz_question_media` / `quiz_option_media` ให้ FK บังคับได้จริง, ไม่แตะ `reveal_images` / `game_sessions`, ไม่ส่ง `is_correct` ให้ client ก่อนตอบ, `media` เป็นคลังกลาง (`kind` แยกประเภท ไม่สร้างตาราง audios), YouTube ใช้ `kind='youtube'` + `external_id` ไม่เก็บไฟล์ (constraint `media_youtube_check` และ `media_url_uq` ที่ยกเว้น youtube มีอยู่แล้ว), เริ่ม single choice 2–6 ตัวเลือก, คะแนนถูก 100 / ผิด 0

---

## 1. Media (คลังสื่อกลาง)

### 1.1 Schema `media` (migration 0013)

```sql
ALTER TABLE media DROP CONSTRAINT media_kind_check,
  ADD CONSTRAINT media_kind_check CHECK (kind IN ('image','gif','audio','video','youtube'));
ALTER TABLE media DROP CONSTRAINT media_purpose_check,
  ADD CONSTRAINT media_purpose_check CHECK (purpose IN ('reveal','game-thumbnail','avatar','artwork','reference','quiz'));
-- YouTube ซ้ำต่อเจ้าของ: 1 แถวต่อ (เจ้าของ, video id) ตลอดไป — ถ้าเคยซ่อนจากคลังแล้วเพิ่มใหม่ ใช้แถวเดิม (ล้าง deleted_at)
CREATE UNIQUE INDEX media_youtube_owner_uq ON media (coalesce(owner_id::text, owner_token), external_id)
  WHERE kind = 'youtube';
CREATE INDEX media_owner_kind_idx ON media (owner_id, kind, created_at DESC) WHERE deleted_at IS NULL;
```

`duration_ms`, `external_id`, `poster_url` มีอยู่แล้ว ไม่ต้องเพิ่มคอลัมน์ · TS: `MediaKind` เพิ่ม `'audio'`, `MediaPurpose` เพิ่ม `'quiz'` (ทั้ง `MediaModel.ts` และ `src/lib/data/interface/media`)

### 1.2 Upload

| Endpoint | สถานะ | หมายเหตุ |
|---|---|---|
| `POST /api/upload-image` | **คงไว้ตามเดิม** | multiplayer / builder เดิมเรียกอยู่ |
| `POST /api/upload-media` | ใหม่ | `file` + `purpose` + (`durationMs` สำหรับเสียง) → ตรวจ magic bytes เลือก validator ตามชนิด |

`src/lib/server/upload.ts` → แยกเป็น `uploadMedia(file)` กลาง ที่ `uploadImage()` เดิมเรียกต่อ:

| ชนิด | MIME (ตรวจจาก magic bytes) | ขนาดสูงสุด | R2 folder |
|---|---|---|---|
| image/gif | png, jpeg, webp, gif (เดิม) | 5 MB | `game-images/` (เดิม) |
| audio | `audio/mpeg` (ID3 / frame sync), `audio/mp4` (`ftyp` M4A), `audio/wav` (`RIFF....WAVE`), `audio/webm` (EBML `1A45DFA3`), `audio/ogg` (`OggS`) | 10 MB | `media-audio/` |

- ไม่เชื่อ `file.type` จาก browser — ใช้เป็นแค่ hint ถ้า magic bytes ไม่ตรง → 400 "ไฟล์เสียงไม่รองรับ"
- `durationMs` จาก client: clamp 0–120000 (2 นาที) ถ้าเกิน → client ปฏิเสธก่อนอัปโหลด, server แค่บันทึก
- Login → `recordUpload()` สร้างแถว media ทันที (kind ตามที่ตรวจได้) · Guest → ไม่มีแถว (เหมือนเดิม) สร้างตอนบันทึกเกม

### 1.3 YouTube

- `src/lib/utils/youtube.ts` → `parseYoutubeId(url)` รองรับ `youtube.com/watch?v=`, `youtu.be/`, `youtube.com/shorts/`, `youtube.com/embed/`, `m.youtube.com` · id ต้องตรง `/^[A-Za-z0-9_-]{11}$/` · host อื่นปฏิเสธ (ไม่รับ external URL ทั่วไป)
- `POST /api/media/youtube { url, purpose? }` (login เท่านั้น — เพิ่มเข้าคลัง) → `ensureYoutubeMedia(exec, videoId, owner, purpose, { title })` คืน `{ doc, embeddable }`
- เก็บ: `url = https://www.youtube.com/watch?v={id}`, `external_id = {id}`, `poster_url = https://i.ytimg.com/vi/{id}/hqdefault.jpg`, `storage_key = null`
- ชื่อคลิป (`original_name`): ดึงจาก oEmbed `https://www.youtube.com/oembed?url=...&format=json` แบบ best-effort (timeout 3 วิ) ถ้าล้มใช้ video id — oEmbed 401/404 = embed ไม่ได้/ไม่มีคลิป → แจ้งเตือนแต่ยังบันทึกได้
- Guest: builder เก็บ `youtubeUrl` ไว้ในฟอร์ม แล้ว server สร้างแถวตอนบันทึกเกม (owner = creator_token)

### 1.4 Library API

`GET /api/media?kind=image,gif&page=1&limit=40&q=cat`
- `kind`: รายการคั่น comma จาก `image|gif|audio|youtube` (default `image,gif` → client เดิมไม่พัง)
- `q`: ค้น `original_name ILIKE`
- กรอง: owner = ฉัน, `deleted_at IS NULL`, `status <> 'deleted'`, `purpose NOT IN ('avatar','artwork')`
- คืนเพิ่ม: `mime`, `sizeBytes`, `durationMs`, `externalId` · `usedInQuiz` (นับจาก `quiz_question_media` + `quiz_option_media`) เพิ่มใน Phase 3 ตอนมีตาราง quiz

### 1.5 MediaPicker (ขยายตัวเดิม ไม่สร้างใหม่)

- Props ใหม่: `acceptedKinds?: MediaKind[]` (default `['image','gif']` = พฤติกรรมเดิม), `target` เพิ่ม `'quiz-question' | 'quiz-option'`
- แท็บ: **รูปภาพ** (ตัวกรองย่อย ทั้งหมด/GIF) · **เสียง** · **YouTube** — แสดงเฉพาะแท็บที่อยู่ใน `acceptedKinds`
- แท็บเสียง: list (ไม่ใช่ justified grid) ชื่อไฟล์ · ระยะเวลา · ขนาด · ปุ่ม ▶ preview (เล่นได้ทีละไฟล์) · ปุ่ม "อัปโหลดไฟล์เสียง" + "บันทึกเสียง"
- แท็บ YouTube: ช่องวาง URL → preview thumbnail → เพิ่มเข้าคลัง · รายการคลิปที่เคยเพิ่ม
- `AudioRecorder.svelte`: ขอไมค์ → MediaRecorder → หยุด → preview → ยืนยัน = อัปโหลดผ่าน `/api/upload-media` (ตั้งชื่อ `บันทึกเสียง-YYYYMMDD-HHmm`) · จำกัด 2 นาที นับถอยหลังให้เห็น
- Guest: ไม่มีคลัง → picker แสดงแค่ส่วนอัปโหลด / บันทึก / วาง YouTube (เหมือนที่ guest ทำกับรูปตอนนี้)

### 1.6 MediaRenderer

`src/lib/components/media/`: `MediaRenderer.svelte` (เลือกตาม `kind`), `ImageRenderer.svelte`, `AudioRenderer.svelte`, `YouTubeRenderer.svelte`
- Audio: `<audio controls preload="metadata">` ไม่ autoplay · store กลาง `nowPlaying` หยุดตัวอื่นเมื่อเริ่มเล่นตัวใหม่ (รวมถึง YouTube)
- YouTube: แสดง thumbnail + ปุ่ม play ก่อน (lite embed — ไม่โหลด iframe จนกด) แล้วค่อยใส่ `https://www.youtube-nocookie.com/embed/{id}` · `aspect-video` · ถ้าเล่นไม่ได้แสดงลิงก์ "เปิดบน YouTube"
- ในตัวเลือก (option) สื่อต้องกดเล่นได้โดย **ไม่นับเป็นการเลือกคำตอบ** — ปุ่มเลือกคำตอบแยกจากพื้นที่ player

---

## 2. Quiz — Database (migration 0014)

```
games (type CHECK เพิ่ม 'quiz')
 └─ quiz_games            game_id PK, game_type='quiz' (composite FK → games(id,type)),
                          default_time_limit int null (วิ, null = ไม่จำกัด), shuffle_questions bool,
                          shuffle_options bool, show_explanation bool default true, created_at
 └─ quiz_questions        baseColumns + game_id→games, question_text text null, explanation text null,
                          time_limit int null (null = ใช้ของเกม), order_index int
     ├─ quiz_question_media   baseColumns + question_id→quiz_questions, media_id uuid→media NOT NULL, order_index
     └─ quiz_options          baseColumns + question_id→quiz_questions, option_text text null, is_correct bool, order_index
         └─ quiz_option_media baseColumns + option_id→quiz_options, media_id→media NOT NULL, order_index
 quiz_sessions            baseColumns + game_id→games, user_id→users null, token_hash char(64),
                          question_order jsonb (int[]), current_index int default 0,
                          current_question_started_at timestamp null, score int, correct_count int,
                          total_questions int, finished_at timestamp null
 quiz_session_answers     id serial, session_id→quiz_sessions, question_id→quiz_questions,
                          selected_option_id→quiz_options null (null = หมดเวลา), is_correct bool,
                          score int, time_taken_ms int, answered_at
                          UNIQUE (session_id, question_id)
```

Index / constraint:
- `quiz_questions (game_id, order_index) WHERE deleted_at IS NULL`
- `quiz_options (question_id, order_index) WHERE deleted_at IS NULL`
- `quiz_options_one_correct_uq` UNIQUE `(question_id) WHERE is_correct AND deleted_at IS NULL`
- `quiz_question_media (question_id)`, `quiz_option_media (option_id)`, ทั้งสองมี index ที่ `media_id` (ใช้นับ usage / ตรวจก่อนลบไฟล์)
- `quiz_sessions (game_id)`, `(user_id) WHERE user_id IS NOT NULL`

กฎที่ตรวจตอนบันทึก (server, error เป็นภาษาไทย):
- เกมต้องมี ≥ 1 คำถาม, ≤ 100 คำถาม
- คำถาม: ต้องมีข้อความ **หรือ** สื่อ ≥ 1 · ข้อความ ≤ 500 ตัว · คำอธิบาย ≤ 1000 ตัว · สื่อ ≤ 4 รายการ
- ตัวเลือก: 2–6 ข้อ · ถูกพอดี 1 ข้อ · แต่ละข้อต้องมีข้อความ **หรือ** สื่อ ≥ 1 · ข้อความ ≤ 200 ตัว · สื่อ ≤ 2 รายการ
- `time_limit`: null หรือ 5–300 วิ

`GameType = 'reveal' | 'quiz'` · `games.difficulty` (legacy) ไม่เขียนสำหรับ quiz · trigger `games_sync_reveal_games` (migration 0011) ทำงานเฉพาะ `NEW.type = 'reveal'` อยู่แล้ว ไม่ต้องแก้ · `games.type` มี default `'reveal'` → `logic/games.createOne` ต้องส่ง type ชัดเจน

---

## 3. Quiz — API

**แก้เกม** (ownership = `verifyGameOwnership` เดิม: Bearer หรือ `creatorToken` ใน body)

| Method | Endpoint | หน้าที่ |
|---|---|---|
| POST | `/api/quiz` | สร้าง `games(type='quiz')` + `quiz_games` + คำถามทั้งหมด ใน transaction เดียว · guest ได้ `creatorToken` กลับ (เหมือนเกม reveal) |
| GET | `/api/quiz/:id/edit` | ข้อมูลเต็มรวม `isCorrect` — **เจ้าของเท่านั้น** (guest ส่ง token ผ่าน header `X-Creator-Token` เพราะ GET ไม่มี body) |
| PUT | `/api/quiz/:id` | บันทึกทั้งเกม: upsert คำถาม/ตัวเลือกตาม `id`, ที่หายไป → soft delete, สื่อ relation แทนที่ทั้งชุด (soft delete แถวเก่า) |
| DELETE | `/api/games/:id` | ใช้ของเดิม (soft delete ที่ `games`) |

ทำไมเป็น PUT ทั้งเกมแทน endpoint รายคำถาม: builder บันทึกครั้งเดียวตอนกด "บันทึก" (เหมือน `/game/create` ปัจจุบัน) · upsert ตาม id ทำให้ id คำถามเดิมคงอยู่ ประวัติ `quiz_session_answers` ไม่หลุด

Input:
```ts
interface IQuizMediaInput { url?: string; youtubeUrl?: string } // อย่างใดอย่างหนึ่ง
interface IQuizOptionInput { id?: number; text: string | null; isCorrect: boolean; media: IQuizMediaInput[] }
interface IQuizQuestionInput {
  id?: number; questionText: string | null; explanation?: string | null; timeLimit?: number | null;
  media: IQuizMediaInput[]; options: IQuizOptionInput[];
}
interface IQuizSaveInput {
  name: string; description?: string; isPublic?: boolean; thumbnailUrl?: string | null;
  defaultTimeLimit?: number | null; shuffleQuestions?: boolean; shuffleOptions?: boolean; showExplanation?: boolean;
  questions: IQuizQuestionInput[]; creatorToken?: string;
}
```
- `url` ต้องเป็นไฟล์ R2 ของเรา (`keyFromPublicUrl() !== null`) — กันการฝัง URL ภายนอก
- แปลงเป็น media_id ผ่าน `ensureMediaForUrl(tx, url, gameOwner, 'quiz')` / `ensureYoutubeMedia(tx, id, gameOwner)`

**เล่น**

| Method | Endpoint | หน้าที่ |
|---|---|---|
| POST | `/api/quiz/:id/sessions` | สร้าง session (สุ่มลำดับถ้าตั้งไว้) → `{ sessionId, sessionToken, totalQuestions }` · เพิ่ม `play_count` |
| GET | `/api/quiz/sessions/:sid/current` | ข้อปัจจุบัน **ไม่มี isCorrect** · ตั้ง `current_question_started_at` ถ้ายังไม่ตั้ง (รีเฟรชไม่รีเซ็ตเวลา) |
| POST | `/api/quiz/sessions/:sid/answer` | `{ questionId, optionId \| null }` → ตรวจ → `{ isCorrect, correctOptionId, explanation?, score, totalScore }` · เลื่อน `current_index` |
| GET | `/api/quiz/sessions/:sid/result` | สรุปรายข้อ (หลังจบเท่านั้น) |

ทุก endpoint ของ session ต้องมี header `X-Session-Token` (เทียบ sha256 กับ `token_hash`) · ถ้า login ต้องเป็น user เดียวกับที่สร้าง

ตรวจตอนตอบ (ทั้งหมดใน transaction + `SELECT ... FOR UPDATE` ที่แถว session):
1. session ยังไม่จบ และ `questionId` = `question_order[current_index]` (กันข้ามข้อ/ตอบข้อเก่า)
2. `optionId` เป็นของ question นั้น และยังไม่ถูกลบ
3. ยังไม่มีแถวใน `quiz_session_answers` (UNIQUE กันซ้ำอีกชั้น)
4. เวลา: `now − current_question_started_at ≤ time_limit + 2 วิ` (เผื่อ latency) ถ้าเกิน → บันทึกเป็นหมดเวลา (0 คะแนน)
5. ข้อสุดท้าย → ตั้ง `finished_at`

คะแนน MVP: ถูก 100 / ผิด 0 / หมดเวลา 0 · เก็บ `score` รายข้อไว้แล้ว เพื่อเพิ่ม speed bonus ทีหลังโดยไม่ต้องเปลี่ยน schema

---

## 4. Quiz — หน้าเว็บ

| Route | หน้าที่ |
|---|---|
| `/game/create` | หน้าแรกเพิ่มตัวเลือกประเภท: **เปิดป้ายทายภาพ** / **ตอบคำถาม** (ถ้ามี `?id=` แล้วเกมเป็น quiz → redirect ไป `/game/create/quiz?id=`) |
| `/game/create/quiz` | Quiz Builder (store ใหม่ `quizCreateStore`) |
| `/game/detail/[id]` | ใช้หน้าเดิม · ตามด้วย `type`: ปุ่มเล่นไป `/game/play/quiz/[id]`, ปุ่มแก้ไปหน้า builder ตามชนิด, ส่วนแสดงรูปรอบ (reveal) ซ่อนสำหรับ quiz → แสดงจำนวนข้อแทน |
| `/game/play/quiz/[id]` | หน้าเล่น Quiz (store ใหม่ `quizPlayStore`) |
| `GameCard` | badge ชนิดเกม |
| `/games` | ตัวกรองชนิดเกม (`type` param ใน paginate) |

Builder (การ์ดคำถาม): ข้อความ · แถบสื่อ (เพิ่มจากคลัง/อัปโหลด/บันทึกเสียง/YouTube, ลบ, เลื่อนลำดับ) · เวลา · ตัวเลือก A–F (ข้อความ + สื่อ + radio "ถูก") · คำอธิบายเฉลย · ทำซ้ำ / ลบ / ลากเรียง · validation แสดงที่การ์ดก่อนบันทึก
- Guest: เก็บ `creator_token_{id}` ใน localStorage แบบเดียวกับ builder เดิม

---

## 5. ลำดับการพัฒนา

| Phase | งาน | เสร็จเมื่อ |
|---|---|---|
| 1 ✅ | Migration 0013 (media kind/purpose/index) · `uploadMedia` + magic bytes · `/api/upload-media` · YouTube parse + `/api/media/youtube` · `ensureMediaForUrl` รู้จักเสียง · `GET /api/media?kind=&q=` | อัปโหลดเสียง/เพิ่ม YouTube แล้วเห็นใน API คลัง · ฟีเจอร์เดิมทำงานเหมือนเดิม |
| 2 ✅ | MediaPicker แท็บ รูปภาพ/เสียง/YouTube · AudioRecorder · MediaRenderer (Image/Audio/YouTube) | เลือก/อัด/preview เสียงและ YouTube ได้ใน picker · builder reveal เดิมไม่เปลี่ยน |
| 3 ✅ | Migration 0014 (quiz tables + `games_type_check`) · Drizzle models · `logic/quiz` · API แก้เกม | สร้าง/แก้/อ่านเกม quiz ผ่าน API ได้ทั้ง guest และ user |
| 4 ✅ | หน้าเลือกประเภท + `/game/create/quiz` | สร้าง quiz ครบทุกแบบสื่อจากหน้าเว็บ |
| 5 ✅ | Session API + `/game/play/quiz/[id]` + หน้าสรุป · detail/GameCard/games รองรับ type | เล่นจบเกม คะแนนถูก กันโกงตามหัวข้อ 3 |
| 6 (ภายหลัง) | Speed bonus · Leaderboard · สถิติรายข้อ · Duplicate quiz · Multiplayer quiz · Video upload · transcode เสียงเป็น m4a · GC ไฟล์ R2 ที่ไม่มีใครใช้ | — |

Phase 1–2 ไม่แตะเกม Reveal เลยนอกจาก default ของ picker/API ที่คงพฤติกรรมเดิมไว้

---

## 6. กฎเพิ่มเติม (ต่อจาก §6 ของ context doc)

9. API เล่น Quiz ห้ามส่ง `isCorrect` / `explanation` ของข้อที่ยังไม่ได้ตอบ — ใช้ select แยกสำหรับฝั่งผู้เล่น ไม่ใช้ object เดียวกับ edit
10. สื่อใน Quiz ลิงก์ผ่าน `ensureMediaForUrl` / `ensureYoutubeMedia` เท่านั้น — ไม่รับ `mediaId` จาก client
11. ก่อนลบไฟล์ R2 ใดๆ ต้องเช็ค usage ทุกที่: `reveal_images.media_id`, `games.thumbnail_media_id`, `users.avatar_media_id`, `artworks.media_id`, `quiz_question_media`, `quiz_option_media`
12. ไม่ autoplay เสียง/วิดีโอ · เล่นได้ทีละตัว

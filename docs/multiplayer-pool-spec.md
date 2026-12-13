# Peechy Multiplayer — โหมดกองรูปส่วนกลาง (Pool Mode)

Technical Spec + Implementation Plan · ร่าง 2026-12-13 · อิงโค้ดจริงใน `realtime-server/` และ `src/` ณ commit `607dcfa`

> **สถานะ (2026-12-13): ลงมือทำแล้ว แทนที่โหมดเดิมทั้งหมด** — ต่างจากเอกสารนี้เล็กน้อย:
> รูปที่ไม่มีผู้เล่นมีสิทธิ์เล่นจะจบรอบแบบ "ไม่มีใครทายถูก" แทนสถานะ `skipped`, ไม่มี `previousUploaderId`
> (ใช้ `currentUploaderId` ของรูปก่อนหน้าแทน), และหน้า game detail ไม่มีปุ่ม "เล่นหลายคน" แล้ว (เข้าทาง Navbar → `/game/multiplayer`)
> ทดสอบ: `npm test` ใน `realtime-server/` (logic) + สคริปต์บอทเล่นทั้งเกมผ่าน socket จริง
>
> **เพิ่มภายหลัง (2026-12-13): ปุ่ม "พร้อม"** — รูปเข้ากองกลางทันทีที่เลือก/อัปโหลด (คำตอบว่างได้ก่อน),
> คำตอบ/คำใบ้บันทึกอัตโนมัติ (`pool:update` รับ `url`/`answer`/`hints` แบบแยกส่วนได้). ผู้เล่นที่ไม่ใช่หัวห้องกด
> `room:ready` ได้เมื่อรูปของตัวเองมีคำตอบครบ — ระหว่างพร้อม server ปฏิเสธการแก้รูป. `room:start` ต้องการ:
> ทุกคนที่ออนไลน์ (ยกเว้นหัวห้อง) พร้อม และรูปของคนที่ออนไลน์มีคำตอบครบ — รูปไม่มีคำตอบของคนที่หลุดไปจะถูกตัดออกตอนเริ่ม.
> `pool:counts` ส่ง `{ counts, missing }` (missing = จำนวนรูปที่ยังไม่มีคำตอบต่อคน ไม่มีตัวคำตอบ)

---

## 0. ข้อสรุปที่ตัดสินใจแล้ว

| หัวข้อ | ข้อสรุป |
|---|---|
| รูปแบบการเล่น | **1 รูป = 1 Image Round ที่มีหลาย Turn** ทุกคนวนเล่นรูปเดียวกันเหมือนเดิม ยกเว้นเจ้าของรูป |
| ลำดับผู้เล่น | ใช้ queue เดิม วนต่อเนื่องข้ามรูป (ไม่ reset) แค่ **ข้ามเจ้าของรูป** (และคนที่หลุด) |
| การเลือกรูปถัดไป | สุ่มจากรูปที่ยังไม่เล่น โดย **พยายามไม่ใช่ของผู้อัปโหลดรูปก่อนหน้า** ถ้าทำไม่ได้ก็เลือกของคนเดิม |
| การอัปโหลด | ไม่บังคับ ใครจะอัปโหลดหรือไม่ก็ได้ มีเพดานต่อคนที่ Host ตั้ง |
| Grid / Max Reveal | **Host ตั้งระดับห้อง** ใช้กับทุกรูป เจ้าของรูปตั้งได้แค่รูป คำตอบ คำใบ้ |
| Identity | Hybrid: Guest + Login แต่ **server ต้องออกและตรวจ token** |
| คะแนน | Guess Score สูตรเดิม + Uploader Score (สูตรใหม่ ข้อ 4) |

---

## 1. สิ่งที่พบจากโค้ดจริง (ต่างจาก spec ที่คุยกันมา)

1. **อัปโหลดได้อยู่แล้วโดยไม่ต้องทำ API ใหม่** — `POST /api/upload-image` รับทั้ง guest และ user แล้วคืน R2 URL Draw Together ใช้แพทเทิร์นนี้อยู่: client อัปโหลดเอง แล้วส่งแค่ URL ผ่าน socket (`draw:ref:add`) โดย server ตรวจ URL ด้วย `isAllowedImageUrl()` (`realtime-server/src/draw.ts:601`) และ **ประทับ owner จาก socket เอง** ไม่เชื่อ payload → โหมดใหม่ใช้แพทเทิร์นเดียวกันได้เลย
2. **ไม่ต้องมีตาราง Postgres สำหรับรูปในห้องตอนเล่น** — รูป คำตอบ คำใบ้ ของห้องมีอายุแค่ช่วงห้อง (TTL 4 ชม.) เก็บใน Redis ฝั่ง server พอ (client อ่าน Redis ไม่ได้ จึงเก็บ answer ได้) Postgres ใช้แค่บันทึกผลตอนจบ ข้อเสนอเดิมที่ให้สร้าง 3 ตารางใหม่ ทำให้ต้อง sync Redis↔DB ระหว่างเล่นโดยไม่จำเป็น
3. **ห้ามโชว์รูปของคนอื่นใน Lobby** — ถ้า lobby แสดง thumbnail ของกองกลาง ทุกคนจะเห็นรูปเต็มก่อนเล่น (spoil) Lobby แสดงได้แค่ "A อัปโหลดแล้ว 3 รูป" ส่วนรายละเอียดรูป (พร้อมคำตอบ) ส่งเฉพาะเจ้าของผ่าน room ส่วนตัว `player:{id}` ที่มีอยู่แล้ว
4. **realtime-server ยังอ่าน view `images` / `image_hints` เก่า** (compat view จาก migration 0011) โหมดใหม่ไม่ต้องดึงรูปจาก DB แล้ว จึงลบ `getGameImages()` และ view ได้ (ถ้าเลิกโหมดเดิม)
5. **ช่องโหว่ในโค้ดเดิมที่โหมดใหม่ต้องแก้** (สำคัญขึ้นเพราะคะแนนผูกกับความเป็นเจ้าของรูป):
   - `index.ts:47` รับ `playerId` จาก `handshake.auth` ตรงๆ → ปลอมเป็นใครก็ได้ รวมถึงเป็นเจ้าของรูปแล้วได้เล่นรูปตัวเอง
   - `revealTile` อ่าน room แล้วค่อยเขียน → ส่ง event รัวๆ จะเปิดได้หลายช่องใน turn เดียว และไม่ตรวจ `tileIndex` (ช่วง / ซ้ำ)
   - `endRound` ถูกเรียกซ้ำได้ (ทายถูกพร้อมกับ timer หมด)
   - คนที่หลุดยังได้ turn และต้องรอจนหมดเวลา
   - `room:join` ปฏิเสธถ้าเกมเริ่มแล้ว → refresh หน้า = หลุดถาวร
   - `finishGame` ส่ง `Number('guest_…')` = `NaN` เป็น `host_id` ถ้า Host เป็น guest → insert พังเงียบๆ
6. **ระบบปิดอยู่ใน production** — realtime-server บน Railway offline (trial หมด) ต้องจ่าย/deploy ใหม่ก่อนเปิดใช้จริง และเครื่อง dev ต้องมี Redis ที่ `localhost:6379`

---

## 2. กติกาการเล่น

### 2.1 คำศัพท์
- **Image Round** — ช่วงที่ทุกคน (ยกเว้นเจ้าของรูป) ผลัดกันเล่นรูปเดียว จบเมื่อมีคนทายถูก หรือเปิดครบทั้งกระดาน
- **Turn** — โอกาสของผู้เล่นหนึ่งคนใน Image Round: เปิดได้ 1 ช่อง ทายได้ 2 ครั้ง ใช้ hint ได้ มีเวลา 15/30/60 วิ (เหมือนเดิมทั้งหมด)

### 2.2 ลำดับผู้เล่น (Round Robin ข้ามเจ้าของรูป)
- เริ่มเกม: สุ่ม queue ครั้งเดียว (เหมือนเดิม) แล้วใช้ตลอดเกม
- `currentTurnPlayerIndex` = index ใน queue ของคนที่เล่นล่าสุด
- หา turn ถัดไป (ทั้งในรูปเดิมและตอนเปลี่ยนรูป) ด้วยฟังก์ชันเดียว:

```ts
// turnOrder.ts — pure function, unit test ได้
export function nextEligibleIndex(
  queue: string[],
  fromIndex: number,               // -1 ตอนเริ่มเกม
  isEligible: (playerId: string) => boolean
): number | null {
  for (let step = 1; step <= queue.length; step++) {
    const i = (fromIndex + step + queue.length) % queue.length;
    if (isEligible(queue[i])) return i;
  }
  return null; // ไม่มีใครเล่นได้ → ข้ามรูปนี้ (ไม่ใช่ loop ค้าง)
}
// isEligible = id !== currentUploaderId && player อยู่ในห้อง && connected
```

ตัวอย่าง queue A→B→C→D:

| รูป (เจ้าของ) | Turn |
|---|---|
| #1 (B) | A → C → D → A → *C ทายถูก* |
| #2 (C) | D → A → B → D … (ต่อจาก C ไม่ reset) |
| #3 (A) | ต่อจากคนล่าสุด ข้าม A |

การข้ามเจ้าของรูปไม่เสียเวลาและไม่ขึ้น `round:prepare` ให้เขา

ถ้าตาถัดไปของรูปเดิมวนกลับมาที่คนเดิม (รูปนั้นเหลือคนทายได้คนเดียว: เล่น 2 คน หรือคนอื่นหลุดหมด)
เริ่มตาใหม่ทันที ไม่พัก 3 วิ และไม่ส่ง `round:prepare` — ส่งแค่ `turn:started` ใหม่ (เวลาต่อตารีเซ็ต)
พร้อม `again: 'timeout' | 'done'` บอกว่าตาที่แล้วจบเพราะหมดเวลาหรือเล่นครบ → หน้าเล่นขึ้นป้าย "⏰ หมดเวลา!" / "✋ ครบตาแล้ว" 2 วิ
การพักก่อนรูปใหม่ยังคงอยู่

### 2.3 การเลือกรูปถัดไป

```ts
// imagePool.ts — pure function
export function pickNextImage(
  pending: PoolImage[],
  previousUploaderId: string | null,
  rand = Math.random
): PoolImage | null
```

1. ถ้า `pending` ว่าง → `null` (จบเกม)
2. กรองรูปที่ `uploaderId !== previousUploaderId` ถ้ามี ให้ใช้ชุดนี้ ถ้าไม่มี ใช้ทั้งหมด
3. **(แนะนำเพิ่ม)** ในชุดที่ได้ เลือก *ผู้อัปโหลดที่ยังเหลือรูปมากที่สุด* ก่อน (เสมอกันให้สุ่ม) แล้วสุ่มรูปของคนนั้น
   เหตุผล: ถ้าสุ่มล้วน คนที่อัปโหลดเยอะจะเหลือรูปกองไว้ท้ายเกมแล้วโดนข้ามหลายรอบติดกัน การดึงจากกองใหญ่สุดก่อนช่วยกระจายให้สลับกันได้นานที่สุด (หลักเดียวกับการจัดเรียงไม่ให้ตัวซ้ำติดกัน)
4. ถ้ารูปที่ได้ **ไม่มีผู้เล่นที่มีสิทธิ์** (เช่น เหลือแต่เจ้าของรูปออนไลน์) → mark `skipped` แล้วเลือกใหม่ ถ้าไม่มีรูปที่เล่นได้เลย → จบเกม

### 2.4 การจบรอบ / จบเกม
- ทายถูก → คิดคะแนน → `round:revealAnswer` (5 วิ) → พัก 3 วิ → รูปถัดไป
- เปิดครบทั้งกระดาน → reveal โดยไม่มีผู้ชนะ
- หมดรูป หรือผู้เล่นที่ online เหลือน้อยกว่า 2 → `game:finished`

### 2.5 เงื่อนไขเริ่มเกม (server ตรวจ)
- ผู้เล่น connected ≥ 2 คน และในกองมีรูปอย่างน้อย 1 รูป
- เริ่มแล้วห้ามเพิ่ม/แก้/ลบรูป และห้ามแก้ config

---

## 3. Room Config (Host ตั้ง)

| ค่า | ช่วง | default |
|---|---|---|
| `turnDurationSec` | 15 / 30 / 60 | 30 |
| `gridSize` | 3–6 | 5 |
| `maxReveal` | ตั้งไม่ได้ — เท่ากับ gridSize² เสมอ | 5×5 → 25 |
| `maxImagesPerPlayer` | 1–10 | 3 |

ตั้งได้ตอนสร้างห้อง และแก้ได้ใน Lobby ผ่าน `room:updateConfig` (Host เท่านั้น, status = lobby เท่านั้น) — ลด `maxImagesPerPlayer` ต่ำกว่าที่บางคนอัปโหลดไว้แล้ว = server ปฏิเสธ หรือบังคับลบรูปเกิน (แนะนำปฏิเสธ)

**เปลี่ยน (2026-12-13):** เดิม `maxReveal` ≈ 60% ของช่อง ตอนนี้เอาขีดจำกัดต่อรูปออกแล้ว เปิดได้ทั้งกระดาน (server ไม่รับค่าจาก client, ใช้ `maxRevealFor(gridSize)` = gridSize²) — รูปจบโดยไม่มีผู้ชนะเมื่อเปิดช่องสุดท้าย

---

## 4. คะแนน

### 4.1 Guess Score (เดิม ไม่เปลี่ยน)
`guess = round((1 − R/T) × 100)` — R = ช่องที่เปิดแล้ว, T = gridSize²
ใช้ hint หัก `round(100 / T)` จากคนกด (ไม่ติดลบ) เหมือนเดิม

### 4.2 Uploader Score — ข้อเสนอ: **"ส่วนแบ่งที่เสียไป"**

เลข 50 ในข้อเสนอแรกไม่มีที่มา ส่วนสูตร "ค่าเฉลี่ย ×100" ข้อเสนอที่สองมีปัญหาว่ามันไม่ได้ชดเชยสิ่งที่เจ้าของรูปเสียจริง: **ทุกรูปที่อัปโหลด = ต้องนั่งดู 1 Image Round** ไม่ได้ลุ้นคะแนนรอบนั้น

ตั้งต้นจากสิ่งนี้:
- แต่ละรูปมี "เงินกองกลาง" 100 แต้ม (ตัวเลขเดียวกับสูตร guess ไม่ใช่เลขใหม่)
- คนทายถูกได้ `100 × (1 − R/T)` ส่วนที่เหลือ `100 × R/T` คือแต้มที่ "หายไปเพราะรูปยาก"
- เจ้าของรูปได้ส่วนที่เหลือนั้น **หารด้วยจำนวนคนที่แข่งในรอบนั้น**

```
uploaderScore_i = ทายถูก ? round( 100 × (R/T) / G ) : 0
G = จำนวนผู้เล่นใน queue ที่ไม่ใช่เจ้าของรูป (นับตอนเริ่ม Image Round)
```

**ทำไมหารด้วย G:** ถ้าเจ้าของรูปไม่ได้อัปโหลด เขาจะเป็น 1 ใน G คนที่แย่งกันทาย ค่าที่คาดว่าจะได้ต่อรอบ ≈ `100 × (1 − R/T) / G` สูตรนี้ทำให้รายได้ของเจ้าของรูปอยู่ **สเกลเดียวกับรายได้เฉลี่ยของคนทาย** ผลคือ:
- อัปโหลดรูปง่าย (R/T < 0.5) → ได้น้อยกว่าไปทายเอง = ไม่คุ้มที่จะปั๊มจำนวนรูป
- อัปโหลดรูปที่ยากแต่ยังทายได้ (R/T > 0.5) → ได้มากกว่า = รางวัลของโจทย์ดี ตรงกับเจตนา
- **จำนวนรูปไม่ได้ให้ความได้เปรียบในตัวเอง** ไม่ต้องหารด้วยจำนวนรูปทั้งหมด (ซึ่งจะลงโทษคนอัปโหลดหลายรูปที่ดีทุกรูป)
- ห้อง 2 คน (G=1) → guess + upload = 100 พอดี เป็นเกมแบ่งแต้มกันตรงๆ
- ทายไม่ได้จนครบ Max Reveal → 0 (ไม่ส่งเสริมโจทย์ที่ยากจนเล่นไม่ได้)

ตัวอย่าง 5×5 (T=25):

| R ก่อนทายถูก | Guess | Upload (4 คน, G=3) | Upload (2 คน, G=1) |
|---|---|---|---|
| 5 | 80 | 7 | 20 |
| 10 | 60 | 13 | 40 |
| 15 | 40 | 20 | 60 |
| 20 | 20 | 27 | 80 |
| ไม่มีใครทายถูก | 0 | 0 | 0 |

> ถ้าเล่นจริงแล้วรู้สึกว่าคะแนน upload น้อยไปในห้องใหญ่ ปรับได้ที่จุดเดียว: เปลี่ยน `/ G` เป็น `/ sqrt(G)` — แต่เริ่มจากสูตรตรงไปตรงมาก่อน

### 4.3 คะแนนรวม
`Player = { guessScore, uploadScore }`, `total = guessScore + uploadScore` ใช้จัดอันดับ หน้า Result แสดงแยกสองช่อง (และรางวัล Best Guesser / Best Creator / Hardest Image ทำได้จากข้อมูลรายรูปที่เก็บไว้ใน Redis ตอนจบ)

---

## 5. Identity (Guest + Login แบบ server ตรวจ)

**คำตอบเรื่อง "ไม่ login ได้ไหม":** ได้ ไม่ซับซ้อน การอัปโหลดของ guest ใช้ได้อยู่แล้ว ส่วนที่ต้องทำเพิ่มคือ token ซึ่ง **ต้องทำอยู่ดีแม้บังคับ login** (เพราะตอนนี้ user ที่ login ก็ถูกปลอม id ได้เหมือนกัน) ข้อเสียของ guest มีแค่: ผลไม่ถูกบันทึกลงประวัติ และเปลี่ยนเครื่องแล้วไม่ใช่คนเดิม — รับได้สำหรับเกมปาร์ตี้

### 5.1 Flow
1. SvelteKit เพิ่ม `POST /api/realtime/token`
   - มี access token ที่ valid → sign `{ sub: String(userId), kind: 'user' }` อายุ 24 ชม.
   - ไม่มี → ถ้าส่ง guest token เดิมที่ valid มา คืนอันเดิม; ถ้าไม่มี **server สุ่ม** `guest_xxxxxxxx` แล้ว sign `{ sub, kind: 'guest' }` อายุ 90 วัน
2. Client เก็บ guest token ใน localStorage (แทน raw guest id ใน `src/lib/utils/guest-identity.ts`) — ตัว token คือความลับ ส่วน id ที่คนอื่นเห็นใน player list เอาไปปลอมไม่ได้
3. `MultiplayerService.connect()` ส่ง `auth: { token, playerName }`
4. realtime-server เพิ่ม `io.use()` middleware: verify → `socket.data.playerId = payload.sub` ไม่ผ่าน = ปฏิเสธการเชื่อมต่อ ทุก handler ใช้ `socket.data.playerId` เท่านั้น
5. Secret: ใช้ตัวใหม่ `REALTIME_TOKEN_SECRET` ใส่ทั้ง `.env` ของแอปและ `realtime-server/.env` (ไม่เอา `BETTER_AUTH_SECRET` ไปไว้ใน realtime-server — ถ้า server นั้นรั่วจะได้ไม่ปลอม access token ของแอปได้)

ชื่อเล่นยังมาจาก handshake ได้ (ไม่ใช่ข้อมูลด้านความปลอดภัย) แค่ trim/ตัดความยาว

**ผลข้างเคียง:** Draw Together ใช้ socket เดียวกัน จะได้รับการแก้ไปด้วย (per-player undo / owner ของรูป reference ปลอดภัยขึ้น) แต่ต้อง deploy client และ server พร้อมกัน guest id เก่าใน localStorage จะได้ id ใหม่หนึ่งครั้ง

---

## 6. Redis

ขยาย key เดิมใน `roomManager.ts` (อย่าลืมเพิ่มใน `touch()` และ `deleteRoom()`):

| Key | เนื้อหา |
|---|---|
| `room:{code}` (hash) | เดิม + `gridSize`, `maxReveal`, `maxImagesPerPlayer`, `currentImageId`, `currentUploaderId`, `previousUploaderId`, `roundNumber`, `roundEligibleCount` — ลบ `gameId`, `currentImageIndex` |
| `room:{code}:players` | Player `{ id, name, guessScore, uploadScore, connected, joinedAt }` |
| `room:{code}:images` (hash ใหม่) | `imageId → JSON { id, uploaderId, url, answer, hints: string[], status: 'pending'│'playing'│'done'│'skipped', result?: { solverId, revealed, guessScore, uploaderScore } }` |
| `room:{code}:queue` / `:turn` | เหมือนเดิม |

- เก็บรูปใน Redis (ไม่ใช่ `Map` ในหน่วยความจำแบบเดิม) เพราะ Lobby อาจเปิดนาน และ Railway redeploy จะล้าง memory ส่วน timer ยังอยู่ใน memory ได้
- `revealedHintIds: number[]` → เปลี่ยนเป็น `revealedHintCount: number` (hint ไม่มี id จาก DB แล้ว)
- **Room lock:** ทุก handler ที่แก้ state (reveal, guess, hint, timeout, endRound, pool add/remove, start) ห่อด้วย `withRoomLock(code, fn)` — promise chain ต่อห้องในหน่วยความจำ (server เป็น single process อยู่แล้ว) แก้ race ทั้งหมดในข้อ 1.5 ในจุดเดียว และให้ `endRound` เช็ค `room.currentImageId === imageId` ก่อนทำงาน (idempotent)

---

## 7. Socket Events

### Client → Server
| Event | Payload | หมายเหตุ |
|---|---|---|
| `room:create` | `{ turnDurationSec, gridSize, maxReveal, maxImagesPerPlayer }` | ไม่มี `gameId` แล้ว |
| `room:updateConfig` | config บางส่วน | Host + lobby เท่านั้น |
| `room:join` | `{ code }` | ถ้าเป็นผู้เล่นเดิมของห้อง เข้าได้แม้เกมเริ่มแล้ว (reconnect) → ตอบ `room:state` |
| `pool:add` | `{ code, url, answer, hints: string[] }` → ack `{ ok, image }` | ตรวจ URL ด้วย `isAllowedImageUrl`, answer 1–100 ตัว, hints ≤ 5 ข้อ × ≤ 100 ตัว, ไม่เกินเพดาน, uploader = `socket.data.playerId` |
| `pool:update` | `{ code, imageId, answer?, hints? }` | เจ้าของเท่านั้น + lobby |
| `pool:remove` | `{ code, imageId }` | เจ้าของเท่านั้น + lobby |
| `room:start`, `turn:revealTile`, `turn:submitGuess`, `turn:useHint` | เดิม | `revealTile` ตรวจ `0 ≤ tileIndex < T`, integer, ยังไม่เปิด |

### Server → Client
| Event | ถึงใคร | Payload |
|---|---|---|
| `pool:counts` | ทั้งห้อง | `{ [playerId]: number }` — แค่จำนวน ไม่มีรูป |
| `pool:mine` | `player:{id}` | รายการรูปของตัวเอง (มี url/answer/hints) |
| `room:configChanged` | ทั้งห้อง | config ใหม่ |
| `game:started` / `image:advanced` | ทั้งห้อง | `image: { id, imageUrl, hintCount, uploaderId, uploaderName }`, `roundNumber`, `totalImages` (gridSize/maxReveal อยู่ที่ room แล้ว) |
| `turn:started`, `round:prepare` | ทั้งห้อง | เดิม |
| `round:revealAnswer` | ทั้งห้อง | + `solverId`, `guessScore`, `uploaderId`, `uploaderScore`, `scores: { [id]: { guess, upload } }` |
| `game:finished` | ทั้งห้อง | `finalScores` แยก guess/upload + สรุปรายรูป (สำหรับรางวัลพิเศษ) |
| `room:state` | คนที่ reconnect | snapshot: room, players, ภาพปัจจุบัน, ช่องที่เปิด, hint ที่เปิด, turn ปัจจุบัน + เวลาที่เหลือ |

**กฎเดิมที่ยังต้องรักษา:** ไม่ส่ง answer หรือ hint ที่ยังไม่เปิดให้ client ก่อนเวลา (`publicImage()`) — ยกเว้นเจ้าของรูปเห็นของตัวเองใน lobby

ข้อจำกัดที่มีอยู่แล้ว (ไม่แก้ในงานนี้): `imageUrl` เป็น R2 URL สาธารณะ คนที่เปิด devtools ดูรูปเต็มได้ ทางแก้ในอนาคตคือให้ server ตัดภาพเป็น tile แล้วส่งทีละช่อง

---

## 8. Postgres (Migration 0012)

ใช้แพทเทิร์นเดิม (`scripts/migrate-0012-multiplayer-pool.mjs` + แก้ `MultiplayerModel.ts`):

```sql
ALTER TABLE multiplayer_rooms
  ALTER COLUMN game_id DROP NOT NULL,      -- โหมด pool ไม่มี game
  ALTER COLUMN host_id DROP NOT NULL,      -- host เป็น guest ได้
  ADD COLUMN mode varchar(16) NOT NULL DEFAULT 'game',  -- 'game' | 'pool'
  ADD COLUMN grid_size integer,
  ADD COLUMN max_reveal integer,
  ADD COLUMN image_count integer;

ALTER TABLE multiplayer_results
  ADD COLUMN guess_score integer NOT NULL DEFAULT 0,
  ADD COLUMN upload_score integer NOT NULL DEFAULT 0;
  -- score เดิม = total, rank เหมือนเดิม
```

- บันทึกเฉพาะผู้เล่นที่ login (เหมือนเดิม) แต่สร้างแถว room เสมอแม้ host เป็น guest
- ตารางผลรายรูป (`multiplayer_round_results`) **ยังไม่ทำ** — เก็บใน Redis พอสำหรับหน้า Result ค่อยเพิ่มเมื่อจะทำสถิติผู้สร้างโจทย์ข้ามเกม
- ไม่สร้างตาราง `multiplayer_room_images` / `_hints` (ดูข้อ 1.2)
- ค้างอยู่: memory ระบุว่า prod migrations 0009 + 0010 ยังไม่รัน ให้เช็คก่อนรัน 0012

**ไฟล์รูป:** ไฟล์ guest ไม่มีแถว `media` ไฟล์ของ user มีแถว purpose ที่ส่งไป — ไฟล์ของห้องที่จบแล้วจะค้างใน R2 (เหมือนรูป reference ของ Draw Together) เป็นงานเก็บกวาดแยกในอนาคต (เพิ่ม purpose `'room'` + GC)

---

## 9. โครงสร้างโค้ด realtime-server

| ไฟล์ | งาน |
|---|---|
| `src/auth.ts` (ใหม่) | `io.use` verify token |
| `src/turnOrder.ts` (ใหม่, pure) | `nextEligibleIndex()` |
| `src/imagePool.ts` (ใหม่, pure) | `pickNextImage()`, validate pool input |
| `src/scoring.ts` (ใหม่, pure) | ย้าย `computeScore` มา + `computeUploaderScore()`, `hintPenalty()` |
| `src/roomLock.ts` (ใหม่) | `withRoomLock()` |
| `src/roomManager.ts` | config ใหม่, images hash, players แยกคะแนน |
| `src/pool.ts` (ใหม่) | handler `pool:add/update/remove`, emit counts/mine |
| `src/game.ts` | `startGame`, `startTurn`, `endTurnAndAdvance`, `endRound`, `proceedAfterReveal`, `finishGame`, `handleDisconnect` เปลี่ยนไปใช้ 3 โมดูล pure ข้างบน |
| `src/db.ts` | ลบ `getGameImages`, แก้ `persistMultiplayerResults` |
| `src/index.ts` | ใช้ middleware, ผูก event ใหม่, reconnect |

ฝั่งแอป: `interface/multiplayer`, `services/multiplayer` (token), `stores/multiplayer`, `utils/guest-identity.ts`, `api/realtime/token/+server.ts` (ใหม่), หน้า `lobby` / `play` / `result`, และ **จุดเข้า** ใหม่ (เดิมสร้างห้องจากปุ่ม "เล่นหลายคน" ในหน้า game detail ซึ่งไม่เหมาะกับโหมดนี้แล้ว → ทำหน้า `/game/multiplayer` สำหรับสร้างห้อง + ใช้ช่องกรอกรหัสใน Navbar เดิมเข้าห้อง)

---

## 10. Implementation Plan

แต่ละ phase merge/ทดสอบได้ด้วยตัวเอง

**Phase 0 — เตรียม**
- Redis บนเครื่อง dev (Docker `redis:7` หรือ Memurai) — เช็ค `Test-NetConnection localhost -Port 6379`
- ตัดสินใจว่าจะ **แทนที่** โหมดเดิม (เล่นเกมของคนอื่น) หรือเก็บไว้คู่กัน (ดูข้อ 11)

**Phase 1 — Identity** (ปล่อยได้ก่อน ได้ประโยชน์กับ Draw Together ทันที)
- `/api/realtime/token`, `REALTIME_TOKEN_SECRET`, middleware, client ส่ง token
- ทดสอบ: แก้ `playerId` ใน handshake เอง → ถูกปฏิเสธ; Draw Together ยังใช้ได้

**Phase 2 — Logic แกนกลาง (pure + test)**
- `turnOrder.ts`, `imagePool.ts`, `scoring.ts`, `roomLock.ts`
- unit test ด้วย `node:test` + `tsx` (ไม่ต้องเพิ่ม dependency): เคสในตารางข้อ 12

**Phase 3 — Server game flow**
- Room config + `room:updateConfig`, images hash, `pool:*` events
- เขียน `game.ts` ใหม่ตามข้อ 2 ทุก handler ผ่าน `withRoomLock`
- validate `tileIndex`, ข้ามคนหลุด, reconnect + `room:state`
- ทดสอบด้วยสคริปต์ `socket.io-client` หลาย client จำลองเล่นทั้งเกม

**Phase 4 — DB**
- Migration 0012 + `MultiplayerModel.ts` + `persistMultiplayerResults` ใหม่

**Phase 5 — UI**
- หน้าสร้างห้อง (config ข้อ 3)
- Lobby: ฟอร์มอัปโหลด (รูป → `/api/upload-image` → `pool:add`), รายการรูปของตัวเอง แก้/ลบได้, จำนวนรูปของแต่ละคน, Host แก้ config ได้
- Play: ป้าย "รูปของ ___", สถานะ **"รูปของคุณ — นั่งดูเพื่อนทาย"** สำหรับเจ้าของรูป (ปิด input ทั้งหมด), คะแนน guess/upload
- Result: คะแนนแยก + Best Guesser / Best Creator / Hardest Image
- เปิดปุ่มเข้าโหมดนี้แทน toast "อยู่ระหว่างพัฒนา"

**Phase 6 — ทดสอบรวม + deploy**
- เล่นจริงหลายเบราว์เซอร์ (หน้าต่าง incognito = guest คนละคน)
- deploy realtime-server (Railway) + `CORS_ORIGIN=https://peechy.app` + secret ใหม่

---

## 11. คำถามที่ยังเปิดอยู่

1. **โหมดเดิมเอาไว้ไหม** — แนะนำ *แทนที่ทั้งหมด*: ปุ่มเดิมถูกปิดอยู่แล้ว ไม่มีผู้ใช้ค้าง การเก็บสองโหมดทำให้ `game.ts` ต้องแตกแขนงทุกฟังก์ชัน ถ้าอยากได้ภายหลัง ทำเป็นปุ่ม "นำรูปจากเกมที่มีอยู่เข้ากอง" ใน lobby แทน (Host โหลดรูปจากเกมของตัวเองเข้า pool → กลายเป็นเจ้าของรูปเหล่านั้น)
2. เพดานรูปต่อคน default 3 พอไหม (เกม 4 คน × 3 = 12 รูป ≈ 15–25 นาที)

---

## 12. Test Cases (Phase 2–3)

| กรณี | คาดหวัง |
|---|---|
| รูปของ B, queue A B C D, current = A | ถัดไป C |
| รูปเปลี่ยนจาก B → C ขณะ current = C | ถัดไป D (ต่อเนื่อง ไม่ reset) |
| เจ้าของรูปเป็นคนเดียวที่ online | รูปนั้น `skipped`, เลือกรูปถัดไป |
| previousUploader = A, pending มีของ A, B | ได้ของ B เสมอ |
| pending เหลือแต่ของ A, previous = A | ได้ของ A |
| A 5 รูป, B 1, C 1 | ไม่มีรูป A ติดกันจนกว่า B, C จะหมด |
| ส่ง `turn:revealTile` 2 ครั้งพร้อมกัน | เปิดแค่ 1 ช่อง |
| `tileIndex` = -1 / 999 / ช่องที่เปิดแล้ว | ปฏิเสธ |
| ทายถูกพร้อม timer หมด | `round:revealAnswer` ครั้งเดียว |
| ผู้เล่นปลอม `playerId` | เชื่อมต่อไม่ได้ |
| `pool:remove` รูปคนอื่น / หลังเริ่มเกม | ปฏิเสธ |
| ผู้เล่นที่ถึง turn หลุด (เน็ต/refresh) | รอได้ไม่เกิน 15 วิ (`RECONNECT_GRACE_SEC`) — กลับมาทันก็เล่นตาเดิมต่อ เวลาที่เหลือเท่าเดิม; ไม่กลับก็หมดตาตามปกติ |
| กด "ออกจากเกม" ตอนถึง turn | หมดตาทันที ไม่มีช่วงรอ |
| คนหลุดไม่เกิน 15 วิ | ยังนับเป็นคนทายได้ — เกม 2 คน refresh แล้วรูปไม่จบทันที |
| refresh หน้าระหว่างเล่น | กลับเข้ามาเห็นกระดานเดิม คะแนนเดิม; guest ที่ refresh แท็บเดิมไม่ต้องกรอกชื่อใหม่ (sessionStorage `peechy_guest_room`) |
| 5×5, R=10, G=3, ทายถูก | guess 60, upload 13 |
| เปิดครบกระดาน ไม่มีใครถูก | upload 0 |
| Host เป็น guest จบเกม | แถว `multiplayer_rooms` ถูกสร้าง (host_id = null) |

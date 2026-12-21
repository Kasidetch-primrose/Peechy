# Peechy — Claude Code Context

## What this project is

**Peechy** is a full-stack interactive image-guessing game platform (Thai users, Thai UI language).
Players reveal tiles on a hidden image grid to guess the answer. Fewer tiles revealed = higher score.
Users can create games, set hints, publish, and browse other games.

## Tech Stack

| Layer | Tech |
|-------|------|
| Framework | SvelteKit 2 + Svelte 5 (Runes — `$state`, `$derived`, `$effect`) |
| Language | TypeScript 5 strict mode |
| Styling | Tailwind CSS 4 |
| Database | PostgreSQL via Drizzle ORM |
| Cache | Redis (ioredis) — OTP & refresh token storage; multiplayer room state (realtime-server) |
| Auth | JWT (HS256) — 24h access token / 90d refresh token + bcrypt (12 rounds); Google & Facebook OAuth (`src/lib/server/oauth.ts`) |
| Email | Nodemailer (Gmail SMTP) — OTP verification emails |
| File Storage | Cloudflare R2 — images (max 5 MB, PNG/JPEG/WebP/GIF) and audio (max 10 MB, MP3/M4A/AAC/WAV/WebM/OGG), type checked from magic bytes; YouTube videos are `media` rows with no file. All tracked in the `media` table |
| Realtime | `realtime-server/` — separate Node + Socket.IO service (multiplayer pool mode + Draw Together) |
| Fuzzy Match | Fuse.js (threshold 0.35) for guess checking |
| Build | Vite 7; schema in Drizzle, migrations 0008+ run as `scripts/migrate-00xx-*.mjs` |

> ⚠️ **Pending migrations (not yet applied to the real DB):** `scripts/migrate-0013-media-audio.mjs` (media: audio / quiz / YouTube) and `scripts/migrate-0014-quiz.mjs` (quiz tables + `games_type_check`) — must run before deploying. Dry run first, then `--apply`. Remove this line once applied.

## Project Structure

```
src/
  routes/
    +page.svelte                  # Home
    games/                        # Browse/search games
    auth/                         # login, register, otp, oauth-callback, forget-password
    game/
      create/                     # Multi-image game builder (uses MediaPicker)
      detail/[id]/                # Game overview + images
      play/[id]/                  # Single-player gameplay
      multiplayer/                # Create room; lobby/[code], play/[code], result/[code]
      draw/                       # Draw Together; draw/[code]
    artworks/                     # Published Draw Together gallery
    profile/                      # me, [id]
    admin/                        # Announcements + site settings
    api/
      auth/                       # register, login, refresh, logout, verify-otp, resend-otp, oauth/*
      games/ images/ game-sessions/
      upload-image/               # R2 picture upload (+ media row for logged-in users)
      upload-media/               # R2 picture or audio upload (quiz / media library)
      media/                      # GET the logged-in user's media library (?kind=&q=); media/youtube adds a video
      realtime/token/             # Signs the socket token for realtime-server
      artworks/ users/ announcements/ admin/
  lib/
    components/                   # Navbar, GameCard, MediaPicker, multiplayer/*, announcement/*, ui/* ...
    data/
      interface/                  # TypeScript interfaces per domain
      services/                   # Client-side API / socket callers
      stores/                     # Svelte stores (see Key Stores)
    server/
      db/                         # One *Model.ts per table group, re-exported by schema.ts
      logic/                      # Server business logic (games, images, media, game-sessions, users, ...)
      auth-service.ts             # OTP, JWT, bcrypt logic
      upload.ts / r2.ts           # R2 upload/delete helpers
    styles/                       # radii, spacing, typography tokens (TS); colors are @theme in routes/layout.css
    utils/
      check-guess.ts              # Fuzzy + exact guess matching
realtime-server/src/              # Socket.IO server: game.ts, lobby.ts, roomManager.ts (Redis), db.ts, draw.ts
docs/                             # Specs: multiplayer-pool-spec.md, context-upload-media-multiplayer.md
```

## Database Schema

Source of truth: `src/lib/server/db/*Model.ts`. Most tables use `baseColumns` (`id serial`, `createdAt`, `deletedAt` — soft delete, `null` = active).
Full write-up of upload / media / multiplayer data: `docs/context-upload-media-multiplayer.md`. Quiz game + audio/YouTube plan: `docs/quiz-audio-spec.md`.

**Game types — core + 1:1 extension table**
- `games` — core row for every game type: `type` (CHECK `IN ('reveal')`, UNIQUE `(id, type)`), name, description, creatorId→users (null = guest), creatorToken (guest owner), isPublic, likes, playCount, thumbnailUrl, thumbnailMediaId→media, thumbnailPositionX/Y, difficulty (**legacy**, synced to `reveal_games` by trigger)
- `reveal_games` — extension for `type = 'reveal'`: gameId PK, gameType (always `'reveal'`), difficulty (source of truth). Composite FK `(game_id, game_type) → games(id, type)`
- New game type = add it to `games_type_check` + `GameType`, then add a `<type>_games` extension table the same way

**Reveal game content**
- `reveal_images` (was `images`) — gameId→games, name, imageUrl, mediaId→media, thumbnailUrl, fit (`contain`/`cover`), answer, hint, gridSize, orderIndex, timeLimit, maxReveal
- `reveal_image_hints` (was `image_hints`) — imageId→reveal_images, hint, orderIndex
- Views `images` / `image_hints` are leftover compatibility views from migration 0011 — nothing uses them; never use them in new code
- `game_sessions` — userId, gameId, currentImageIndex, revealedTiles (jsonb), undoStack (jsonb), score, isFinished

**Media library**
- `media` — uuid id, ownerId→users (null = guest), ownerToken, kind (`image`/`gif`/`audio`/`video`/`youtube`), purpose (`reveal`/`game-thumbnail`/`avatar`/`artwork`/`reference`/`quiz`), status (`pending`/`ready`/`deleted` = state of the R2 file), storageKey, url (unique), mime, sizeBytes, width, height, sha256, originalName, posterUrl, externalId, deletedAt (= hidden from owner's library). Referenced by `reveal_images.media_id`, `games.thumbnail_media_id`, `users.avatar_media_id`, `artworks.media_id` — link files through `ensureMediaForUrl()`

**Multiplayer** (written by realtime-server when a game ends; live room state is in Redis only)
- `multiplayer_rooms` — code, gameId (null in pool mode), hostId (null = guest host), mode (`game` legacy / `pool`), gridSize, maxReveal, imageCount, finishedAt
- `multiplayer_results` — roomId, userId, score (= guessScore + uploadScore), guessScore, uploadScore, rank (logged-in players only)

**Users & other**
- `users` — username (unique), email (unique), password, name, isVerified, isAdmin, avatarUrl, avatarCrop (jsonb), avatarMediaId
- `user_game_likes`, `user_saved_games` — userId + gameId (composite PK)
- `user_oauth_accounts` — userId, provider, providerUserId (unique per provider)
- `artworks` (uuid id) + `artwork_collaborators` — published Draw Together drawings
- `announcements` — admin site announcements; `site_settings` — key → jsonb value

## Key Stores

| Store | Purpose |
|-------|---------|
| `authUserStore` | accessToken, refreshToken, user — persisted in localStorage |
| `gamePlayStore` | Full gameplay state: tiles, guesses, score, hints, timer, status |
| `gameDetailStore` | Game + images for detail page, `isCreatorStore` derived |
| `gameCreateStore` | Multi-image game builder, upload slots, validation |
| `multiplayerStore` | Multiplayer room, players, pool counts, my pool pictures, turn/round state (socket-driven) |
| `drawing` store | Draw Together room state |
| `registerStore` / `loginStore` / `otpStore` | Auth form states |

## Auth Flow

1. Register → OTP email sent (6-digit, 10 min Redis TTL)
2. Verify OTP → `isVerified = true`
3. Login → access + refresh JWT returned → stored in `authUserStore` (localStorage)
4. Refresh token rotates on use; stored in Redis

## Gameplay Flow

1. Player opens `/game/play/[id]` → `gamePlayStore.loadGame()` creates a session
2. Reveal tiles one at a time (N×N grid), can undo
3. Hints available per image (cost score)
4. Submit guess → exact match or fuzzy (Fuse.js 0.35 threshold) → correct/close/wrong
5. Score = function of tiles remaining when correct
6. Multi-image sequences tracked via `gameSessions.currentImageIndex`

## Development Commands

```bash
npm run dev          # Start dev server
npm run build        # Production build
npm run check        # TypeScript + Svelte type check
npm run db:push      # Apply schema to DB
npm run db:generate  # Generate migration files
npm run db:studio    # Drizzle Studio UI
```

## Environment Variables Required

```
# App (.env)
DATABASE_URL           # PostgreSQL connection string
REDIS_URL              # Redis connection string
BETTER_AUTH_SECRET     # JWT signing secret
ORIGIN                 # http://localhost:5173 (dev)
SMTP_HOST/PORT/USER/PASS/FROM   # Gmail SMTP
R2_ACCOUNT_ID/ACCESS_KEY_ID/SECRET_ACCESS_KEY/BUCKET_NAME/PUBLIC_URL
GOOGLE_CLIENT_ID/SECRET, FACEBOOK_CLIENT_ID/SECRET   # OAuth
REALTIME_TOKEN_SECRET  # shared with realtime-server (socket identity tokens)
PUBLIC_SOCKET_URL      # realtime-server URL for the browser (dev: http://localhost:4001)
REALTIME_INTERNAL_URL, INTERNAL_SECRET   # app → realtime-server internal calls (artwork publish)

# realtime-server/.env
DATABASE_URL, REDIS_URL, REALTIME_TOKEN_SECRET, R2_PUBLIC_URL, INTERNAL_SECRET, CORS_ORIGIN, PORT
```

## Design System

- Pastel pink / light orange palette — playful, cute, kawaii aesthetic
- Style: claymorphism / rounded soft UI
- Thai-language UI text throughout
- Tailwind CSS 4 — color tokens in the `@theme` block of `src/routes/layout.css`; radii/spacing/typography in `src/lib/styles/`

## Multiplayer (pool mode) — quick facts

- Players upload/pick pictures in the lobby (`/api/upload-image` → URL → socket `pool:add`); files never go over the socket
- Socket identity comes only from the token issued by `/api/realtime/token` (`socket.data.playerId`), never from payloads
- Answers/hints live in Redis server-side and are never sent to other players before a round ends; the lobby shows only per-player counts
- realtime-server keeps timers and room locks in memory → run it as a single process. Dev needs Redis on `localhost:6379`; logic tests: `npm test` in `realtime-server/`
- Full spec: `docs/multiplayer-pool-spec.md`

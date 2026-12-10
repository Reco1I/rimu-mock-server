# rimu! mock server

A mock of osu!droid's online servers for developing and testing [rimu!](https://github.com/Reco1I/rimu): the game API
(login with attested or fallback session keys, score submission with replays, leaderboards, banners), the web side
(avatars, profile banners, the profile and registration pages) and multiplayer (the lobby and the rooms' Socket.IO
server, with acknowledgements and recovery). It speaks the API as upstream osu!droid does, as documented in the game's
`docs/online-api.md`; `test/fixtures/` is a copy of the game's samples of it.

Everything is kept in memory and forgotten when it stops. Any name and password log in, registering the player.

```bash
npm install
npm start                                  # http://localhost:3000
npm start -- --port 4000 --verify-signatures --seed seed.example.json
npm start -- --mock-scores 50              # a full leaderboard on every beatmap
npm test
```

In the game, choose Settings → Online → Server → Local. An Android emulator reaches the computer at `10.0.2.2`
(`npm start -- --public-url http://10.0.2.2:3000`, so that the image URLs it answers work there too); a device on the
network at the computer's address.

## Options

| Option | |
|---|---|
| `--port <n>` | The port (3000; 0 for any free one). |
| `--host <address>` | The address to listen on (0.0.0.0). |
| `--public-url <url>` | The address clients reach it at, written in the URLs it answers (`http://localhost:<port>`). |
| `--seed <file.json>` | Users and banners to start with, see `seed.example.json`. |
| `--verify-signatures` | Checks the requests' ECDSA signatures against the session's key. Off, any signature passes. |
| `--no-fallback` | Refuses logins without an attested key. |
| `--challenge-ttl <s>` | How long an attestation challenge lasts (300). |
| `--grace <s>` | How long a player whose connection dropped stays in their room (15). |
| `--data <dir>` | Where replays are kept (a temporary folder). |
| `--mock-scores <n>` | Gives every beatmap `n` made-up scores by made-up players (0, none), so that leaderboards (`getrank.php`) aren't empty and each score's details (`gettop.php`) can be opened. A beatmap's mock scores are the same each time. |
| `--quiet` | No request log. |

## What it does differently from the real servers

- **pp is made up** (`src/scores.js`, `fakePerformance`): the mock has no beatmaps to calculate it from, so it's a
  function of the combo, the accuracy, the misses and the number of mods, good for ordering scores and nothing else.
- **Attestation chains aren't trusted**: their leaf certificate's key is taken as the session key, unverified.
- Every accepted room change is sent to the whole room, its sender included. The final leaderboard lists each player,
  without team totals.

## Controls

For tests and for trying the game's failure paths:

| | |
|---|---|
| `GET /_mock/state` | Users with their statistics, sessions, scores and rooms. |
| `POST /_mock/reset` | Forgets everything. |
| `POST /_mock/fault` | JSON: `latencyMs` (a delay before each game API answer), `fail` (`{ endpoint: "login.php", message, hint, status, times }`: answered instead of the endpoint, `status` for an HTTP error), `expireChallenges`, `dropSockets` (closes every room connection), `withholdAcks` (the next n acknowledgements aren't sent). |
| `DELETE /_mock/fault` | Clears the faults. |

```bash
curl -X POST localhost:3000/_mock/fault -H 'content-type: application/json' \
  -d '{"fail": {"endpoint": "login.php", "message": "Server is busy", "hint": "RETRY after=5"}}'
```

## Layout

- `src/server.js`: the Express app and the HTTP server; `src/index.js` the command line.
- `src/routes/`: the game API (`game.js`), the web side (`web.js`), the lobby (`lobby.js`) and the controls (`admin.js`).
- `src/multi/room.js`: a room's rules, without sockets: each operation returns the events to send.
- `src/multi/socket.js`: the rooms' Socket.IO namespaces (`/<roomId>`) over it.
- `src/lines.js`, `src/sign.js`: the line format and the sign payloads.

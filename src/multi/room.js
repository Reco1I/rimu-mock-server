import { randomBytes } from 'node:crypto'

export const TEAM_MODES = ['HeadToHead', 'TeamVS']
export const WIN_CONDITIONS = ['ScoreV1', 'Accuracy', 'MaxCombo', 'ScoreV2']
export const PLAYER_STATUSES = ['NotReady', 'Ready', 'MissingBeatmap', 'Playing']
export const TEAMS = ['Red', 'Blue']

const RECENT_CHAT = 50

/**
 * A multiplayer room and its rules, without sockets: each operation changes the room and returns the events to send, as
 * `{ to, event, args }` where `to` is `'all'` (every player in the room) or a list of user ids. A refused operation returns
 * `{ error }`. Every accepted change is sent to the whole room, its sender included.
 */
export class Room {
    constructor({ id, name, password = null, maxPlayers = 8, hostUid, beatmap = null }) {
        this.id = id
        this.name = name
        this.password = password || null
        this.maxPlayers = clamp(maxPlayers, 2, 16)
        this.host = hostUid
        this.beatmap = beatmap?.md5 ? beatmap : null
        this.mods = []
        this.gameplaySettings = { isRemoveSliderLock: false, isFreeMod: false }
        this.teamMode = 'HeadToHead'
        this.winCondition = 'ScoreV1'
        this.status = 'Idle'
        this.sessionId = randomBytes(8).toString('hex')
        this.slots = new Array(this.maxPlayers).fill(null)
        this.roundId = 0
        this.round = null
        this.lastResults = null
        this.chat = []
        this.nextChatId = 1
        this.seenChat = new Set()
        this.createdAt = Date.now()
    }

    get players() {
        return this.slots.filter(Boolean)
    }

    get isEmpty() {
        return this.players.length === 0
    }

    player(uid) {
        return this.slots.find(p => p?.id === uid) ?? null
    }

    // Wire forms.

    static playerJson(p) {
        return { id: String(p.id), username: p.username, rank: p.rank, status: p.status, team: p.team, mods: p.mods }
    }

    beatmapJson() {
        if (!this.beatmap) return null
        const { md5, title = '', artist = '', creator = '', version = '', beatmapSetId } = this.beatmap
        return { md5, title, artist, creator, version, ...(beatmapSetId != null ? { beatmapSetId: String(beatmapSetId) } : {}) }
    }

    toLobbyJson() {
        const players = this.players
        return {
            id: String(this.id), name: this.name, isLocked: this.password !== null, maxPlayers: this.maxPlayers,
            mods: this.mods, gameplaySettings: this.gameplaySettings, teamMode: this.teamMode,
            winCondition: this.winCondition, playerCount: players.length,
            playerNames: players.map(p => p.username).join(', '), status: this.status,
        }
    }

    /**
     * The `initialConnection` payload for [uid]: the room, and what it needs to recover after a reconnection.
     */
    toInitialConnection(uid, lastChatId = null) {
        const round = this.round && this.round.players.has(uid) ? {
            allLoaded: this.round.allLoaded,
            allSkipped: this.round.allSkipped,
            loadReceived: this.round.loaded.has(uid),
            skipReceived: this.round.skipped.has(uid),
            scoreReceived: this.round.scores.has(uid),
        } : null

        const since = Number.isInteger(lastChatId) ? lastChatId : 0

        return {
            id: String(this.id), name: this.name, isLocked: this.password !== null, maxPlayers: this.maxPlayers,
            mods: this.mods, gameplaySettings: this.gameplaySettings, teamMode: this.teamMode,
            winCondition: this.winCondition, sessionId: this.sessionId, host: { id: String(this.host) },
            beatmap: this.beatmapJson(), status: this.status,
            players: this.slots.map(p => p && Room.playerJson(p)),
            roundId: this.roundId,
            round,
            lastResults: this.lastResults,
            recentChat: this.chat.filter(m => m.id > since).slice(-RECENT_CHAT)
                .map(m => ({ id: m.id, uid: m.uid === null ? null : String(m.uid), message: m.message })),
            latestChatId: this.nextChatId - 1,
        }
    }

    // Joining and leaving.

    /**
     * Adds [user] (`{ id, username, rank }`), or finds them already in the room when they reconnect.
     */
    join(user, password = null) {
        if (this.player(user.id)) return { events: [], reconnected: true }

        if (this.password !== null && password !== this.password) return { error: 'Wrong password' }

        const slot = this.slots.indexOf(null)
        if (slot === -1) return { error: 'Room is full' }

        const player = {
            id: user.id, username: user.username, rank: user.rank ?? 0, status: 'NotReady',
            team: this.teamMode === 'TeamVS' ? this.smallerTeam() : null, mods: [],
        }
        this.slots[slot] = player

        return {
            events: [
                { to: this.others(user.id), event: 'playerJoined', args: [Room.playerJson(player)] },
                ...this.system(`${user.username} joined the room.`),
            ],
            reconnected: false,
        }
    }

    leave(uid) {
        const player = this.player(uid)
        if (!player) return []

        this.slots[this.slots.indexOf(player)] = null
        const events = [{ to: 'all', event: 'playerLeft', args: [String(uid)] }]

        if (this.isEmpty) return events

        if (this.host === uid) {
            this.host = this.players[0].id
            events.push({ to: 'all', event: 'hostChanged', args: [String(this.host)] })
        }

        events.push(...this.system(`${player.username} left the room.`))

        if (this.round) {
            this.round.players.delete(uid)
            events.push(...this.advanceRound())
        }

        return events
    }

    // The host's settings.

    hostOnly(uid, change) {
        if (uid !== this.host) return { error: 'Only the host can do that' }
        return change()
    }

    setBeatmap(uid, beatmap) {
        return this.hostOnly(uid, () => {
            if (this.status === 'Playing') return { error: 'A match is in progress' }

            this.beatmap = beatmap?.md5 ? beatmap : null
            const events = [{ to: 'all', event: 'beatmapChanged', args: [this.beatmapJson()] }]
            events.push(...this.setStatus(this.beatmap ? 'Idle' : 'ChangingBeatmap'))

            // A new beatmap makes everyone ready again.
            for (const player of this.players) {
                if (player.status === 'Ready') events.push(...this.changePlayerStatus(player, 'NotReady'))
            }
            return events
        })
    }

    setHost(uid, target) {
        return this.hostOnly(uid, () => {
            if (!this.player(target)) return { error: 'No such player' }
            this.host = target
            return [{ to: 'all', event: 'hostChanged', args: [String(target)] }]
        })
    }

    kick(uid, target) {
        return this.hostOnly(uid, () => {
            if (target === uid || !this.player(target)) return { error: 'No such player' }
            return [{ to: 'all', event: 'playerKicked', args: [String(target)] }, ...this.leave(target)]
        })
    }

    setRoomMods(uid, mods) {
        return this.hostOnly(uid, () => {
            if (!Array.isArray(mods)) return { error: 'Invalid mods' }
            this.mods = mods
            return [{ to: 'all', event: 'roomModsChanged', args: [mods] }]
        })
    }

    setGameplaySettings(uid, settings) {
        return this.hostOnly(uid, () => {
            for (const key of ['isRemoveSliderLock', 'isFreeMod']) {
                if (typeof settings?.[key] === 'boolean') this.gameplaySettings[key] = settings[key]
            }
            return [{ to: 'all', event: 'roomGameplaySettingsChanged', args: [{ ...this.gameplaySettings }] }]
        })
    }

    setTeamMode(uid, mode) {
        return this.hostOnly(uid, () => {
            if (!TEAM_MODES.includes(mode)) return { error: 'Invalid team mode' }
            this.teamMode = mode
            const events = [{ to: 'all', event: 'teamModeChanged', args: [mode] }]

            this.players.forEach((player, i) => {
                player.team = mode === 'TeamVS' ? TEAMS[i % 2] : null
                events.push({ to: 'all', event: 'teamChanged', args: [String(player.id), player.team] })
            })
            return events
        })
    }

    setWinCondition(uid, condition) {
        return this.hostOnly(uid, () => {
            if (!WIN_CONDITIONS.includes(condition)) return { error: 'Invalid win condition' }
            this.winCondition = condition
            return [{ to: 'all', event: 'winConditionChanged', args: [condition] }]
        })
    }

    setName(uid, name) {
        return this.hostOnly(uid, () => {
            const value = String(name ?? '').trim()
            if (!value) return { error: 'Invalid name' }
            this.name = value.slice(0, 64)
            return [{ to: 'all', event: 'roomNameChanged', args: [this.name] }]
        })
    }

    setMaxPlayers(uid, maxPlayers) {
        return this.hostOnly(uid, () => {
            const value = Number(maxPlayers)
            if (!Number.isInteger(value) || value < Math.max(2, this.players.length) || value > 16) {
                return { error: 'Invalid max players' }
            }
            const players = this.players
            this.maxPlayers = value
            this.slots = [...players, ...new Array(value - players.length).fill(null)]
            return [{ to: 'all', event: 'maxPlayersChanged', args: [String(value)] }]
        })
    }

    setPassword(uid, password) {
        return this.hostOnly(uid, () => {
            this.password = String(password ?? '').trim() || null
            return []
        })
    }

    // The players' own settings.

    setPlayerStatus(uid, status) {
        const player = this.player(uid)
        if (!player || !PLAYER_STATUSES.includes(status) || status === 'Playing') return { error: 'Invalid status' }
        if (this.round?.players.has(uid)) return { error: 'A match is in progress' }
        return this.changePlayerStatus(player, status)
    }

    setPlayerMods(uid, mods) {
        const player = this.player(uid)
        if (!player || !Array.isArray(mods)) return { error: 'Invalid mods' }
        player.mods = mods
        return [{ to: 'all', event: 'playerModsChanged', args: [String(uid), mods] }]
    }

    setTeam(uid, team) {
        const player = this.player(uid)
        if (!player || this.teamMode !== 'TeamVS' || !TEAMS.includes(team)) return { error: 'Invalid team' }
        player.team = team
        return [{ to: 'all', event: 'teamChanged', args: [String(uid), team] }]
    }

    // Chat.

    /**
     * Adds a player's message, once for each [uuid] the client gave it.
     */
    chatMessage(uid, message, uuid = null) {
        const text = String(message ?? '').trim()
        if (!this.player(uid) || !text) return { error: 'Invalid message' }

        if (uuid) {
            if (this.seenChat.has(uuid)) return []
            this.seenChat.add(uuid)
        }
        return this.addChat(uid, text.slice(0, 500))
    }

    system(message) {
        return this.addChat(null, message)
    }

    addChat(uid, message) {
        const entry = { id: this.nextChatId++, uid, message }
        this.chat.push(entry)
        if (this.chat.length > RECENT_CHAT * 2) this.chat.splice(0, this.chat.length - RECENT_CHAT)
        return [{ to: 'all', event: 'chatMessage', args: [uid === null ? null : String(uid), message, entry.id] }]
    }

    // Rounds.

    /**
     * Starts a round with the host and the players who are ready.
     */
    playBeatmap(uid) {
        return this.hostOnly(uid, () => {
            if (!this.beatmap) return { error: 'No beatmap selected' }
            if (this.round) return { error: 'A match is in progress' }

            const playing = this.players.filter(p => p.id === this.host || p.status === 'Ready')

            this.roundId++
            this.round = {
                id: this.roundId, players: new Set(playing.map(p => p.id)), loaded: new Set(), skipped: new Set(),
                scores: new Map(), live: new Map(), allLoaded: false, allSkipped: false,
            }

            const events = [...this.setStatus('Playing')]
            for (const player of playing) events.push(...this.changePlayerStatus(player, 'Playing'))
            events.push({ to: [...this.round.players], event: 'playBeatmap', args: [this.roundId] })
            return events
        })
    }

    // The acknowledged events: their answer is `{ ack, events }`, `ack` being `{ ok, reason? }`.

    roundEvent(uid, roundId, apply) {
        if (!this.round || this.round.id !== roundId) return { ack: { ok: false, reason: `Round ${roundId} is over` }, events: [] }
        if (!this.round.players.has(uid)) return { ack: { ok: false, reason: 'Not playing this round' }, events: [] }
        apply(this.round)
        return { ack: { ok: true }, events: this.advanceRound() }
    }

    beatmapLoadComplete(uid, roundId) {
        return this.roundEvent(uid, roundId, round => round.loaded.add(uid))
    }

    skipRequested(uid, roundId) {
        return this.roundEvent(uid, roundId, round => round.skipped.add(uid))
    }

    scoreSubmission(uid, score, roundId) {
        if (typeof score !== 'object' || score === null) return { ack: { ok: false, reason: 'Invalid score' }, events: [] }
        return this.roundEvent(uid, roundId, round => round.scores.set(uid, { ...score, uid: String(uid) }))
    }

    /**
     * A player's live score, sent to the round's players as the live leaderboard.
     */
    liveScoreData(uid, score) {
        if (!this.round?.players.has(uid) || typeof score !== 'object' || score === null) return []

        const player = this.player(uid)
        this.round.live.set(uid, {
            username: player.username, score: Number(score.score) || 0, combo: Number(score.combo) || 0,
            accuracy: Number(score.accuracy) || 0, isAlive: score.isAlive !== false,
        })

        const leaderboard = [...this.round.live.values()].sort(this.ranking({ score: 'score', accuracy: 'accuracy', combo: 'combo' }))
        return [{ to: [...this.round.players], event: 'liveScoreData', args: [leaderboard] }]
    }

    /**
     * What follows from the round's progress: everyone loaded, everyone skipped, everyone submitted their score.
     */
    advanceRound() {
        const round = this.round
        if (!round) return []

        const events = []
        const everyone = set => [...round.players].every(uid => set.has(uid))
        const to = [...round.players]

        if (!round.allLoaded && everyone(round.loaded)) {
            round.allLoaded = true
            events.push({ to, event: 'allPlayersBeatmapLoadComplete', args: [] })
        }
        if (round.allLoaded && !round.allSkipped && round.skipped.size > 0 && everyone(round.skipped)) {
            round.allSkipped = true
            events.push({ to, event: 'allPlayersSkipRequested', args: [] })
        }
        if (everyone(round.scores)) {
            events.push(...this.endRound())
        }
        return events
    }

    endRound() {
        const round = this.round
        const scores = [...round.scores.values()]
            .sort(this.ranking({ score: 'score', accuracy: 'accuracy', combo: 'maxCombo' }))

        this.round = null
        this.lastResults = { roundId: round.id, scores: scores.map(finalScoreJson) }

        const events = [{ to: 'all', event: 'allPlayersScoreSubmitted', args: [this.lastResults.scores, round.id] }]
        events.push(...this.setStatus(this.beatmap ? 'Idle' : 'ChangingBeatmap'))
        for (const player of this.players) {
            if (player.status === 'Playing') events.push(...this.changePlayerStatus(player, 'NotReady'))
        }
        return events
    }

    /**
     * Orders scores by the room's win condition, best first; the fields are named by [keys].
     */
    ranking(keys) {
        const key = { Accuracy: keys.accuracy, MaxCombo: keys.combo }[this.winCondition] ?? keys.score
        return (a, b) => (Number(b[key]) || 0) - (Number(a[key]) || 0) || (Number(b[keys.score]) || 0) - (Number(a[keys.score]) || 0)
    }

    // Helpers.

    setStatus(status) {
        if (this.status === status) return []
        this.status = status
        return [{ to: 'all', event: 'roomStatusChanged', args: [status] }]
    }

    changePlayerStatus(player, status) {
        player.status = status
        return [{ to: 'all', event: 'playerStatusChanged', args: [String(player.id), status] }]
    }

    others(uid) {
        return this.players.filter(p => p.id !== uid).map(p => p.id)
    }

    smallerTeam() {
        const red = this.players.filter(p => p.team === 'Red').length
        const blue = this.players.filter(p => p.team === 'Blue').length
        return red <= blue ? 'Red' : 'Blue'
    }
}

/**
 * A score of the final leaderboard, as `allPlayersScoreSubmitted` sends it: what the player submitted, without the
 * fields only the ranking reads.
 */
function finalScoreJson(score) {
    const { uid, username, score: total, mods, maxCombo, geki, perfect, katu, good, bad, miss, isAlive } = score
    return { uid, username, score: total, mods, maxCombo, geki, perfect, katu, good, bad, miss, isAlive: isAlive !== false }
}

function clamp(value, min, max) {
    const n = Number.isInteger(Number(value)) ? Number(value) : 8
    return Math.min(max, Math.max(min, n))
}

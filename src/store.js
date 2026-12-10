import { randomBytes, randomUUID } from 'node:crypto'

/**
 * Everything the server knows, in memory: users, sessions, attestation challenges, scores, banners and rooms. Replays are
 * files in the data directory, named by their score's id.
 */
export class Store {
    constructor() {
        this.reset()
    }

    reset() {
        this.users = new Map()          // id → user
        this.sessions = new Map()       // ssid → { uid, publicKey, attested, createdAt }
        this.challenges = new Map()     // token → { challenge, expiresAt }
        this.scores = []                // every submitted score, see parseScoreData, and the mock ones
        this.mockedBeatmaps = new Set()  // hashes given their mock scores
        this.banners = null             // null: the default banner
        this.rooms = new Map()          // id → Room
        this.faults = { latencyMs: 0, fails: [], withholdAcks: 0 }
        this.nextUserId = 1000
        this.nextScoreId = 1
        this.nextRoomId = 1
    }

    /**
     * Adds what a seed file has: `{ users: [{ username, password }], banners: [{ Url, ImageLink }] }`.
     */
    loadSeed(seed, md5Password) {
        for (const user of seed.users ?? []) {
            this.createUser(user.username, md5Password(user.password ?? ''))
        }
        if (seed.banners) {
            this.banners = seed.banners
        }
    }

    userByName(username) {
        const name = username.toLowerCase()
        for (const user of this.users.values()) {
            if (user.username.toLowerCase() === name) return user
        }
        return null
    }

    createUser(username, passwordMd5) {
        const user = { id: this.nextUserId++, username, passwordMd5, registeredAt: Date.now() }
        this.users.set(user.id, user)
        return user
    }

    createChallenge(ttlMs) {
        const token = randomUUID()
        const challenge = randomBytes(32).toString('base64')
        this.challenges.set(token, { challenge, expiresAt: Date.now() + ttlMs })
        return { challenge, token }
    }

    /**
     * Takes the challenge of [token]: whether it existed and hadn't expired. A challenge is used once.
     */
    consumeChallenge(token) {
        const entry = this.challenges.get(token)
        this.challenges.delete(token)
        return entry !== undefined && entry.expiresAt > Date.now()
    }

    expireChallenges() {
        for (const entry of this.challenges.values()) entry.expiresAt = 0
    }

    createSession(uid, publicKey, attested) {
        const ssid = randomBytes(8).toString('hex')
        this.sessions.set(ssid, { uid, publicKey, attested, createdAt: Date.now() })
        return ssid
    }

    /**
     * The session [ssid] of the user [uid], or null.
     */
    session(uid, ssid) {
        const session = this.sessions.get(String(ssid ?? ''))
        return session && String(session.uid) === String(uid) ? session : null
    }

    addScore(score) {
        const stored = { ...score, id: this.nextScoreId++ }
        this.scores.push(stored)
        return stored
    }

    /**
     * Adds the mock scores of the beatmap [hash], made by [make], the first time it's asked for.
     */
    mockBeatmap(hash, make) {
        if (this.mockedBeatmaps.has(hash)) return
        this.mockedBeatmaps.add(hash)
        for (const score of make()) this.addScore(score)
    }

    scoreById(id) {
        return this.scores.find(score => score.id === Number(id)) ?? null
    }

    /**
     * Each player's best score on the beatmap [hash], best first, by `pp` or `score`.
     */
    leaderboard(hash, type) {
        const best = new Map()
        for (const score of this.scores) {
            if (score.hash !== hash) continue
            const current = best.get(score.uid)
            if (!current || compareScores(score, current, type) < 0) best.set(score.uid, score)
        }
        return [...best.values()].sort((a, b) => compareScores(a, b, type))
    }

    /**
     * A user's statistics, from their best score of each beatmap: pp and accuracy weighted as osu! weighs them (95% of the
     * one before), the total of their best scores, and their rank among the players by pp.
     */
    stats(uid) {
        const byPp = this.bestsOf(uid, 'pp')
        const byScore = this.bestsOf(uid, 'score')

        let pp = 0, accuracy = 0, weights = 0
        byPp.forEach((score, i) => {
            const weight = 0.95 ** i
            pp += score.pp * weight
            accuracy += score.accuracy * weight
            weights += weight
        })

        const stats = {
            pp: round(pp, 2),
            accuracy: weights > 0 ? round(accuracy / weights, 5) : 0,
            score: byScore.reduce((total, score) => total + score.score, 0),
        }

        return { ...stats, rank: this.rankOf(uid, stats) }
    }

    bestsOf(uid, type) {
        const best = new Map()
        for (const score of this.scores) {
            if (score.uid !== uid) continue
            const current = best.get(score.hash)
            if (!current || compareScores(score, current, type) < 0) best.set(score.hash, score)
        }
        return [...best.values()].sort((a, b) => compareScores(a, b, type))
    }

    rankOf(uid, stats) {
        let rank = 1
        for (const other of this.users.keys()) {
            if (other === uid) continue
            const { pp, score } = this.statsWithoutRank(other)
            if (pp > stats.pp || (pp === stats.pp && score > stats.score)) rank++
        }
        return rank
    }

    statsWithoutRank(uid) {
        const pp = this.bestsOf(uid, 'pp').reduce((total, score, i) => total + score.pp * 0.95 ** i, 0)
        const score = this.bestsOf(uid, 'score').reduce((total, s) => total + s.score, 0)
        return { pp: round(pp, 2), score }
    }
}

/**
 * Orders scores best first: by pp then score for `pp`, by score then pp otherwise, the earliest first when tied.
 */
export function compareScores(a, b, type) {
    const [first, second] = type === 'pp' ? ['pp', 'score'] : ['score', 'pp']
    return (b[first] - a[first]) || (b[second] - a[second]) || (a.id - b.id)
}

export function round(value, digits) {
    const factor = 10 ** digits
    return Math.round(value * factor) / factor
}

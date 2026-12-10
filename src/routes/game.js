import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import express from 'express'
import multer from 'multer'

import { fail, record, sendLines, success } from '../lines.js'
import { fakePerformance, parseScoreData } from '../scores.js'
import { mockScores } from '../mockScores.js'
import { readPublicKey, signPayloads, verifySignature } from '../sign.js'
import { faultsMiddleware } from '../faults.js'

export const GAME_VERSION = '69'

/**
 * The game API (`/api/`), as osu!droid's: see "Game API" in docs/online-api.md.
 */
export function gameRoutes(store, config) {
    const router = express.Router()
    const upload = multer({ dest: join(config.dataDir, 'uploads'), limits: { fileSize: 64 * 1024 * 1024 } })

    router.use(faultsMiddleware(store))

    const avatarUrl = uid => `${config.publicUrl}/user/avatar/${uid}.png`

    // A request's session, and whether its signature holds (only checked with --verify-signatures).
    const authorize = (fields, payload) => {
        const session = store.session(fields.uid ?? fields.userID, fields.ssid)
        if (!session) return { error: 'Invalid session' }
        if (config.verifySignatures && !verifySignature(session.publicKey, payload, fields.sign)) {
            return { error: 'Invalid signature' }
        }
        return { session }
    }

    router.get('/attestation_challenge.php', (req, res) => {
        res.json(store.createChallenge(config.challengeTtlMs))
    })

    router.post('/login.php', (req, res) => {
        const f = req.body ?? {}
        const username = String(f.username ?? '').trim()
        const password = String(f.password ?? '')

        if (!username || !password) return sendLines(res, fail('Username or password is empty'))
        if (/\s/.test(username)) return sendLines(res, fail('Invalid username'))
        if (f.version !== GAME_VERSION) return sendLines(res, fail(`Outdated client, the server expects version ${GAME_VERSION}`))

        // The session key: attested (a certificate chain and a challenge's token) or not (a public key and why).
        let publicKey = null
        let attested = false

        if (f.attestationChain) {
            if (!f.attestationToken || !store.consumeChallenge(f.attestationToken)) {
                return sendLines(res, fail('CHALLENGE_EXPIRED'))
            }
            publicKey = readPublicKey(f)
            attested = true
            if (!publicKey) return sendLines(res, fail('Invalid attestation chain'))
        } else if (f.sessionPublicKey) {
            if (!config.allowFallback) {
                return sendLines(res, fail('This server requires an attested device'))
            }
            publicKey = readPublicKey(f)
            if (!publicKey) return sendLines(res, fail('Invalid session key'))
        } else if (config.verifySignatures) {
            return sendLines(res, fail('Attestation required', 'FALLBACK_ALLOWED'))
        }

        let user = store.userByName(username)
        if (!user) {
            user = store.createUser(username, password)
        } else if (user.passwordMd5 !== password) {
            return sendLines(res, fail('Wrong name or password'))
        }

        const ssid = store.createSession(user.id, publicKey, attested)
        const stats = store.stats(user.id)

        sendLines(res, success(record(user.id, ssid, stats.rank, stats.score, stats.pp, stats.accuracy, user.username, avatarUrl(user.id))))
    })

    router.post('/submit.php', upload.single('replayFile'), (req, res) => {
        const f = req.body ?? {}
        const { session, error } = authorize(f, signPayloads.submit(f))
        if (error) return sendLines(res, fail(error))

        if (!req.file) return sendLines(res, fail('Missing replay'))

        const checksum = createHash('sha256').update(readFileSync(req.file.path)).digest('hex')
        if (checksum !== String(f.replayFileChecksum ?? '').toLowerCase()) {
            return sendLines(res, fail('Invalid replay checksum'))
        }

        const data = parseScoreData(f.data)
        if (!data || !/^[0-9a-f]{32}$/i.test(String(f.hash ?? ''))) {
            return sendLines(res, fail('Invalid record data'))
        }

        const user = store.users.get(session.uid)
        const score = store.addScore({
            ...data,
            uid: user.id,
            username: user.username,
            hash: String(f.hash).toLowerCase(),
            filename: String(f.filename ?? ''),
            difficulty: { cs: Number(f.cs), ar: Number(f.ar), od: Number(f.od), hp: Number(f.hp) },
            pp: fakePerformance(data),
            submittedAt: Date.now(),
        })

        const replayPath = join(config.dataDir, `${score.id}.odr`)
        renameSync(req.file.path, replayPath)
        score.replayPath = replayPath

        const stats = store.stats(user.id)
        if (config.mockScores > 0) store.mockBeatmap(score.hash, () => mockScores(score.hash, config.mockScores))
        const beatmapRank = store.leaderboard(score.hash, 'score').findIndex(s => s.uid === user.id) + 1

        sendLines(res, success(record(stats.rank, stats.score, stats.accuracy, beatmapRank, stats.pp)))
    })

    router.post('/getrank.php', (req, res) => {
        const f = req.body ?? {}
        const { session, error } = authorize(f, signPayloads.getrank(f))
        if (error) return sendLines(res, fail(error))

        const type = f.type === 'pp' ? 'pp' : 'score'
        const hash = String(f.hash ?? '').toLowerCase()
        if (config.mockScores > 0 && /^[0-9a-f]{32}$/.test(hash)) {
            store.mockBeatmap(hash, () => mockScores(hash, config.mockScores))
        }
        const scores = store.leaderboard(hash, type)
        const top = scores.slice(0, 50)
        const line = (score, beatmapRank) => record(score.id, score.username, score.score, score.pp, score.maxCombo, score.mark,
            score.mods, score.accuracy, avatarUrl(score.uid), beatmapRank)

        const records = top.map(score => line(score))

        // The player's best when it's outside the scores listed, with its rank.
        const ownIndex = scores.findIndex(score => score.uid === session.uid)
        if (ownIndex >= top.length) {
            records.push(line(scores[ownIndex], ownIndex + 1))
        }

        sendLines(res, success(...records))
    })

    router.post('/gettop.php', (req, res) => {
        const f = req.body ?? {}
        const { error } = authorize(f, signPayloads.gettop(f))
        if (error) return sendLines(res, fail(error))

        const score = store.scoreById(f.playID)
        if (!score) return sendLines(res, fail('Score not found'))

        sendLines(res, success(record(score.mods, score.score, score.maxCombo, score.mark, score.geki, score.perfect, score.katu,
            score.good, score.bad, score.miss, Boolean(score.replayPath), score.time, score.sliderHeadHits, score.sliderTickHits,
            score.sliderRepeatHits, score.sliderEndHits)))
    })

    router.get('/game/banner.php', (req, res) => {
        res.json(store.banners ?? [{ Url: `${config.publicUrl}/`, ImageLink: `${config.publicUrl}/banners/1.png` }])
    })

    // Replays: upload/<id>.odr for the score leaderboard, bestpp/<id>.odr for the pp one (the same file here).
    const replay = (req, res) => {
        const match = /^(\d+)\.odr$/.exec(req.params.file)
        const score = match && store.scoreById(match[1])
        if (!score?.replayPath || !existsSync(score.replayPath)) return res.status(404).end()
        res.type('application/octet-stream')
        createReadStream(score.replayPath).pipe(res)
    }
    router.get('/upload/:file', replay)
    router.get('/bestpp/:file', replay)

    return router
}

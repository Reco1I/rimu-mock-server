import express from 'express'

/**
 * The mock's own controls, for tests and for trying the game's failure paths:
 *
 * GET    /_mock/state   Users with their statistics, sessions, scores and rooms.
 * POST   /_mock/reset   Forgets everything.
 * POST   /_mock/fault   `{ latencyMs?, fail?: { endpoint, message?, hint?, status?, times? }, expireChallenges?,
 *                          dropSockets?, withholdAcks? }`
 * DELETE /_mock/fault   Clears the faults.
 */
export function adminRoutes(store, sockets) {
    const router = express.Router()

    router.get('/state', (req, res) => {
        res.json({
            users: [...store.users.values()].map(u => ({ id: u.id, username: u.username, ...store.stats(u.id) })),
            sessions: store.sessions.size,
            scores: store.scores.map(({ replayPath, modList, ...score }) => ({ ...score, hasReplay: Boolean(replayPath) })),
            rooms: [...store.rooms.values()].map(room => ({ ...room.toLobbyJson(), host: room.host, roundId: room.roundId })),
            faults: store.faults,
        })
    })

    router.post('/reset', (req, res) => {
        sockets?.dropAll()
        store.reset()
        res.json({ ok: true })
    })

    router.post('/fault', (req, res) => {
        const b = req.body ?? {}
        if (Number.isFinite(b.latencyMs)) store.faults.latencyMs = Math.max(0, b.latencyMs)
        if (b.fail?.endpoint) store.faults.fails.push({ times: 1, ...b.fail })
        if (Number.isInteger(b.withholdAcks)) store.faults.withholdAcks = b.withholdAcks
        if (b.expireChallenges) store.expireChallenges()
        if (b.dropSockets) sockets?.dropAll()
        res.json({ ok: true, faults: store.faults })
    })

    router.delete('/fault', (req, res) => {
        store.faults = { latencyMs: 0, fails: [], withholdAcks: 0 }
        res.json({ ok: true })
    })

    return router
}

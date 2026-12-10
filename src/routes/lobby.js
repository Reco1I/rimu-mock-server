import express from 'express'

import { Room } from '../multi/room.js'
import { API_VERSION, signPayloads, verifySignature } from '../sign.js'

// How long a created room nobody joined is kept.
const UNJOINED_ROOM_MS = 60_000

/**
 * The multiplayer lobby's HTTP endpoints: see "Multiplayer" in docs/online-api.md.
 */
export function lobbyRoutes(store, config) {
    const router = express.Router()

    const refuse = (res, message) => res.status(400).json({ error: message })

    const check = (fields, uid, sessionId, payload) => {
        if (String(fields.version) !== String(API_VERSION)) return 'Outdated client'
        const session = store.session(uid, sessionId)
        if (!session) return 'Invalid session'
        if (config.verifySignatures && !verifySignature(session.publicKey, payload, fields.sign)) return 'Invalid signature'
        return null
    }

    router.get('/getrooms', (req, res) => {
        const q = req.query
        const error = check(q, q.uid, q.sessionId, signPayloads.getrooms(q))
        if (error) return refuse(res, error)

        const query = String(q.query ?? '').trim().toLowerCase()
        const rooms = [...store.rooms.values()]
            .filter(room => !query || room.name.toLowerCase().includes(query)
                || room.players.some(p => p.username.toLowerCase().includes(query)))
            .map(room => room.toLobbyJson())

        res.json(rooms)
    })

    router.post('/createroom', (req, res) => {
        const b = req.body ?? {}
        const password = typeof b.password === 'string' && b.password.trim() ? b.password : null
        const payload = signPayloads.createroom({ ...b, beatmapMd5: b.beatmap?.md5 ?? '', password: password ?? '' })

        const error = check(b, b.hostUid, b.sessionId, payload)
        if (error) return refuse(res, error)

        const name = String(b.name ?? '').trim()
        if (!name) return refuse(res, 'Invalid name')

        const room = new Room({
            id: store.nextRoomId++, name: name.slice(0, 64), password, maxPlayers: b.maxPlayers,
            hostUid: Number(b.hostUid), beatmap: b.beatmap,
        })
        store.rooms.set(room.id, room)

        setTimeout(() => {
            if (store.rooms.get(room.id) === room && room.isEmpty) store.rooms.delete(room.id)
        }, UNJOINED_ROOM_MS).unref()

        res.json({ id: String(room.id) })
    })

    return router
}

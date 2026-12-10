import { Server } from 'socket.io'

import { API_VERSION, signPayloads, verifySignature } from '../sign.js'

/**
 * The rooms' Socket.IO server: a namespace per room (`/<roomId>`), joined with the `auth` of docs/online-api.md, events
 * applied to the room's `Room` and its answers sent to their players. A player whose connection drops stays in the room
 * for `config.graceMs`, so that they can connect again with the room's `multiplayerSessionID`.
 */
export function attachSockets(httpServer, store, config) {
    const io = new Server(httpServer, { cors: { origin: '*' }, serveClient: false })
    const connections = new Map() // roomId → Map(uid → socket)
    const graceTimers = new Map() // `${roomId}:${uid}` → timeout

    const socketsOf = roomId => {
        if (!connections.has(roomId)) connections.set(roomId, new Map())
        return connections.get(roomId)
    }

    const dispatch = (room, events) => {
        const sockets = socketsOf(room.id)
        for (const { to, event, args } of events) {
            const targets = to === 'all' ? [...sockets.values()] : to.map(uid => sockets.get(uid)).filter(Boolean)
            for (const socket of targets) socket.emit(event, ...args)
        }
    }

    const removePlayer = (room, uid) => {
        socketsOf(room.id).delete(uid)
        dispatch(room, room.leave(uid))
        if (room.isEmpty) {
            store.rooms.delete(room.id)
            connections.delete(room.id)
        }
    }

    const rooms = io.of(/^\/\d+$/)

    rooms.use((socket, next) => {
        const room = store.rooms.get(Number(socket.nsp.name.slice(1)))
        const auth = socket.handshake.auth ?? {}
        const uid = Number(auth.uid)
        const password = auth.password ?? null

        if (!room) return next(new Error('Room not found'))
        if (String(auth.version) !== String(API_VERSION)) return next(new Error('Outdated client'))

        const session = store.session(uid, auth.gameSessionID)
        if (!session) return next(new Error('Invalid session'))

        if (config.verifySignatures) {
            const payload = signPayloads.connect({ ...auth, roomId: room.id, password: password ?? '' })
            if (!verifySignature(session.publicKey, payload, auth.sign)) return next(new Error('Invalid signature'))
        }

        if (auth.multiplayerSessionID && auth.multiplayerSessionID !== room.sessionId) {
            return next(new Error('Invalid multiplayer session'))
        }

        const user = store.users.get(uid)
        const result = room.join({ id: uid, username: user.username, rank: store.stats(uid).rank }, password)
        if (result.error) return next(new Error(result.error))

        const lastChatId = auth.lastChatId != null ? Number(auth.lastChatId) : null
        socket.data = { room, uid, lastChatId, joinEvents: result.events }
        next()
    })

    rooms.on('connection', socket => {
        const { room, uid, lastChatId, joinEvents } = socket.data
        const sockets = socketsOf(room.id)

        clearTimeout(graceTimers.get(`${room.id}:${uid}`))
        graceTimers.delete(`${room.id}:${uid}`)

        // A new connection of the same player replaces the old one.
        const previous = sockets.get(uid)
        sockets.set(uid, socket)
        previous?.disconnect(true)

        socket.emit('initialConnection', room.toInitialConnection(uid, lastChatId))
        dispatch(room, joinEvents)

        const apply = result => {
            if (result?.error) socket.emit('error', result.error)
            else dispatch(room, result)
        }

        // Answers an acknowledged event, unless /_mock/fault withholds it.
        const acknowledge = (ack, answer) => {
            if (typeof ack !== 'function') return
            if (store.faults.withholdAcks > 0) {
                store.faults.withholdAcks--
                return
            }
            ack(answer)
        }

        const handlers = {
            beatmapChanged: beatmap => room.setBeatmap(uid, beatmap),
            hostChanged: target => room.setHost(uid, Number(target)),
            playerKicked: target => {
                const kicked = Number(target)
                const result = room.kick(uid, kicked)
                if (!result.error) {
                    const kickedSocket = sockets.get(kicked)
                    sockets.delete(kicked)
                    dispatch(room, result)
                    kickedSocket?.disconnect(true)
                    return []
                }
                return result
            },
            roomModsChanged: mods => room.setRoomMods(uid, mods),
            roomGameplaySettingsChanged: settings => room.setGameplaySettings(uid, settings),
            teamModeChanged: mode => room.setTeamMode(uid, mode),
            winConditionChanged: condition => room.setWinCondition(uid, condition),
            roomNameChanged: name => room.setName(uid, name),
            maxPlayersChanged: max => room.setMaxPlayers(uid, max),
            roomPasswordChanged: password => room.setPassword(uid, password),
            playBeatmap: () => room.playBeatmap(uid),
            playerModsChanged: mods => room.setPlayerMods(uid, mods),
            playerStatusChanged: status => room.setPlayerStatus(uid, status),
            teamChanged: team => room.setTeam(uid, team),
            liveScoreData: score => room.liveScoreData(uid, score),
        }

        for (const [event, handler] of Object.entries(handlers)) {
            socket.on(event, (...args) => {
                if (typeof args.at(-1) === 'function') args.pop()
                apply(handler(...args))
            })
        }

        socket.on('chatMessage', (...args) => {
            const ack = typeof args.at(-1) === 'function' ? args.pop() : null
            const [message, uuid] = args
            const result = room.chatMessage(uid, message, uuid ?? null)
            acknowledge(ack, result.error ? { ok: false, reason: result.error } : { ok: true })
            if (!result.error) dispatch(room, result)
        })

        const roundEvent = handler => (...args) => {
            const ack = typeof args.at(-1) === 'function' ? args.pop() : null
            const { ack: answer, events } = handler(...args)
            acknowledge(ack, answer)
            dispatch(room, events)
        }

        socket.on('beatmapLoadComplete', roundEvent(roundId => room.beatmapLoadComplete(uid, Number(roundId))))
        socket.on('skipRequested', roundEvent(roundId => room.skipRequested(uid, Number(roundId))))
        socket.on('scoreSubmission', roundEvent((score, roundId) => room.scoreSubmission(uid, score, Number(roundId))))

        socket.on('disconnect', reason => {
            if (sockets.get(uid) !== socket) return

            // Leaving on purpose leaves the room now; a lost connection waits for the player to connect again.
            if (reason === 'client namespace disconnect' || reason === 'server namespace disconnect') {
                removePlayer(room, uid)
                return
            }

            sockets.delete(uid)
            const timer = setTimeout(() => {
                graceTimers.delete(`${room.id}:${uid}`)
                if (!sockets.has(uid) && room.player(uid)) removePlayer(room, uid)
            }, config.graceMs)
            timer.unref()
            graceTimers.set(`${room.id}:${uid}`, timer)
        })
    })

    return {
        io,
        /** Closes every room connection as a network failure would. */
        dropAll() {
            for (const sockets of connections.values()) {
                for (const socket of sockets.values()) socket.conn.close()
            }
        },
        close() {
            for (const timer of graceTimers.values()) clearTimeout(timer)
            graceTimers.clear()
            io.close()
        },
    }
}

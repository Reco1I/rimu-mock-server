import { after, before, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { io as connect } from 'socket.io-client'

import { API_VERSION, signPayloads } from '../src/sign.js'
import { assertSameShape, jsonFixture, login, start } from './helpers.js'

const beatmap = { md5: '0123456789abcdef0123456789abcdef', title: 'Title', artist: 'Artist', creator: 'Mapper', version: 'Hard' }

describe('multiplayer', () => {
    let server
    const sockets = []

    before(async () => { server = await start({ verifySignatures: true }) })
    after(() => server.close())
    beforeEach(() => {
        for (const socket of sockets.splice(0)) socket.disconnect()
        server.store.reset()
    })

    const json = async (response) => ({ status: response.status, body: await response.json() })

    async function createRoom(session, extra = {}) {
        const fields = { hostUid: session.uid, name: 'Chill room', maxPlayers: 4, beatmap, sessionId: session.ssid, version: API_VERSION, ...extra }
        const sign = session.key.sign(signPayloads.createroom({ ...fields, beatmapMd5: beatmap.md5, password: extra.password ?? '' }))
        return json(await fetch(`${server.url}/createroom`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...fields, sign }),
        }))
    }

    async function getRooms(session, query) {
        const params = new URLSearchParams({ uid: session.uid, sessionId: session.ssid, version: String(API_VERSION) })
        if (query) params.set('query', query)
        params.set('sign', session.key.sign(signPayloads.getrooms({ query, uid: session.uid, sessionId: session.ssid })))
        return json(await fetch(`${server.url}/getrooms?${params}`))
    }

    /** Connects [session] to [roomId], resolving with the socket and its `initialConnection`, or rejecting with the error. */
    function join(session, roomId, { password, multiplayerSessionID, lastChatId } = {}) {
        const auth = { uid: session.uid, gameSessionID: session.ssid, version: String(API_VERSION) }
        if (multiplayerSessionID) auth.multiplayerSessionID = multiplayerSessionID
        if (password) auth.password = password
        if (lastChatId != null) auth.lastChatId = String(lastChatId)
        auth.sign = session.key.sign(signPayloads.connect({ ...auth, roomId, password: password ?? '' }))

        const socket = connect(`${server.url}/${roomId}`, { auth, transports: ['websocket'], reconnection: false })
        sockets.push(socket)
        return new Promise((resolve, reject) => {
            socket.once('initialConnection', state => resolve({ socket, state }))
            socket.once('connect_error', error => reject(error))
        })
    }

    const next = (socket, event) => new Promise(resolve => socket.once(event, (...args) => resolve(args)))

    it('creates, lists and searches rooms', async () => {
        const alice = await login(server, 'Alice')
        const created = await createRoom(alice)
        assert.equal(created.status, 200)
        assert.match(created.body.id, /^\d+$/)

        const listed = await getRooms(alice)
        assert.equal(listed.body.length, 1)
        assertSameShape(listed.body[0], jsonFixture('multi/getrooms.json')[0])

        assert.equal((await getRooms(alice, 'chill')).body.length, 1)
        assert.equal((await getRooms(alice, 'other')).body.length, 0)
        assert.equal((await getRooms({ ...alice, key: (await login(server, 'Mallory')).key })).status, 400)
    })

    it('refuses connections it should', async () => {
        const alice = await login(server, 'Alice')
        const { body } = await createRoom(alice, { password: 'pw' })

        await assert.rejects(join(alice, body.id), /Wrong password/)
        await assert.rejects(join(alice, 999), /Room not found/)
        await assert.rejects(join({ ...alice, ssid: 'nope' }, body.id, { password: 'pw' }), /Invalid session/)
        await assert.rejects(join(alice, body.id, { password: 'pw', multiplayerSessionID: 'nope' }), /Invalid multiplayer session/)
        const { state } = await join(alice, body.id, { password: 'pw' })
        assertSameShape(state, jsonFixture('multi/initial_connection.json'))
    })

    it('plays a round from start to results, acknowledging what it should', async () => {
        const alice = await login(server, 'Alice')
        const bob = await login(server, 'Bob')
        const { body } = await createRoom(alice)

        const a = await join(alice, body.id)
        const joined = next(a.socket, 'playerJoined')
        const b = await join(bob, body.id)
        assertSameShape((await joined)[0], jsonFixture('multi/player.json'))
        assert.equal(b.state.players.filter(Boolean).length, 2)

        b.socket.emit('playerStatusChanged', 'Ready')
        await next(a.socket, 'playerStatusChanged')

        const playing = next(b.socket, 'playBeatmap')
        a.socket.emit('playBeatmap')
        const [roundId] = await playing
        assert.equal(roundId, 1)

        const loaded = next(a.socket, 'allPlayersBeatmapLoadComplete')
        assert.deepEqual(await a.socket.emitWithAck('beatmapLoadComplete', roundId), jsonFixture('multi/ack_ok.json'))
        assertSameShape(await b.socket.emitWithAck('beatmapLoadComplete', roundId), jsonFixture('multi/ack_ok.json'))
        await loaded

        const rejected = await a.socket.emitWithAck('skipRequested', 5)
        assertSameShape(rejected, jsonFixture('multi/ack_rejected.json'))

        const live = next(a.socket, 'liveScoreData')
        b.socket.emit('liveScoreData', { accuracy: 0.98, score: 5000, combo: 20, isAlive: true })
        assertSameShape((await live)[0], jsonFixture('multi/live_scores.json'))

        const score = jsonFixture('multi/score_submission.json')
        const results = next(b.socket, 'allPlayersScoreSubmitted')
        await a.socket.emitWithAck('scoreSubmission', { ...score, username: 'Alice' }, roundId)
        await b.socket.emitWithAck('scoreSubmission', { ...score, username: 'Bob', score: 1 }, roundId)
        const [scores, resultsRound] = await results
        assert.equal(resultsRound, roundId)
        assert.deepEqual(scores.map(s => s.username), ['Alice', 'Bob'])

        const chat = next(b.socket, 'chatMessage')
        assert.deepEqual(await a.socket.emitWithAck('chatMessage', 'gg', 'a-uuid'), { ok: true })
        const [from, message, id] = await chat
        assert.deepEqual([from, message, typeof id], [alice.uid, 'gg', 'number'])
    })

    it('keeps a dropped player in the room for them to recover', async () => {
        const alice = await login(server, 'Alice')
        const bob = await login(server, 'Bob')
        const { body } = await createRoom(alice)

        const a = await join(alice, body.id)
        const b = await join(bob, body.id)
        const roomSession = b.state.sessionId
        const lastChatId = b.state.latestChatId

        b.socket.emit('playerStatusChanged', 'Ready')
        await next(a.socket, 'playerStatusChanged')
        const playing = next(b.socket, 'playBeatmap')
        a.socket.emit('playBeatmap')
        await playing
        await b.socket.emitWithAck('beatmapLoadComplete', 1)

        // The connection drops, a message is sent meanwhile, and the acknowledgement of the next event is lost.
        const dropped = next(b.socket, 'disconnect')
        await fetch(`${server.url}/_mock/fault`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"dropSockets":true}' })
        await dropped
        sockets.splice(sockets.indexOf(a.socket), 1)

        const again = await join(bob, body.id, { multiplayerSessionID: roomSession, lastChatId })
        assert.equal(again.state.roundId, 1)
        assert.equal(again.state.round.loadReceived, true)
        assert.equal(server.store.rooms.get(Number(body.id)).players.length, 2)

        // Alice reconnects too, and the room carries on.
        const a2 = await join(alice, body.id, { multiplayerSessionID: roomSession })
        const loaded = next(again.socket, 'allPlayersBeatmapLoadComplete')
        await a2.socket.emitWithAck('beatmapLoadComplete', 1)
        await loaded
    })

    it('lets a player go once their grace period is over', async () => {
        const alice = await login(server, 'Alice')
        const bob = await login(server, 'Bob')
        const { body } = await createRoom(alice)
        const a = await join(alice, body.id)
        const b = await join(bob, body.id)

        const left = next(a.socket, 'playerLeft')
        b.socket.io.engine.close()
        assert.deepEqual(await left, [bob.uid])

        // Leaving on purpose takes no grace period, and the empty room goes away.
        a.socket.disconnect()
        await new Promise(resolve => setTimeout(resolve, 50))
        assert.equal(server.store.rooms.size, 0)
    })
})

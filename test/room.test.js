import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { Room } from '../src/multi/room.js'
import { assertSameShape, jsonFixture } from './helpers.js'

const alice = { id: 1, username: 'Alice', rank: 3 }
const bob = { id: 2, username: 'Bob', rank: 7 }
const carol = { id: 3, username: 'Carol', rank: 9 }
const beatmap = { md5: '0123456789abcdef0123456789abcdef', title: 'Title', artist: 'Artist', creator: 'Mapper', version: 'Hard', beatmapSetId: 123456 }

const names = events => events.map(e => e.event)

function roomWith(...users) {
    const room = new Room({ id: 77, name: 'Chill room', maxPlayers: 4, hostUid: users[0].id, beatmap })
    for (const user of users) room.join(user)
    return room
}

function play(room) {
    for (const player of room.players) if (player.id !== room.host) room.setPlayerStatus(player.id, 'Ready')
    return room.playBeatmap(room.host)
}

describe('a room', () => {
    it('has the wire forms of the fixtures', () => {
        const room = roomWith(alice, bob)
        assertSameShape(room.toLobbyJson(), jsonFixture('multi/getrooms.json')[0])
        const state = room.toInitialConnection(alice.id)
        const expected = jsonFixture('multi/initial_connection.json')
        assertSameShape(state, expected)
        assert.equal(state.players.length, 4)
        assert.equal(state.players[2], null)
        assert.equal(state.beatmap.beatmapSetId, '123456')
        assertSameShape(Room.playerJson(room.player(bob.id)), jsonFixture('multi/player.json'))
    })

    it('tells the others who joins, and refuses a full room or a wrong password', () => {
        const room = new Room({ id: 1, name: 'Locked', password: 'pw', maxPlayers: 2, hostUid: 1 })
        assert.equal(room.join(alice).error, 'Wrong password')
        const joined = room.join(alice, 'pw')
        assert.deepEqual(names(joined.events), ['playerJoined', 'chatMessage'])
        assert.deepEqual(joined.events[0].to, [])
        room.join(bob, 'pw')
        assert.equal(room.join(carol, 'pw').error, 'Room is full')
        assert.equal(room.join(alice, 'pw').reconnected, true)
    })

    it('passes the host on when the host leaves, and empties', () => {
        const room = roomWith(alice, bob)
        const events = room.leave(alice.id)
        assert.deepEqual(names(events), ['playerLeft', 'hostChanged', 'chatMessage'])
        assert.equal(room.host, bob.id)
        room.leave(bob.id)
        assert.equal(room.isEmpty, true)
    })

    it('lets only the host change the room', () => {
        const room = roomWith(alice, bob)
        assert.equal(room.setName(bob.id, 'Mine').error, 'Only the host can do that')
        assert.deepEqual(names(room.setName(alice.id, 'Renamed')), ['roomNameChanged'])
        assert.deepEqual(names(room.setWinCondition(alice.id, 'Accuracy')), ['winConditionChanged'])
        assert.equal(room.setWinCondition(alice.id, 'Nope').error, 'Invalid win condition')
        assert.deepEqual(room.setMaxPlayers(alice.id, 6)[0].args, ['6'])
        assert.equal(room.setMaxPlayers(alice.id, 1).error, 'Invalid max players')
        assert.deepEqual(names(room.setTeamMode(alice.id, 'TeamVS')), ['teamModeChanged', 'teamChanged', 'teamChanged'])
        assert.deepEqual(room.players.map(p => p.team), ['Red', 'Blue'])
        assert.deepEqual(names(room.kick(alice.id, bob.id)), ['playerKicked', 'playerLeft', 'chatMessage'])
    })

    it('makes everyone not ready when the beatmap changes', () => {
        const room = roomWith(alice, bob)
        room.setPlayerStatus(bob.id, 'Ready')
        const none = room.setBeatmap(alice.id, null)
        assert.deepEqual(names(none), ['beatmapChanged', 'roomStatusChanged', 'playerStatusChanged'])
        assert.equal(room.status, 'ChangingBeatmap')
        assert.equal(room.playBeatmap(alice.id).error, 'No beatmap selected')
        assert.deepEqual(names(room.setBeatmap(alice.id, beatmap)), ['beatmapChanged', 'roomStatusChanged'])
    })

    it('plays a round with the ready players', () => {
        const room = roomWith(alice, bob, carol)
        room.setPlayerStatus(bob.id, 'Ready')

        const started = room.playBeatmap(alice.id)
        assert.ok(names(started).includes('playBeatmap'))
        const playBeatmap = started.find(e => e.event === 'playBeatmap')
        assert.deepEqual(playBeatmap.to.sort(), [alice.id, bob.id])
        assert.deepEqual(playBeatmap.args, [1])
        assert.equal(room.status, 'Playing')
        assert.equal(room.player(carol.id).status, 'NotReady')

        assert.deepEqual(room.beatmapLoadComplete(alice.id, 1), { ack: { ok: true }, events: [] })
        assert.equal(room.beatmapLoadComplete(carol.id, 1).ack.ok, false)
        assert.equal(room.beatmapLoadComplete(bob.id, 0).ack.reason, 'Round 0 is over')
        assert.deepEqual(names(room.beatmapLoadComplete(bob.id, 1).events), ['allPlayersBeatmapLoadComplete'])

        room.skipRequested(alice.id, 1)
        assert.deepEqual(names(room.skipRequested(bob.id, 1).events), ['allPlayersSkipRequested'])

        const live = room.liveScoreData(bob.id, { score: 500, combo: 10, accuracy: 0.9, isAlive: true })
        room.liveScoreData(alice.id, { score: 900, combo: 12, accuracy: 0.8, isAlive: true })
        assertSameShape(live[0].args[0], jsonFixture('multi/live_scores.json'))

        const score = jsonFixture('multi/score_submission.json')
        room.scoreSubmission(alice.id, { ...score, username: 'Alice', score: 100 }, 1)
        const ended = room.scoreSubmission(bob.id, { ...score, username: 'Bob', score: 200 }, 1)
        const results = ended.events.find(e => e.event === 'allPlayersScoreSubmitted')
        assert.deepEqual(results.args[0].map(s => s.username), ['Bob', 'Alice'])
        assert.equal(results.args[1], 1)
        assertSameShape(results.args[0], jsonFixture('multi/final_scores.json'))
        assert.equal(room.status, 'Idle')
        assert.ok(room.players.every(p => p.status === 'NotReady'))
        assert.deepEqual(room.lastResults.roundId, 1)
    })

    it('ends a round when a player who did not submit leaves', () => {
        const room = roomWith(alice, bob)
        play(room)
        room.scoreSubmission(alice.id, { score: 1 }, 1)
        assert.ok(names(room.leave(bob.id)).includes('allPlayersScoreSubmitted'))
    })

    it('ranks by the win condition', () => {
        const room = roomWith(alice, bob)
        room.setWinCondition(alice.id, 'Accuracy')
        play(room)
        room.scoreSubmission(alice.id, { username: 'Alice', score: 900, accuracy: 0.9 }, 1)
        const ended = room.scoreSubmission(bob.id, { username: 'Bob', score: 100, accuracy: 0.99 }, 1)
        assert.deepEqual(ended.events[0].args[0].map(s => s.username), ['Bob', 'Alice'])
    })

    it('numbers its chat, drops repeated messages, and recovers what a player missed', () => {
        const room = roomWith(alice, bob)
        const latest = room.nextChatId - 1
        const sent = room.chatMessage(bob.id, 'hello', 'uuid-1')
        assert.deepEqual(sent[0].args, ['2', 'hello', latest + 1])
        assert.deepEqual(room.chatMessage(bob.id, 'hello', 'uuid-1'), [])

        play(room)
        room.beatmapLoadComplete(bob.id, 1)
        const state = room.toInitialConnection(bob.id, latest)
        assert.deepEqual(state.recentChat, [{ id: latest + 1, uid: '2', message: 'hello' }])
        assert.equal(state.latestChatId, latest + 1)
        assert.equal(state.roundId, 1)
        assert.deepEqual(state.round, { allLoaded: false, allSkipped: false, loadReceived: true, skipReceived: false, scoreReceived: false })
    })
})

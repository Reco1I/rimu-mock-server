import { after, before, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { mockScores } from '../src/mockScores.js'
import { parseScoreData } from '../src/scores.js'
import { signPayloads } from '../src/sign.js'
import {
    assertSameShape, fixture, jsonFixture, lines, login, md5, newKey, post, sha256, start, tokenKinds,
} from './helpers.js'

const HASH = '0123456789abcdef0123456789abcdef'
const scoreData = (score, combo, accuracy, name = 'Tester') =>
    `[{"acronym":"HD"}] ${score} ${combo} S 100 200 3 4 1 0 50 40 2 49 ${accuracy} 1765280000000 0 ${name}`

async function submit(server, session, data, { hash = HASH, replay = Buffer.from(`replay of ${data}`), checksum } = {}) {
    const fields = {
        userID: session.uid, ssid: session.ssid, filename: 'Artist - Title (Mapper) [Hard]', hash, data, version: '69',
        cs: '4', ar: '9', od: '8', hp: '6', replayFileChecksum: checksum ?? sha256(replay),
    }
    const form = new FormData()
    for (const [name, value] of Object.entries(fields)) form.append(name, value)
    form.append('sign', session.key.sign(signPayloads.submit(fields)))
    form.append('replayFile', new Blob([replay], { type: 'application/octet-stream' }), 'play.odr')
    return (await fetch(`${server.url}/api/submit.php`, { method: 'POST', body: form })).text()
}

const signed = (session, payload, fields) => ({ ...fields, sign: session.key.sign(payload) })

describe('the contract', () => {
    it('builds the sign payloads of the fixtures', () => {
        for (const [name, { values, payload }] of Object.entries(jsonFixture('sign_payloads.json'))) {
            assert.equal(signPayloads[name](values), payload, name)
        }
    })

    it('reads the score data of the fixture', () => {
        const score = parseScoreData(fixture('score_data.txt'))
        assert.equal(score.score, 12345678)
        assert.equal(score.mark, 'SH')
        assert.equal(score.sliderEndHits, 406)
        assert.equal(score.playerName, 'Rhythm Cat')
        assert.equal(score.modList.length, 2)
    })

    it('refuses score data that is not one', () => {
        assert.equal(parseScoreData('[] 1 2 S'), null)
        assert.equal(parseScoreData(scoreData(1, 2, 1.5)), null)
        assert.equal(parseScoreData(scoreData(1, 2, 0.5).replace('[{"acronym":"HD"}]', 'HD')), null)
    })
})

describe('mock scores', () => {
    let server
    before(async () => { server = await start({ mockScores: 30 }) })
    after(() => server.close())
    beforeEach(() => server.store.reset())

    const getrank = (session, hash, type = 'score') => post(`${server.url}/api/getrank.php`,
        signed(session, signPayloads.getrank({ ...session, hash }), { hash, uid: session.uid, ssid: session.ssid, type }))

    it('makes consistent scores, the same for a beatmap', () => {
        const scores = mockScores(HASH, 30)
        assert.equal(scores.length, 30)
        assert.deepEqual(scores.map(s => s.score), mockScores(HASH, 30).map(s => s.score))
        for (const s of scores) {
            const objects = s.perfect + s.good + s.bad + s.miss
            assert.ok(Math.abs(s.accuracy - (300 * s.perfect + 100 * s.good + 50 * s.bad) / (300 * objects)) < 1e-4)
            assert.ok(s.accuracy > 0 && s.accuracy <= 1 && s.pp > 0 && s.score > 0)
            assert.match(s.mark, /^(XH|X|SH|S|A|B|C|D)$/)
        }
    })

    it('fills any beatmap\'s leaderboard, and details each score', async () => {
        const session = await login(server)
        const ranking = lines(await getrank(session, HASH))
        assert.equal(ranking[0], 'SUCCESS')
        assert.equal(ranking.length, 1 + 30)
        assert.deepEqual(tokenKinds(ranking[1]), tokenKinds(lines(fixture('getrank_success.txt'))[1]))
        const scores = ranking.slice(1).map(line => Number(line.split(' ')[2]))
        assert.deepEqual(scores, [...scores].sort((a, b) => b - a))
        assert.deepEqual(lines(await getrank(session, HASH)), ranking)

        for (const line of ranking.slice(1)) {
            const playID = line.split(' ')[0]
            const top = lines(await post(`${server.url}/api/gettop.php`,
                signed(session, signPayloads.gettop({ ...session, playID }), { playID, uid: session.uid, ssid: session.ssid, type: 'score' })))
            assert.equal(top[0], 'SUCCESS')
            assert.deepEqual(tokenKinds(top[1]), tokenKinds(lines(fixture('gettop_success.txt'))[1]))
            assert.equal(top[1].split(' ')[1], line.split(' ')[2])
        }

        assert.equal(lines(await getrank(session, 'f'.repeat(32), 'pp')).length, 1 + 30)
    })

    it('ranks a submission among them', async () => {
        const session = await login(server)
        const submitted = lines(await submit(server, session, scoreData(999999999, 5000, 1)))
        assert.equal(submitted[0], 'SUCCESS', submitted.join('\n'))
        assert.equal(submitted[1].split(' ')[3], '1')
        assert.equal(lines(await getrank(session, HASH)).length, 1 + 31)
        assert.equal(server.store.stats(Number(session.uid)).rank, 1)
    })
})

describe('the game API', () => {
    let server
    before(async () => { server = await start({ verifySignatures: true }) })
    after(() => server.close())
    beforeEach(() => server.store.reset())

    it('gives attestation challenges', async () => {
        const challenge = await (await fetch(`${server.url}/api/attestation_challenge.php`)).json()
        assertSameShape(challenge, jsonFixture('attestation_challenge.json'))
        assert.equal(Buffer.from(challenge.challenge, 'base64').length, 32)
    })

    it('logs in as the fixture shows, registering new players', async () => {
        const { record } = await login(server)
        const withoutSession = kinds => kinds.filter((_, i) => i !== 1)
        assert.deepEqual(withoutSession(tokenKinds(record)), withoutSession(tokenKinds(lines(fixture('login_success.txt'))[1])))
        assert.equal(record.split(' ').length, 8)
        assert.equal(server.store.users.size, 1)
    })

    it('refuses a wrong password, an old client and an expired challenge', async () => {
        await login(server, 'Tester', 'secret')
        const base = { username: 'Tester', password: md5('wrongtaikotaiko'), version: '69', sessionPublicKey: newKey().pem, attestationError: 'x' }

        assert.deepEqual(lines(await post(`${server.url}/api/login.php`, base)), ['FAIL', 'Wrong name or password'])
        assert.equal(lines(await post(`${server.url}/api/login.php`, { ...base, version: '65' }))[0], 'FAIL')

        const expired = lines(await post(`${server.url}/api/login.php`, {
            ...base, password: md5('secrettaikotaiko'), sessionPublicKey: '', attestationError: '',
            attestationChain: '-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----', attestationToken: 'unknown',
        }))
        assert.deepEqual(expired, lines(fixture('login_fail_challenge_expired.txt')))
    })

    it('asks for a fallback key from a login without one when verifying signatures', async () => {
        const answer = lines(await post(`${server.url}/api/login.php`, { username: 'A', password: md5('ptaikotaiko'), version: '69' }))
        assert.equal(answer.length, 3)
        assert.equal(answer[2], 'FALLBACK_ALLOWED')
    })

    it('submits a score, lists it, details it and serves its replay', async () => {
        const session = await login(server)
        const replay = Buffer.from('a replay, byte for byte \u0000ÿ')

        const submitted = lines(await submit(server, session, scoreData(1000000, 500, 0.97), { replay }))
        assert.equal(submitted[0], 'SUCCESS', submitted.join('\n'))
        assert.deepEqual(tokenKinds(submitted[1]).length, tokenKinds(lines(fixture('submit_success.txt'))[1]).length)
        const [rank, , , beatmapRank] = submitted[1].split(' ')
        assert.equal(rank, '1')
        assert.equal(beatmapRank, '1')

        const ranking = lines(await post(`${server.url}/api/getrank.php`,
            signed(session, signPayloads.getrank({ ...session, hash: HASH }), { hash: HASH, uid: session.uid, ssid: session.ssid, type: 'pp' })))
        assert.equal(ranking[0], 'SUCCESS')
        assert.equal(ranking.length, 2)
        assert.deepEqual(tokenKinds(ranking[1]), tokenKinds(lines(fixture('getrank_success.txt'))[1]))

        const scoreId = ranking[1].split(' ')[0]
        const top = lines(await post(`${server.url}/api/gettop.php`,
            signed(session, signPayloads.gettop({ ...session, playID: scoreId }), { playID: scoreId, uid: session.uid, ssid: session.ssid, type: 'pp' })))
        assert.deepEqual(tokenKinds(top[1]), tokenKinds(lines(fixture('gettop_success.txt'))[1]))
        assert.equal(top[1].split(' ')[10], '1')

        for (const folder of ['upload', 'bestpp']) {
            const downloaded = Buffer.from(await (await fetch(`${server.url}/api/${folder}/${scoreId}.odr`)).arrayBuffer())
            assert.deepEqual(downloaded, replay)
        }
    })

    it('lists a personal best outside the top with its rank', async () => {
        const players = []
        for (let i = 0; i < 52; i++) {
            const session = await login(server, `Player${i}`)
            players.push(session)
            assert.equal(lines(await submit(server, session, scoreData(2000000 - i * 1000, 600, 0.98, `Player${i}`)))[0], 'SUCCESS')
        }

        const last = players.at(-1)
        const ranking = lines(await post(`${server.url}/api/getrank.php`,
            signed(last, signPayloads.getrank({ ...last, hash: HASH }), { hash: HASH, uid: last.uid, ssid: last.ssid, type: 'score' })))
        assert.equal(ranking.length, 1 + 50 + 1)
        const own = ranking.at(-1).split(' ')
        assert.equal(own.length, 10)
        assert.equal(own[1], 'Player51')
        assert.equal(own[9], '52')
    })

    it('answers an empty leaderboard as the fixture', async () => {
        const session = await login(server)
        const ranking = await post(`${server.url}/api/getrank.php`,
            signed(session, signPayloads.getrank({ ...session, hash: HASH }), { hash: HASH, uid: session.uid, ssid: session.ssid, type: 'pp' }))
        assert.equal(ranking, fixture('getrank_empty.txt'))
    })

    it('refuses bad signatures, sessions, checksums and records', async () => {
        const session = await login(server)
        const other = { ...session, key: newKey() }

        assert.deepEqual(lines(await submit(server, other, scoreData(1, 1, 0.5))), ['FAIL', 'Invalid signature'])
        assert.deepEqual(lines(await submit(server, { ...session, ssid: 'nope' }, scoreData(1, 1, 0.5))), ['FAIL', 'Invalid session'])
        assert.deepEqual(lines(await submit(server, session, scoreData(1, 1, 0.5), { checksum: '00' })), ['FAIL', 'Invalid replay checksum'])
        assert.deepEqual(lines(await submit(server, session, '[] 1 2 S')), ['FAIL', 'Invalid record data'])
        assert.equal(server.store.scores.length, 0)
    })

    it('answers the faults it is given', async () => {
        await fetch(`${server.url}/_mock/fault`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ fail: { endpoint: 'login.php', message: 'Server is busy', hint: 'RETRY after=5' } }),
        })
        const answer = await post(`${server.url}/api/login.php`, { username: 'A', password: md5('ptaikotaiko'), version: '69' })
        assert.equal(answer, fixture('login_fail_retry.txt'))

        // Only once.
        await login(server)
    })

    it('serves banners and images', async () => {
        assertSameShape(await (await fetch(`${server.url}/api/game/banner.php`)).json(), jsonFixture('banners.json'))

        const session = await login(server)
        const avatar = await fetch(`${server.url}/user/avatar/${session.uid}.png`)
        // A PNG, as its address says: the desktop client decodes with stb_image, which can't read WebP.
        assert.equal(avatar.headers.get('content-type'), 'image/png')
        const png = Buffer.from(await avatar.arrayBuffer())
        assert.equal(png.subarray(1, 4).toString('ascii'), 'PNG')

        const cached = await fetch(`${server.url}/user/avatar/${session.uid}.png`, {
            headers: { 'If-Modified-Since': avatar.headers.get('last-modified') },
        })
        assert.equal(cached.status, 304)

        const profile = await (await fetch(`${server.url}/game/profile.php?uid=${session.uid}`)).text()
        assert.match(profile, /Tester/)
    })
})

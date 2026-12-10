import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

import { parseConfig } from '../src/config.js'
import { startServer } from '../src/server.js'

export const fixture = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
export const jsonFixture = name => JSON.parse(fixture(name))

export function start(options = {}) {
    return startServer({ ...parseConfig([]), port: 0, host: '127.0.0.1', quiet: true, graceMs: 300, ...options })
}

/** A software session key, as the game makes on desktop. */
export function newKey() {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    return {
        pem: publicKey.export({ type: 'spki', format: 'pem' }),
        sign: payload => sign('sha256', Buffer.from(payload), { key: privateKey, dsaEncoding: 'der' }).toString('base64'),
    }
}

export const md5 = text => createHash('md5').update(text).digest('hex')
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export async function post(url, fields) {
    const response = await fetch(url, { method: 'POST', body: new URLSearchParams(fields) })
    return response.text()
}

/** The lines of a response, its last line break left out. */
export const lines = text => text.replace(/\r?\n$/, '').split(/\r?\n/)

/** Logs in [username] with a fallback key. */
export async function login(server, username = 'Tester', password = 'secret', key = newKey()) {
    const text = await post(`${server.url}/api/login.php`, {
        username, password: md5(password + 'taikotaiko'), version: '69',
        deviceManufacturer: 'Desktop', deviceModel: 'Linux', androidSdk: '0', attestationAttempt: '1',
        attestationError: 'desktop: no hardware keystore', sessionPublicKey: key.pem,
    })
    const [status, record] = lines(text)
    assert.equal(status, 'SUCCESS', text)
    const [uid, ssid] = record.split(' ')
    return { uid, ssid, key, record }
}

/** What kind of token each field of a record is, to compare a response with a fixture. */
export function tokenKinds(line) {
    return line.trim().split(/\s+/).map(token =>
        /^-?\d+(\.\d+)?(E-?\d+)?$/i.test(token) ? 'number'
                : /^\[.*\]$/.test(token) ? 'mods'
                    : /^https?:\/\//.test(token) ? 'url'
                        : 'text')
}

// The keys docs/online-api.md marks optional.
const OPTIONAL_KEYS = new Set(['beatmapSetId', 'md5', 'beatmap', 'round', 'lastResults', 'password'])

/** Asserts that [actual] has the shape of [expected]: the same keys, with values of the same types, recursively. */
export function assertSameShape(actual, expected, path = '$') {
    if (expected === null || actual === null) return
    if (Array.isArray(expected)) {
        assert.ok(Array.isArray(actual), `${path} is an array`)
        if (expected.length > 0) actual.forEach((item, i) => assertSameShape(item, expected[0], `${path}[${i}]`))
        return
    }
    if (typeof expected === 'object') {
        assert.equal(typeof actual, 'object', `${path} is an object`)
        const required = Object.keys(expected).filter(key => !OPTIONAL_KEYS.has(key)).sort()
        const keys = Object.keys(actual).sort()
        assert.deepEqual(keys.filter(key => !OPTIONAL_KEYS.has(key)), required, `${path} has the keys`)
        for (const key of keys) {
            assert.ok(key in expected, `${path}.${key} is expected`)
            assertSameShape(actual[key], expected[key], `${path}.${key}`)
        }
        return
    }
    assert.equal(typeof actual, typeof expected, `${path} is a ${typeof expected}`)
}

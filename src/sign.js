import { X509Certificate, createPublicKey, verify } from 'node:crypto'

export const API_VERSION = 10

// The sign payloads: the values a request signs, joined with '|', an absent one as the empty string.
// See "Signatures" in docs/online-api.md.

const join = (...values) => values.map(value => value ?? '').join('|')

export const signPayloads = {
    submit: f => join(f.userID, f.ssid, f.filename, f.hash, f.data, f.version, f.cs, f.ar, f.od, f.hp, f.replayFileChecksum),
    getrank: f => join(f.uid, f.ssid, f.hash),
    gettop: f => join(f.uid, f.ssid, f.playID),
    getrooms: f => join(f.query, f.uid, f.sessionId, API_VERSION, 'getrooms'),
    createroom: f => join(f.hostUid, f.name, f.maxPlayers, f.beatmapMd5, f.password, f.sessionId, API_VERSION, 'createroom'),
    connect: f => join(f.roomId, f.uid, f.gameSessionID, f.multiplayerSessionID, f.password, API_VERSION, 'connect'),
}

/**
 * The public key of a login: the leaf certificate's of an attestation chain (PEM certificates, the leaf first), or the PEM
 * public key of an unattested one. Returns null when it can't be read.
 */
export function readPublicKey({ attestationChain, sessionPublicKey }) {
    try {
        if (attestationChain) {
            const leaf = attestationChain.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)
            return leaf ? new X509Certificate(leaf[0]).publicKey : null
        }
        if (sessionPublicKey) {
            return createPublicKey(sessionPublicKey)
        }
    } catch {
        // Unreadable, as a missing one.
    }
    return null
}

/**
 * Whether [signature] (base64, DER-encoded SHA256withECDSA) signs [payload] with [publicKey].
 */
export function verifySignature(publicKey, payload, signature) {
    if (!publicKey || typeof signature !== 'string' || signature.length === 0) {
        return false
    }
    try {
        return verify('sha256', Buffer.from(payload, 'utf8'), { key: publicKey, dsaEncoding: 'der' }, Buffer.from(signature, 'base64'))
    } catch {
        return false
    }
}

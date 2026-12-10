import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The server's options, from the command line:
 *
 * --port <n>              The port (3000; 0 for any free one).
 * --host <address>        The address to listen on (0.0.0.0, so that devices on the network reach it).
 * --public-url <url>      The address clients reach it at, written in the URLs it answers (http://localhost:<port>).
 *                         An Android emulator reaches the host at http://10.0.2.2:<port>.
 * --seed <file.json>      Users and banners to start with (see README.md).
 * --verify-signatures     Checks the requests' signatures against the session's key.
 * --no-fallback           Refuses logins without an attested key.
 * --challenge-ttl <s>     How long an attestation challenge lasts (300).
 * --grace <s>             How long a player whose connection dropped stays in their room (15).
 * --data <dir>            Where replays are kept (a temporary folder).
 * --mock-scores <n>       Gives every beatmap n made-up scores by made-up players (0: none).
 * --quiet                 No request log.
 */
export function parseConfig(argv = process.argv.slice(2)) {
    const config = {
        port: 3000,
        host: '0.0.0.0',
        publicUrl: null,
        seed: null,
        verifySignatures: false,
        allowFallback: true,
        challengeTtlMs: 300_000,
        graceMs: 15_000,
        dataDir: null,
        mockScores: 0,
        quiet: false,
    }

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        const value = () => {
            const v = argv[++i]
            if (v === undefined) throw new Error(`${arg} needs a value`)
            return v
        }

        switch (arg) {
            case '--port': config.port = Number(value()); break
            case '--host': config.host = value(); break
            case '--public-url': config.publicUrl = value(); break
            case '--seed': config.seed = value(); break
            case '--verify-signatures': config.verifySignatures = true; break
            case '--no-fallback': config.allowFallback = false; break
            case '--challenge-ttl': config.challengeTtlMs = Number(value()) * 1000; break
            case '--grace': config.graceMs = Number(value()) * 1000; break
            case '--data': config.dataDir = value(); break
            case '--mock-scores': config.mockScores = Math.max(0, Math.floor(Number(value()))) || 0; break
            case '--quiet': config.quiet = true; break
            default: throw new Error(`Unknown option ${arg}`)
        }
    }

    return config
}

/**
 * Fills what [config] leaves out once the port is known.
 */
export function resolveConfig(config, port) {
    const publicUrl = (config.publicUrl ?? `http://localhost:${port}`).replace(/\/+$/, '')
    return {
        ...config,
        publicUrl,
        dataDir: config.dataDir ?? mkdtempSync(join(tmpdir(), 'rimu-mock-')),
    }
}

#!/usr/bin/env node
import { parseConfig } from './config.js'
import { startServer } from './server.js'

let options
try {
    options = parseConfig()
} catch (e) {
    console.error(e.message)
    process.exit(2)
}

const { url, config } = await startServer(options)

console.log(`rimu! mock server listening on ${config.host}:${new URL(url).port}`)
console.log(`  Game API     ${url}/api/`)
console.log(`  Multiplayer  ${url}`)
console.log(`  State        ${url}/_mock/state`)
console.log(`  Replays in   ${config.dataDir}`)
if (config.mockScores > 0) console.log(`  Every beatmap gets ${config.mockScores} mock scores.`)
if (config.verifySignatures) console.log('  Signatures are verified.')

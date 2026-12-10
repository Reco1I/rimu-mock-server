import { createHash } from 'node:crypto'

import { fakePerformance } from './scores.js'
import { round } from './store.js'

/** The made-up players the mock scores are set by, with uids well above the registered players'. */
const NAMES = [
    'Aoba', 'Kiriya', 'Mochi_Beat', 'NoteSlinger', 'Pastel', 'Quasar', 'rhythm_fox', 'Sakuya', 'Tamago', 'Umbra',
    'Velvet', 'Wisteria', 'Yuzu', 'Zephyr', 'Akari', 'Blink', 'Cinder', 'Daybreak', 'Echo_7', 'Fennel', 'Glimmer',
    'Hikari', 'Ion', 'Jubilee', 'Koi', 'Lumen', 'Marble', 'Nimbus', 'Orbit', 'Pixel_Tap', 'Quill', 'Ripple', 'Sora',
    'Tempo', 'Uzume', 'Vapor', 'Whisk', 'Xeno', 'Yarrow', 'Zinnia', 'Amber', 'Basil', 'Comet', 'Drift', 'Ember', 'Flux',
    'Gale', 'Haze', 'Indigo', 'Jade', 'Kestrel', 'Lark', 'Mist', 'Nova', 'Onyx', 'Pebble', 'Quartz', 'Rune', 'Slate',
    'Tide', 'Unagi', 'Vesper', 'Willow', 'Yuki', 'Zest', 'Alder', 'Bramble', 'Coral', 'Dusk', 'Elm',
]
export const MOCK_UID_BASE = 900_000

const MOD_SETS = [
    [], [], [], [], [{ acronym: 'HD' }], [{ acronym: 'HD' }], [{ acronym: 'HR' }], [{ acronym: 'HD' }, { acronym: 'HR' }],
    [{ acronym: 'DT', settings: { rateMultiplier: 1.5 } }], [{ acronym: 'HD' }, { acronym: 'DT', settings: { rateMultiplier: 1.5 } }],
    [{ acronym: 'NF' }], [{ acronym: 'EZ' }], [{ acronym: 'FL' }],
]
const MOD_MULTIPLIERS = { HD: 1.06, HR: 1.06, DT: 1.12, FL: 1.12, NF: 0.5, EZ: 0.5 }

/** A pseudo-random generator seeded by [seed], so that a beatmap always gets the same scores. */
function random(seed) {
    let state = createHash('md5').update(seed).digest().readUInt32LE(0) || 1
    const next = () => {
        state ^= state << 13; state ^= state >>> 17; state ^= state << 5
        return (state >>> 0) / 0x1_0000_0000
    }
    next.int = (min, max) => min + Math.floor(next() * (max - min + 1))
    next.pick = items => items[Math.floor(next() * items.length)]
    return next
}

/** The grade osu! gives for these judgements. */
function grade(perfect, good, bad, miss, mods) {
    const total = perfect + good + bad + miss
    const hidden = mods.some(mod => mod.acronym === 'HD' || mod.acronym === 'FL')
    const ratio300 = perfect / total
    if (perfect === total) return hidden ? 'XH' : 'X'
    if (ratio300 > 0.9 && bad / total < 0.01 && miss === 0) return hidden ? 'SH' : 'S'
    if ((ratio300 > 0.8 && miss === 0) || ratio300 > 0.9) return 'A'
    if ((ratio300 > 0.7 && miss === 0) || ratio300 > 0.8) return 'B'
    return ratio300 > 0.6 ? 'C' : 'D'
}

/**
 * [count] made-up scores on the beatmap [hash], the same ones each time for a hash: players of a range of skill, from
 * near-perfect plays to ones with a handful of misses, with consistent judgements, combos, grades and pp.
 */
export function mockScores(hash, count) {
    const rng = random(hash)
    const objects = rng.int(250, 1600)
    const sliders = Math.floor(objects * (0.2 + rng() * 0.3))
    const ticks = rng.int(0, sliders * 2)
    const repeats = rng.int(0, Math.floor(sliders / 4))
    const maxCombo = objects + sliders + ticks + repeats
    const now = Date.now()

    const players = [...NAMES.keys()].sort(() => rng() - 0.5).slice(0, Math.min(count, NAMES.length))

    return players.map((player, i) => {
        // Better players first, roughly: errors grow with the position.
        const skill = i / Math.max(players.length, 1)
        const miss = rng() < 0.4 - skill * 0.3 ? 0 : rng.int(0, Math.ceil(1 + skill * 15))
        const bad = rng.int(0, Math.ceil(skill * objects * 0.02))
        const good = rng.int(0, Math.ceil(objects * (0.005 + skill * 0.08)))
        const perfect = objects - good - bad - miss
        const modList = rng.pick(MOD_SETS)

        const accuracy = round((300 * perfect + 100 * good + 50 * bad) / (300 * objects), 5)
        const combo = miss === 0 && rng() < 0.7 ? maxCombo : rng.int(Math.floor(maxCombo / (miss + 2)), maxCombo - 1)
        const multiplier = modList.reduce((m, mod) => m * (MOD_MULTIPLIERS[mod.acronym] ?? 1), 1)
        const score = Math.round((combo / maxCombo * 0.7 + accuracy ** 10 * 0.3) * 1_000_000 * multiplier)
        const missedSliders = Math.min(miss, sliders)

        return {
            mods: JSON.stringify(modList), modList, score, maxCombo: combo,
            mark: grade(perfect, good, bad, miss, modList),
            geki: Math.floor(perfect * 0.3), perfect, katu: Math.floor(good * 0.3), good, bad, miss,
            sliderHeadHits: sliders - missedSliders, sliderTickHits: ticks, sliderRepeatHits: repeats,
            sliderEndHits: sliders - missedSliders, accuracy, time: now - rng.int(1, 365) * 86_400_000,
            isPerfect: combo === maxCombo, playerName: NAMES[player],
            uid: MOCK_UID_BASE + player, username: NAMES[player], hash, filename: '',
            difficulty: null, pp: fakePerformance({ maxCombo: combo, accuracy, miss, modList }), mock: true,
        }
    })
}

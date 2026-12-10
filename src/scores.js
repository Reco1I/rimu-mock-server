import { round } from './store.js'

/**
 * Reads a submission's `data`: `mods score maxCombo rank geki 300 katu 100 50 misses sliderHeadHits sliderTickHits
 * sliderRepeatHits sliderEndHits accuracy time perfect playerName`, the name being the rest of the line. Returns null when
 * it isn't one ("Invalid record data", as the server answers).
 */
export function parseScoreData(data) {
    const tokens = String(data ?? '').trim().split(/\s+/)
    if (tokens.length < 18) return null

    let mods
    try {
        mods = JSON.parse(tokens[0])
    } catch {
        return null
    }
    if (!Array.isArray(mods)) return null

    const integers = tokens.slice(1, 15)
    const [score, maxCombo] = integers.slice(0, 2).map(Number)
    const mark = tokens[3]
    const [geki, perfect, katu, good, bad, miss, sliderHeadHits, sliderTickHits, sliderRepeatHits, sliderEndHits] =
        tokens.slice(4, 14).map(Number)
    const accuracy = Number(tokens[14])
    const time = Number(tokens[15])
    const isPerfect = tokens[16] === '1'
    const playerName = tokens.slice(17).join(' ')

    const numbers = [score, maxCombo, geki, perfect, katu, good, bad, miss, sliderHeadHits, sliderTickHits,
        sliderRepeatHits, sliderEndHits, accuracy, time]
    if (numbers.some(n => !Number.isFinite(n)) || !/^(XH|X|SH|S|A|B|C|D)$/.test(mark) || accuracy < 0 || accuracy > 1) {
        return null
    }

    return {
        mods: tokens[0], modList: mods, score, maxCombo, mark, geki, perfect, katu, good, bad, miss,
        sliderHeadHits, sliderTickHits, sliderRepeatHits, sliderEndHits, accuracy, time, isPerfect, playerName,
    }
}

/**
 * A made-up pp for a score, as the mock can't calculate it without the beatmap: it grows with the combo and steeply with
 * the accuracy, and with a little more for each mod. Only its ordering means anything.
 */
export function fakePerformance({ maxCombo, accuracy, miss, modList }) {
    const mods = 1 + 0.08 * modList.length
    return round(maxCombo / 4 * accuracy ** 8 * 0.97 ** miss * mods, 2)
}

// The game API's line format: line 0 SUCCESS or FAIL, then a record per line (its fields separated by a space), or the
// failure's message and hint. See docs/online-api.md in the game's repository.

/**
 * A record: its fields written as text and separated by a space. `null` and `undefined` fields are left out, which is how
 * trailing optional fields are omitted. Booleans are 1 or 0.
 */
export function record(...fields) {
    return fields
        .filter(field => field !== null && field !== undefined)
        .map(field => typeof field === 'boolean' ? (field ? '1' : '0') : String(field))
        .join(' ')
}

/**
 * A SUCCESS response with [records], one per line.
 */
export function success(...records) {
    return ['SUCCESS', ...records].join('\n') + '\n'
}

/**
 * A FAIL response with its [message] and an optional [hint] (e.g. `RETRY after=5`).
 */
export function fail(message, hint) {
    return ['FAIL', message, ...(hint ? [hint] : [])].join('\n') + '\n'
}

/**
 * Sends [text] as the response, as the server does: plain text.
 */
export function sendLines(res, text) {
    res.type('text/plain; charset=utf-8').send(text)
}

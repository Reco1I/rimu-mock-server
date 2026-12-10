import { fail, sendLines } from './lines.js'

/**
 * Applies the faults set through /_mock/fault to the game API: a delay before every answer, and failures queued for an
 * endpoint (`{ endpoint: 'login.php', message, hint, times }`), answered instead of it.
 */
export function faultsMiddleware(store) {
    return async (req, res, next) => {
        const { latencyMs, fails } = store.faults
        if (latencyMs > 0) {
            await new Promise(resolve => setTimeout(resolve, latencyMs))
        }

        const endpoint = req.path.replace(/^\/+/, '')
        const queued = fails.find(entry => entry.endpoint === endpoint)
        if (queued) {
            if (--queued.times <= 0) fails.splice(fails.indexOf(queued), 1)
            if (queued.status) {
                return res.status(queued.status).end()
            }
            return sendLines(res, fail(queued.message ?? 'Mock failure', queued.hint))
        }

        next()
    }
}

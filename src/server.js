import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import express from 'express'

import { resolveConfig } from './config.js'
import { attachSockets } from './multi/socket.js'
import { adminRoutes } from './routes/admin.js'
import { gameRoutes } from './routes/game.js'
import { lobbyRoutes } from './routes/lobby.js'
import { md5Password, webRoutes } from './routes/web.js'
import { Store } from './store.js'

/**
 * Starts the mock server with [options] (see config.js), resolving once it listens.
 *
 * @returns {{ url: string, store: Store, config: object, close: () => Promise<void> }}
 */
export async function startServer(options) {
    const store = new Store()
    const app = express()
    const server = createServer(app)

    await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(options.port, options.host, resolve)
    })

    const config = resolveConfig(options, server.address().port)
    const sockets = attachSockets(server, store, config)

    if (config.seed) {
        store.loadSeed(JSON.parse(readFileSync(config.seed, 'utf8')), md5Password)
    }

    app.disable('x-powered-by')
    app.set('query parser', 'simple')

    // The web app calls from another origin.
    app.use((req, res, next) => {
        res.set('Access-Control-Allow-Origin', '*')
        res.set('Access-Control-Allow-Headers', '*')
        res.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
        if (req.method === 'OPTIONS') return res.status(204).end()
        next()
    })

    if (!config.quiet) {
        app.use((req, res, next) => {
            const started = Date.now()
            res.on('finish', () => console.log(`${req.method} ${req.originalUrl} → ${res.statusCode} (${Date.now() - started} ms)`))
            next()
        })
    }

    app.use(express.urlencoded({ extended: false, limit: '1mb' }))
    app.use(express.json({ limit: '1mb' }))

    app.use('/api', gameRoutes(store, config))
    app.use('/_mock', adminRoutes(store, sockets))
    app.use(lobbyRoutes(store, config))
    app.use(webRoutes(store, config))

    return {
        url: config.publicUrl,
        store,
        config,
        close: () => new Promise(resolve => {
            sockets.close()
            server.closeAllConnections?.()
            server.close(() => resolve())
        }),
    }
}

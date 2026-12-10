import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import express from 'express'

import { colorsOf, gradientPng } from '../png.js'

// Every player's avatar: the default one osu!droid shows when a player has none.
const defaultAvatar = readFileSync(new URL('../../default_avatar.webp', import.meta.url))

const escape = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const page = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; padding: 24px 16px; background: #1b1b22; color: #eee; }
  main { max-width: 640px; margin: 0 auto; }
  a { color: #8cf; } img { border-radius: 8px; }
  table { border-collapse: collapse; width: 100%; } td, th { padding: 6px 8px; border-bottom: 1px solid #333; text-align: left; }
  input, button { font: inherit; padding: 8px; margin: 4px 0; width: 100%; box-sizing: border-box; }
</style></head><body><main>${body}</main></body></html>`

/**
 * The web side: avatars (the default avatar), profile banners and banners (generated placeholders), the profile page and the registration.
 */
export function webRoutes(store, config) {
    const router = express.Router()
    const startedAt = new Date(Math.floor(Date.now() / 1000) * 1000)

    // An image that never changes while the server runs, answering If-Modified-Since.
    const image = (res, req, bytes, type = 'image/png') => {
        const since = Date.parse(req.get('If-Modified-Since') ?? '')
        if (!Number.isNaN(since) && since >= startedAt.getTime()) return res.status(304).end()
        res.set('Last-Modified', startedAt.toUTCString()).type(type).send(bytes)
    }

    const idOf = file => /^(\d+)\.png$/.exec(file)?.[1]

    router.get('/user/avatar/:file', (req, res) => {
        const id = idOf(req.params.file)
        if (id === undefined) return res.status(404).end()
        image(res, req, defaultAvatar, 'image/webp')
    })

    router.get('/user/banner/:file', (req, res) => {
        const id = idOf(req.params.file)
        if (id === undefined || !store.users.has(Number(id))) return res.status(404).end()
        image(res, req, gradientPng(640, 160, ...colorsOf(`banner${id}`)))
    })

    router.get('/banners/:file', (req, res) => {
        const id = idOf(req.params.file)
        if (id === undefined) return res.status(404).end()
        image(res, req, gradientPng(1024, 256, ...colorsOf(`menu${id}`)))
    })

    router.get('/game/profile.php', (req, res) => {
        const user = store.users.get(Number(req.query.uid))
        if (!user) return res.status(404).send(page('Not found', '<h1>No such player</h1>'))

        const stats = store.stats(user.id)
        const scores = store.bestsOf(user.id, 'pp').slice(0, 20)

        res.send(page(user.username, `
<p><img src="${config.publicUrl}/user/avatar/${user.id}.png" width="96" height="96" alt=""></p>
<h1>${escape(user.username)}</h1>
<p>Rank #${stats.rank} · ${stats.pp}pp · ${(stats.accuracy * 100).toFixed(2)}% · ${stats.score.toLocaleString('en')} score</p>
<h2>Best scores</h2>
<table><tr><th>Beatmap</th><th>Mark</th><th>pp</th><th>Accuracy</th></tr>
${scores.map(s => `<tr><td>${escape(s.filename)}</td><td>${s.mark}</td><td>${s.pp}</td><td>${(s.accuracy * 100).toFixed(2)}%</td></tr>`).join('\n')}
</table>`))
    })

    router.get('/user/', (req, res) => {
        res.send(page('Register', `
<h1>Register</h1>
<form method="post" action="${config.publicUrl}/user/?action=register">
  <input name="username" placeholder="Username" required pattern="\\S+">
  <input name="password" type="password" placeholder="Password" required>
  <button>Register</button>
</form>
<p>Any name and password also work at the game's login, which registers them.</p>`))
    })

    router.post('/user/', (req, res) => {
        const username = String(req.body?.username ?? '').trim()
        const password = String(req.body?.password ?? '')

        if (!username || /\s/.test(username) || !password) {
            return res.status(400).send(page('Register', '<h1>Invalid name or password</h1>'))
        }
        if (store.userByName(username)) {
            return res.status(409).send(page('Register', '<h1>That name is taken</h1>'))
        }

        const user = store.createUser(username, md5Password(password))
        res.send(page('Registered', `<h1>Welcome, ${escape(user.username)}!</h1><p>You can log in from the game now.</p>`))
    })

    router.get('/', (req, res) => {
        res.type('text/plain').send(`rimu! mock server\n\nGame API: ${config.publicUrl}/api/\nMultiplayer: ${config.publicUrl}\nState: ${config.publicUrl}/_mock/state\n`)
    })

    return router
}

/**
 * The password as the game sends it: the MD5 of the trimmed password followed by "taikotaiko".
 */
export function md5Password(password) {
    return createHash('md5').update(String(password).trim() + 'taikotaiko').digest('hex')
}

/* Specbook app shell (pwa skill). Pages are network-first and fall back to the last copy after 3 s, offline, or a 5xx
   (the tx04 tunnel is down), so a cold launch on a slow link still paints. Hashed bundles are cache-first; icons and
   the manifest stale-while-revalidate. /api, /demos, /health, /version.json and other origins are never touched.
   Bump SHELL to drop old shells. */
const SHELL = 'specbook-shell-v1'
const WAIT_MS = 3000
const IMMUTABLE = /^\/assets\//
const STATIC = /^\/(icon[-.]|apple-touch-icon|favicon\.|manifest\.webmanifest)/
const NEVER = /^\/(api|demos|health|version\.json|sw\.js)(\/|$)/

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name !== SHELL) await caches.delete(name)
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || NEVER.test(url.pathname)) return
  if (request.mode === 'navigate') return event.respondWith(page(event, request))
  if (IMMUTABLE.test(url.pathname)) return event.respondWith(cacheFirst(request))
  if (STATIC.test(url.pathname)) return event.respondWith(staleWhileRevalidate(event, request))
})

/** Network first; after WAIT_MS, offline, or a 5xx, the cached copy of this page, else any cached page (every page boots the same bundle). */
async function page(event, request) {
  const cache = await caches.open(SHELL)
  const network = fetch(request).then((response) => {
    if (response.ok && !response.redirected) event.waitUntil(cache.put(request, response.clone()))
    return response
  })
  const fallback = async () => {
    const hit = await cache.match(request, { ignoreSearch: true })
    if (hit) return hit
    for (const key of await cache.keys()) if (!/\.[a-z0-9]+$/i.test(new URL(key.url).pathname)) return cache.match(key)
    return undefined
  }
  const timer = new Promise((resolve) => setTimeout(resolve, WAIT_MS, null))
  try {
    const first = await Promise.race([network, timer])
    if (first && first.status < 500) return first
    return (await fallback()) || first || (await network)
  } catch {
    return (await fallback()) || Response.error()
  }
}

/** A hashed file never changes: serve the copy, fetch once on a miss. */
async function cacheFirst(request) {
  const cache = await caches.open(SHELL)
  const hit = await cache.match(request)
  if (hit) return hit
  const response = await fetch(request)
  if (response.ok) await cache.put(request, response.clone())
  return response
}

async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(SHELL)
  const hit = await cache.match(request)
  const network = fetch(request).then((response) => {
    if (response.ok) event.waitUntil(cache.put(request, response.clone()))
    return response
  })
  if (hit) {
    event.waitUntil(network.catch(() => undefined))
    return hit
  }
  return network
}

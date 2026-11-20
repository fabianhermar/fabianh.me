const CACHE_NAME = 'image-cache-v2'
const IMAGE_REGEX = /\.(?:png|jpg|jpeg|svg|gif|webp|avif)$/i

self.addEventListener('install', (event) => {
	event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', (event) => {
	event.waitUntil(
		caches.keys().then((cacheNames) =>
			Promise.all(
				cacheNames.map((cacheName) => {
					if (cacheName !== CACHE_NAME) {
						return caches.delete(cacheName)
					}
				})
			)
		)
	)
	self.clients.claim()
})

self.addEventListener('fetch', (event) => {
	const { request } = event

	// Only cache GET requests from same origin matching image extensions
	if (request.method !== 'GET') return

	let url
	try {
		url = new URL(request.url)
	} catch {
		return
	}

	if (url.origin !== self.location.origin) return
	if (!IMAGE_REGEX.test(url.pathname)) return

	event.respondWith(
		caches.open(CACHE_NAME).then((cache) =>
			cache.match(request).then((cachedResponse) => {
				if (cachedResponse) {
					return cachedResponse
				}

				return fetch(request).then((networkResponse) => {
					// Only cache valid, successful basic/cors responses
					if (
						networkResponse &&
						networkResponse.ok &&
						(networkResponse.type === 'basic' || networkResponse.type === 'cors')
					) {
						cache.put(request, networkResponse.clone())
					}
					return networkResponse
				})
			})
		)
	)
})

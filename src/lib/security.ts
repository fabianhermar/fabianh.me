export interface RateLimitResult {
	allowed: boolean
	remaining: number
	retryAfterSec: number
}

interface RateLimitEntry {
	count: number
	resetAt: number
}

export interface RateLimiterOptions {
	windowMs: number
	maxRequests: number
	maxEntries?: number
}

/**
 * Bounded in-memory fixed-window rate limiter.
 * Enforces a hard cap on tracked keys to prevent memory exhaustion (OOM DoS)
 * under spoofed-IP floods.
 */
export function createRateLimiter({
	windowMs,
	maxRequests,
	maxEntries = 2000,
}: RateLimiterOptions) {
	const store = new Map<string, RateLimitEntry>()

	const prune = (now: number) => {
		for (const [key, entry] of store) {
			if (now >= entry.resetAt) {
				store.delete(key)
			}
		}
		while (store.size >= maxEntries) {
			const oldestKey = store.keys().next().value
			if (oldestKey === undefined) break
			store.delete(oldestKey)
		}
	}

	return {
		check(key: string): RateLimitResult {
			const now = Date.now()
			const existing = store.get(key)

			if (!existing || now >= existing.resetAt) {
				if (store.size >= maxEntries) {
					prune(now)
				}
				store.set(key, { count: 1, resetAt: now + windowMs })
				return {
					allowed: true,
					remaining: Math.max(0, maxRequests - 1),
					retryAfterSec: Math.ceil(windowMs / 1000),
				}
			}

			if (existing.count >= maxRequests) {
				return {
					allowed: false,
					remaining: 0,
					retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
				}
			}

			existing.count += 1
			return {
				allowed: true,
				remaining: Math.max(0, maxRequests - existing.count),
				retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
			}
		},
	}
}

/**
 * Extracts a bounded client IP identifier from trusted proxy headers or Astro's clientAddress.
 */
export function getClientIp(request: Request, clientAddress?: string): string {
	const cfIp = request.headers.get('cf-connecting-ip')
	const realIp = request.headers.get('x-real-ip')
	const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]

	const raw = (cfIp || realIp || forwardedFor || clientAddress || 'unknown').trim()
	return raw.slice(0, 64) || 'unknown'
}

const DEFAULT_ALLOWED_ORIGINS = new Set([
	'https://fabianh.me',
	'https://www.fabianh.me',
])

/**
 * Verifies that a state-changing request originates from an allowed origin (CSRF mitigation).
 */
export function isAllowedOrigin(request: Request): boolean {
	const originHeader = request.headers.get('origin')
	const refererHeader = request.headers.get('referer')
	const requestOrigin = new URL(request.url).origin

	const isDevOrigin = (origin: string) =>
		import.meta.env.DEV &&
		(/^http:\/\/localhost(:\d+)?$/.test(origin) || /^http:\/\/127\.0\.0\.1(:\d+)?$/.test(origin))

	const isPermitted = (origin: string) =>
		origin === requestOrigin || DEFAULT_ALLOWED_ORIGINS.has(origin) || isDevOrigin(origin)

	if (originHeader) {
		return isPermitted(originHeader)
	}

	if (refererHeader) {
		try {
			return isPermitted(new URL(refererHeader).origin)
		} catch {
			return false
		}
	}

	return false
}

export class PayloadTooLargeError extends Error {
	constructor(message = 'Payload too large') {
		super(message)
		this.name = 'PayloadTooLargeError'
	}
}

export class InvalidJsonError extends Error {
	constructor(message = 'Invalid JSON body') {
		super(message)
		this.name = 'InvalidJsonError'
	}
}

/**
 * Reads and parses a JSON request body while strictly enforcing a maximum byte size
 * to protect against oversized payload memory-exhaustion DoS attacks.
 */
export async function readJsonWithLimit<T = unknown>(
	request: Request,
	maxBytes: number
): Promise<T> {
	const contentLength = request.headers.get('content-length')
	if (contentLength) {
		const parsedLength = Number.parseInt(contentLength, 10)
		if (!Number.isNaN(parsedLength) && parsedLength > maxBytes) {
			throw new PayloadTooLargeError()
		}
	}

	if (!request.body) {
		throw new InvalidJsonError('Empty request body')
	}

	const reader = request.body.getReader()
	const chunks: Uint8Array[] = []
	let totalBytes = 0

	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			if (value) {
				totalBytes += value.byteLength
				if (totalBytes > maxBytes) {
					await reader.cancel()
					throw new PayloadTooLargeError()
				}
				chunks.push(value)
			}
		}
	} finally {
		reader.releaseLock()
	}

	const combined = new Uint8Array(totalBytes)
	let offset = 0
	for (const chunk of chunks) {
		combined.set(chunk, offset)
		offset += chunk.byteLength
	}

	const text = new TextDecoder('utf-8', { fatal: false }).decode(combined)
	try {
		return JSON.parse(text) as T
	} catch {
		throw new InvalidJsonError()
	}
}

/**
 * Helper for JSON API responses with baseline security headers.
 */
export function jsonResponse(
	data: unknown,
	status = 200,
	extraHeaders: Record<string, string> = {}
): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'X-Content-Type-Options': 'nosniff',
			'X-Frame-Options': 'DENY',
			'Referrer-Policy': 'strict-origin-when-cross-origin',
			...extraHeaders,
		},
	})
}

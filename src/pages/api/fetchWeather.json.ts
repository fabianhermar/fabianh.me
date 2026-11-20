import type { APIRoute } from 'astro'
import { getSecret } from 'astro:env/server'
import type { WeatherData, LocationData } from '@/types/weather'
import { createRateLimiter, getClientIp, jsonResponse } from '@/lib/security'

export const prerender = false

const UPSTREAM_TIMEOUT_MS = 5000
const CACHE_TTL_MS = 10 * 60 * 1000 // 10 minutes server-side TTL

interface WeatherResponsePayload {
	city: string
	weather: Pick<WeatherData, 'weather' | 'main' | 'visibility' | 'wind' | 'clouds'>
}

interface CacheEntry {
	data: WeatherResponsePayload
	expiresAt: number
}

// In-memory cache + in-flight coalescing to prevent cache-stampede / quota DoS
let weatherCache: CacheEntry | null = null
let inFlightPromise: Promise<WeatherResponsePayload> | null = null

// Max 30 requests per IP per minute
const weatherRateLimiter = createRateLimiter({
	windowMs: 60 * 1000,
	maxRequests: 30,
	maxEntries: 2000,
})

async function fetchUpstreamWeather(
	ipinfoKey: string,
	openWeatherKey: string
): Promise<WeatherResponsePayload> {
	const locationRes = await fetch(
		`https://ipinfo.io/json?token=${encodeURIComponent(ipinfoKey)}`,
		{ signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) }
	)

	if (!locationRes.ok) {
		throw new Error(`Location upstream failed with status ${locationRes.status}`)
	}

	const locationData = (await locationRes.json()) as Partial<LocationData>
	const city = typeof locationData.city === 'string' && locationData.city.trim()
		? locationData.city.trim()
		: 'Zacatecas, MX'

	const locParts = typeof locationData.loc === 'string' ? locationData.loc.split(',') : []
	const lat = Number.parseFloat(locParts[0] || '')
	const lon = Number.parseFloat(locParts[1] || '')

	if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
		throw new Error('Invalid coordinates returned by location provider')
	}

	const weatherRes = await fetch(
		`https://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}&appid=${encodeURIComponent(openWeatherKey)}&units=metric`,
		{ signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) }
	)

	if (!weatherRes.ok) {
		throw new Error(`Weather upstream failed with status ${weatherRes.status}`)
	}

	const rawWeather = (await weatherRes.json()) as Partial<WeatherData>
	if (!rawWeather.main || !Array.isArray(rawWeather.weather) || rawWeather.weather.length === 0) {
		throw new Error('Malformed weather payload from upstream')
	}

	// Return only the minimal fields required by the UI
	return {
		city,
		weather: {
			weather: rawWeather.weather,
			main: rawWeather.main,
			visibility: typeof rawWeather.visibility === 'number' ? rawWeather.visibility : 10000,
			wind: rawWeather.wind ?? { speed: 0, deg: 0 },
			clouds: rawWeather.clouds ?? { all: 0 },
		},
	}
}

export const GET: APIRoute = async ({ request, clientAddress }) => {
	const ip = getClientIp(request, clientAddress)
	const rate = weatherRateLimiter.check(ip)
	if (!rate.allowed) {
		return jsonResponse(
			{ error: 'Too many requests' },
			429,
			{
				'Cache-Control': 'no-store',
				'Retry-After': String(rate.retryAfterSec),
			}
		)
	}

	const now = Date.now()
	if (weatherCache && now < weatherCache.expiresAt) {
		return jsonResponse(weatherCache.data, 200, {
			'Cache-Control': 'public, max-age=300, s-maxage=600, stale-while-revalidate=1200',
		})
	}

	const ipinfoKey = getSecret('IPINFO_API_KEY')
	const openWeatherKey = getSecret('OPENWEATHER_API_KEY')

	if (!ipinfoKey || !openWeatherKey) {
		console.error('[fetchWeather] Missing weather/location API keys')
		return jsonResponse({ error: 'Weather service unavailable' }, 503, {
			'Cache-Control': 'no-store',
		})
	}

	try {
		if (!inFlightPromise) {
			inFlightPromise = fetchUpstreamWeather(ipinfoKey, openWeatherKey).finally(() => {
				inFlightPromise = null
			})
		}

		const data = await inFlightPromise
		weatherCache = {
			data,
			expiresAt: Date.now() + CACHE_TTL_MS,
		}

		return jsonResponse(data, 200, {
			'Cache-Control': 'public, max-age=300, s-maxage=600, stale-while-revalidate=1200',
		})
	} catch (error) {
		// Log only sanitized error message (never log request URLs containing API keys)
		const message = error instanceof Error ? error.message : 'Unknown error'
		console.error('[fetchWeather] Upstream error:', message)

		// Serve stale cache as graceful fallback if available
		if (weatherCache) {
			return jsonResponse(weatherCache.data, 200, {
				'Cache-Control': 'public, max-age=60, s-maxage=120',
			})
		}

		return jsonResponse({ error: 'Failed to fetch weather data' }, 502, {
			'Cache-Control': 'no-store',
		})
	}
}

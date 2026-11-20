import React from 'react'
import type { APIRoute } from 'astro'
import { getSecret } from 'astro:env/server'
import { render } from '@react-email/render'
import { Resend } from 'resend'
import EmailTemplate from '@/components/contact/EmailComponent'
import {
	createRateLimiter,
	getClientIp,
	InvalidJsonError,
	isAllowedOrigin,
	jsonResponse,
	PayloadTooLargeError,
	readJsonWithLimit,
} from '@/lib/security'

export const prerender = false

const MAX_BODY_BYTES = 16 * 1024 // 16 KB hard limit
const EMAIL_REGEX = /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,63}$/
const CONTROL_CHARS_REGEX = /[\r\n\u0000-\u001F\u007F]/g

// Fixed sender & recipient on the server to prevent Open Relay abuse
const MAIL_FROM = 'Fabian Herrera Portfolio <hi@fabianh.me>'
const MAIL_TO = 'ctofabian@gmail.com'

// Max 5 email submissions per IP every 15 minutes
const emailRateLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	maxRequests: 5,
	maxEntries: 2000,
})

interface ContactPayload {
	name?: unknown
	email?: unknown
	subject?: unknown
	message?: unknown
	website?: unknown // honeypot field
}

function sanitizeSingleLine(value: string): string {
	return value.replace(CONTROL_CHARS_REGEX, ' ').replace(/\s+/g, ' ').trim()
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
	// 1. CSRF / Origin check
	if (!isAllowedOrigin(request)) {
		return jsonResponse({ error: 'Forbidden origin' }, 403, {
			'Cache-Control': 'no-store',
		})
	}

	// 2. Content-Type validation
	const contentType = request.headers.get('content-type') || ''
	if (!contentType.toLowerCase().includes('application/json')) {
		return jsonResponse({ error: 'Unsupported Media Type' }, 415, {
			'Cache-Control': 'no-store',
		})
	}

	// 3. Per-IP Rate Limiting
	const ip = getClientIp(request, clientAddress)
	const rate = emailRateLimiter.check(ip)
	if (!rate.allowed) {
		return jsonResponse(
			{ error: 'Too many requests. Please try again later.' },
			429,
			{
				'Cache-Control': 'no-store',
				'Retry-After': String(rate.retryAfterSec),
			}
		)
	}

	// 4. Bounded JSON parsing (DoS protection against oversized payloads)
	let body: ContactPayload
	try {
		body = await readJsonWithLimit<ContactPayload>(request, MAX_BODY_BYTES)
	} catch (error) {
		if (error instanceof PayloadTooLargeError) {
			return jsonResponse({ error: 'Payload too large' }, 413, {
				'Cache-Control': 'no-store',
			})
		}
		if (error instanceof InvalidJsonError) {
			return jsonResponse({ error: 'Invalid JSON payload' }, 400, {
				'Cache-Control': 'no-store',
			})
		}
		return jsonResponse({ error: 'Bad request' }, 400, {
			'Cache-Control': 'no-store',
		})
	}

	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return jsonResponse({ error: 'Invalid request body' }, 400, {
			'Cache-Control': 'no-store',
		})
	}

	// 5. Honeypot check: silently accept to avoid alerting automated bots
	if (typeof body.website === 'string' && body.website.trim().length > 0) {
		return jsonResponse({ ok: true }, 200, {
			'Cache-Control': 'no-store',
		})
	}

	// 6. Strict field validation
	const rawName = typeof body.name === 'string' ? sanitizeSingleLine(body.name) : ''
	const rawEmail = typeof body.email === 'string' ? sanitizeSingleLine(body.email) : ''
	const rawSubject = typeof body.subject === 'string' ? sanitizeSingleLine(body.subject) : ''
	const rawMessage =
		typeof body.message === 'string'
			? body.message.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()
			: ''

	if (rawName.length < 2 || rawName.length > 100) {
		return jsonResponse({ error: 'Invalid name' }, 400, { 'Cache-Control': 'no-store' })
	}

	if (rawEmail.length > 254 || !EMAIL_REGEX.test(rawEmail)) {
		return jsonResponse({ error: 'Invalid email address' }, 400, { 'Cache-Control': 'no-store' })
	}

	if (rawSubject.length < 3 || rawSubject.length > 150) {
		return jsonResponse({ error: 'Invalid subject' }, 400, { 'Cache-Control': 'no-store' })
	}

	if (rawMessage.length < 10 || rawMessage.length > 3000) {
		return jsonResponse({ error: 'Invalid message length' }, 400, { 'Cache-Control': 'no-store' })
	}

	// 7. Server-side secret check & rendering
	const apiKey = getSecret('RESEND_API_KEY')
	if (!apiKey) {
		console.error('[sendEmail] Missing RESEND_API_KEY configuration')
		return jsonResponse({ error: 'Email service unavailable' }, 503, {
			'Cache-Control': 'no-store',
		})
	}

	try {
		const emailElement = React.createElement(EmailTemplate, {
			userFirstname: rawName,
			message: rawMessage,
			email: rawEmail,
		})

		const [html, text] = await Promise.all([
			render(emailElement, { pretty: false }),
			render(emailElement, { plainText: true }),
		])

		const resend = new Resend(apiKey)
		const send = await resend.emails.send({
			from: MAIL_FROM,
			to: MAIL_TO,
			replyTo: rawEmail,
			subject: `[fabianh.me] ${rawSubject}`,
			html,
			text,
		})

		if (send.data) {
			return jsonResponse({ ok: true, id: send.data.id }, 200, {
				'Cache-Control': 'no-store',
			})
		}

		console.error('[sendEmail] Provider returned an error:', send.error?.name || 'unknown')
		return jsonResponse({ error: 'Failed to send email' }, 502, {
			'Cache-Control': 'no-store',
		})
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Unknown error'
		console.error('[sendEmail] Exception:', message)
		return jsonResponse({ error: 'Internal Server Error' }, 500, {
			'Cache-Control': 'no-store',
		})
	}
}

import DOMPurify from 'dompurify'

const ALLOWED_TAGS = new Set(['a', 'b', 'br', 'code', 'em', 'i', 'span', 'strong', 'u'])
const ALLOWED_ATTRS = new Set(['class', 'href', 'rel', 'target', 'title'])
const SAFE_URL_REGEX = /^(https?:|mailto:|\/|#)/i

/**
 * Strict server-side allowlist sanitizer for inline HTML fragments (used in SSR/SSG).
 */
function sanitizeServerHtml(input) {
	if (typeof input !== 'string' || !input) return ''

	// Strip dangerous tag blocks completely (script, style, iframe, object, embed, svg, math)
	let cleaned = input.replace(
		/<\s*(script|style|iframe|object|embed|svg|math|form|input|button|textarea)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
		''
	)

	// Process remaining HTML tags against strict allowlist
	cleaned = cleaned.replace(/<\/?([a-zA-Z0-9-]+)([^>]*)>/g, (match, rawTag, rawAttrs) => {
		const tag = rawTag.toLowerCase()
		if (!ALLOWED_TAGS.has(tag)) return ''

		const isClosing = match.startsWith('</')
		if (isClosing) return `</${tag}>`
		if (tag === 'br') return '<br />'

		const safeAttrs = []
		let hasBlankTarget = false
		let hasRel = false

		const attrRegex = /([a-zA-Z0-9-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
		let attrMatch
		while ((attrMatch = attrRegex.exec(rawAttrs)) !== null) {
			const attrName = attrMatch[1].toLowerCase()
			const attrValue = (attrMatch[2] ?? attrMatch[3] ?? '').trim()

			if (!ALLOWED_ATTRS.has(attrName)) continue
			if (attrName.startsWith('on')) continue

			if (attrName === 'href') {
				if (!SAFE_URL_REGEX.test(attrValue)) continue
			}

			if (attrName === 'target') {
				if (attrValue === '_blank') {
					hasBlankTarget = true
				} else if (attrValue !== '_self') {
					continue
				}
			}

			if (attrName === 'rel') {
				hasRel = true
			}

			const escapedVal = attrValue.replace(/"/g, '&quot;')
			safeAttrs.push(`${attrName}="${escapedVal}"`)
		}

		if (tag === 'a' && hasBlankTarget && !hasRel) {
			safeAttrs.push('rel="noopener noreferrer"')
		}

		return safeAttrs.length > 0 ? `<${tag} ${safeAttrs.join(' ')}>` : `<${tag}>`
	})

	return cleaned
}

/**
 * Sanitiza contenido HTML para prevenir ataques XSS tanto en cliente como en servidor (SSR/SSG).
 * @param {string} html - El contenido HTML a sanitizar.
 * @returns {string} - El contenido HTML sanitizado.
 */
export const sanitizeHtml = (html) => {
	if (typeof html !== 'string') return ''
	if (typeof window !== 'undefined') {
		return DOMPurify.sanitize(html, {
			ALLOWED_TAGS: Array.from(ALLOWED_TAGS),
			ALLOWED_ATTR: Array.from(ALLOWED_ATTRS),
		})
	}
	return sanitizeServerHtml(html)
}

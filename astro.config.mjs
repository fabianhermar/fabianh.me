import { defineConfig, envField } from 'astro/config'
import cloudflare from '@astrojs/cloudflare'
import react from '@astrojs/react'

import partytown from '@astrojs/partytown'

import tailwindcss from '@tailwindcss/vite'

import sitemap from '@astrojs/sitemap';

import mdx from '@astrojs/mdx';

// https://astro.build/config
export default defineConfig({
    site: 'https://fabianh.me',
    output: 'static',

    security: {
        checkOrigin: true,
    },

    adapter: cloudflare({
        imageService: 'compile',
    }),

    session: false,

    env: {
        schema: {
            IPINFO_API_KEY: envField.string({ context: 'server', access: 'secret' }),
            OPENWEATHER_API_KEY: envField.string({ context: 'server', access: 'secret' }),
            RESEND_API_KEY: envField.string({ context: 'server', access: 'secret', includes: 're_' }),
            SITE_KEY: envField.string({ context: 'server', access: 'public', optional: true }),
        },
        validateSecrets: true,
    },

    serverIslands: {},

    integrations: [react(), partytown(), sitemap(), mdx()],

    i18n: {
        defaultLocale: 'es',
        locales: ['es', 'en', 'de'],
        routing: {
            prefixDefaultLocale: false,
        },
    },

    vite: {
        plugins: [tailwindcss()],
    },
})
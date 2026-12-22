import { defineConfig } from 'cf/config'

export default defineConfig({
	worker: {
		name: 'fabianh-me',
		compatibilityDate: '2026-12-22',
		compatibilityFlags: ['global_fetch_strictly_public'],
		observability: {
			enabled: true,
			logs: {
				enabled: true,
			},
			traces: {
				enabled: true,
				headSamplingRate: 0.05,
			},
			issues: {
				enabled: true,
			},
		},
	},
})

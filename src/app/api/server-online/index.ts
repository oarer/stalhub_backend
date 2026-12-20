import { t } from 'elysia'
import { createElysia } from '@/utils/elysia'
import { serverOnlineService } from './server-online.service'
import { getStorms } from './storms'

export const serverOnlineRoutes = createElysia().group(
	'/server-online',
	(app) =>
		app
			.get(
				'',
				{
					detail: { tags: ['Server Online'] },
				},
				async () => serverOnlineService.latest()
			)
			.get(
				'/history',
				{
					query: t.Object({
						hours: t.Optional(t.Numeric()),
					}),
					detail: { tags: ['Server Online'] },
				},
				async ({ query }) =>
					serverOnlineService.history(query.hours ?? 24)
			)
			.get(
				'/peaks',
				{
					query: t.Object({
						days: t.Optional(t.Numeric()),
					}),
					detail: { tags: ['Server Online'] },
				},
				async ({ query }) => serverOnlineService.peaks(query.days ?? 30)
			)
			.get(
				'/storms',
				{
					detail: { tags: ['Server Online'] },
				},
				async ({ status }) => {
					try {
						return await getStorms()
					} catch {
						return status(502, { error: 'Upstream unavailable' })
					}
				}
			)
			.get(
				'/emissions',
				{
					query: t.Object({
						region: t.Optional(t.String()),
					}),
					detail: { tags: ['Server Online'] },
				},
				async ({ query, status }) => {
					try {
						if (query.region) {
							return await serverOnlineService.emission(
								query.region
							)
						}
						return await serverOnlineService.emissions()
					} catch {
						return status(502, { error: 'Upstream unavailable' })
					}
				}
			)
)

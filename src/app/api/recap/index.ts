import { t } from 'elysia'
import { fromStore, requireAuth } from '@/utils/auth.guard'
import { createElysia } from '@/utils/elysia'
import { jwtPlugin } from '@/utils/jwt.plugin'
import { RECAP_MIN_YEAR, RecapError } from './constants'
import { getMyRecap, getPublicRecap, listPublishedYears } from './service'

const yearQuery = t.Object({
	year: t.Optional(t.Numeric({ minimum: RECAP_MIN_YEAR })),
})

async function respond(
	set: { status?: number | string },
	action: () => Promise<unknown>
) {
	try {
		return await action()
	} catch (error) {
		if (error instanceof RecapError) {
			set.status = error.status
			return { error: error.code, code: error.code }
		}
		console.error('[recap]', error)
		set.status = 500
		return { error: 'recap_error', code: 'recap_error' }
	}
}

export const recapRoutes = createElysia()
	.use(jwtPlugin)
	.group('/recap', (app) =>
		app
			.get(
				'/years',
				{ detail: { tags: ['Recap'] } },
				({ set }) => respond(set, () => listPublishedYears())
			)
			.get(
				'/@me',
				{
					beforeHandle: [requireAuth],
					query: yearQuery,
					detail: { tags: ['Recap'] },
				},
				({ store, query, set }) =>
					respond(set, () =>
						getMyRecap(fromStore(store).user_id, query.year)
					)
			)
			.get(
				'/users/:username',
				{
					params: t.Object({ username: t.String() }),
					query: yearQuery,
					detail: { tags: ['Recap'] },
				},
				({ params, query, set }) =>
					respond(set, () =>
						getPublicRecap(params.username, query.year)
					)
			)
	)

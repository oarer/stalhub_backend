import { t } from 'elysia'
import { requireAuth, requirePermission } from '@/utils/auth.guard'
import { createElysia } from '@/utils/elysia'
import { jwtPlugin } from '@/utils/jwt.plugin'
import { RECAP_MIN_YEAR, RecapError } from '@/app/api/recap/constants'
import * as service from './service'

const yearParams = t.Object({
	year: t.Numeric({ minimum: RECAP_MIN_YEAR }),
})

const userParams = t.Object({
	year: t.Numeric({ minimum: RECAP_MIN_YEAR }),
	userId: t.Numeric({ minimum: 1 }),
})

function actorId(store: unknown): number {
	return (store as Record<string, unknown>).authUserId as number
}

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
		console.error('[recap:admin]', error)
		set.status = 500
		return { error: 'recap_admin_error', code: 'recap_admin_error' }
	}
}

const guard = [requireAuth, requirePermission('recap:manage')]

export const adminRecapRoutes = createElysia()
	.use(jwtPlugin)
	.group('/recaps', (app) =>
		app
			.get('', { beforeHandle: guard }, ({ set }) =>
				respond(set, () => service.listYears())
			)
			.get(
				'/:year',
				{ beforeHandle: guard, params: yearParams },
				({ params, set }) =>
					respond(set, () => service.getYear(params.year))
			)
			.post(
				'/:year/generate',
				{
					beforeHandle: guard,
					params: yearParams,
					detail: { tags: ['Admin: Recap'] },
				},
				async ({ params, set }) => {
					set.status = 202
					try {
						return await service.startGeneration(params.year)
					} catch (error) {
						set.status = error instanceof RecapError ? error.status : 500
						if (error instanceof RecapError)
							return { error: error.code, code: error.code }
						console.error('[recap:admin]', error)
						return { error: 'recap_admin_error', code: 'recap_admin_error' }
					}
				}
			)
			.post(
				'/:year/approve',
				{ beforeHandle: guard, params: yearParams },
				({ params, store, set }) =>
					respond(set, () =>
						service.approveYear(params.year, actorId(store))
					)
			)
			.post(
				'/:year/unpublish',
				{ beforeHandle: guard, params: yearParams },
				({ params, store, set }) =>
					respond(set, () =>
						service.unpublishYear(params.year, actorId(store))
					)
			)
			.get(
				'/:year/users',
				{
					beforeHandle: guard,
					params: yearParams,
					query: t.Object({
						q: t.Optional(t.String({ maxLength: 100 })),
						limit: t.Optional(
							t.Numeric({ minimum: 1, maximum: 100 })
						),
						offset: t.Optional(t.Numeric({ minimum: 0 })),
						sort: t.Optional(
							t.Union([t.Literal('score'), t.Literal('username')])
						),
					}),
				},
				({ params, query, set }) =>
					respond(set, () =>
						service.listUsers(params.year, {
							q: query.q,
							limit: query.limit,
							offset: query.offset,
							sort: query.sort,
						})
					)
			)
			.get(
				'/:year/users/:userId',
				{ beforeHandle: guard, params: userParams },
				({ params, set }) =>
					respond(set, () =>
						service.previewUser(params.year, params.userId)
					)
			)
	)

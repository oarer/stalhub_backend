import { t } from 'elysia'
import { type AuthContext, fromStore, requireAuth } from '@/utils/auth.guard'
import { createElysia } from '@/utils/elysia'
import { jwtPlugin } from '@/utils/jwt.plugin'
import { rejectOnXss } from '@/utils/xss-guard'
import { BuildSyncError, buildSyncService } from './build-sync.service'
import { parseSavedBuild } from './schema'

const params = t.Object({
	id: t.String({ minLength: 1, maxLength: 100 }),
})
const putBody = t.Object({
	build: t.Unknown(),
	revision: t.Nullable(t.Integer({ minimum: 1 })),
})
const deleteBody = t.Object({
	revision: t.Integer({ minimum: 1 }),
})

async function respond<T>(
	set: { status?: number | string },
	run: () => Promise<T>
): Promise<T | { error: string } | Response> {
	try {
		const value = await run()
		return value ?? new Response(null, { status: 204 })
	} catch (error) {
		if (error instanceof BuildSyncError) {
			set.status = error.status
			return { error: error.code }
		}
		console.error(
			'[build-sync]',
			(error as { code?: string })?.code ?? 'UNEXPECTED_ERROR'
		)
		set.status = 500
		return { error: 'BUILD_SYNC_ERROR' }
	}
}

function clientIp(request: Request): string {
	return (
		request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
		request.headers.get('x-real-ip') ??
		'?'
	)
}

async function authenticate({ cookie, jwt, request, set }: Omit<AuthContext, 'store'>) {
	const store = {}
	const error = await requireAuth({ cookie, jwt, request, set, store })
	return { error, userId: fromStore(store).user_id }
}

export const buildSyncRoutes = createElysia().group('/build-sync', (app) =>
	app
		.use(jwtPlugin)
		.onBeforeHandle(({ set }) => {
			set.headers['Cache-Control'] = 'private, no-store'
		})
		.get(
			'',
			{ detail: { tags: ['Builds'] } },
			async ({ cookie, jwt, request, set }) => {
				const { error, userId } = await authenticate({ cookie, jwt, request, set })
				if (error) return error
				return respond(set, () => buildSyncService.list(userId))
			}
		)
		.put(
			'/:id',
			{
				params,
				body: putBody,
				detail: { tags: ['Builds'] },
			},
			async ({ params, body, set, request, cookie, jwt }) => {
				const { error, userId } = await authenticate({ cookie, jwt, request, set })
				if (error) return error
				const parsed = parseSavedBuild(body.build)
				if (!parsed.ok) {
					set.status = 422
					return { error: parsed.error }
				}

				const user_id = userId
				if (parsed.value.name || parsed.value.tags?.length) {
					const xss = await rejectOnXss({
						fields: {
							name: parsed.value.name,
							tags: parsed.value.tags?.join(' '),
						},
						user_id,
						ip: clientIp(request),
						route: 'PUT /build-sync/:id',
					})
					if (xss) {
						set.status = 400
						return {
							error: `Invalid content in field: ${xss.field}`,
						}
					}
				}

				return respond(set, async () => ({
					build: await buildSyncService.put(
						user_id,
						params.id,
						parsed.value,
						body.revision
					),
				}))
			}
		)
		.delete(
			'/:id',
			{
				params,
				body: deleteBody,
				detail: { tags: ['Builds'] },
			},
			async ({ params, body, set, request, cookie, jwt }) => {
				const { error, userId } = await authenticate({ cookie, jwt, request, set })
				if (error) return error
				return respond(set, () =>
					buildSyncService.remove(userId, params.id, body.revision)
				)
			}
		)
)

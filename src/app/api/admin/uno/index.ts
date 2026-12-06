import { t } from 'elysia'
import { fromStore, requireAdmin, requireAuth } from '@/utils/auth.guard'
import { createElysia } from '@/utils/elysia'
import { jwtPlugin } from '@/utils/jwt.plugin'
import {
	getUnoMaintenance,
	setUnoMaintenance,
} from '@/app/api/uno/maintenance'
import {
	banUnoUser,
	listUnoBans,
	listUnoUserStats,
	unbanUnoUser,
} from './uno.service'

const DEFAULT_TAKE = 50
const MAX_TAKE = 100
const DEFAULT_BAN_REASON = 'Ручная блокировка аккаунта'

const userIdParams = t.Object({
	user_id: t.Numeric({ minimum: 1 }),
})

export const unoAdminRoutes = createElysia().group('/uno', (app) =>
	app
		.use(jwtPlugin)
		.get(
			'/accounts',
			{
				beforeHandle: [requireAuth, requireAdmin],
				query: t.Object({
					take: t.Optional(t.Numeric()),
				}),
				detail: {
					tags: ['Admin'],
					summary: 'Per-account request frequency to UNO API (24h)',
				},
			},
			async ({ query }) =>
				listUnoUserStats(
					Math.min(Math.max(query.take ?? DEFAULT_TAKE, 1), MAX_TAKE)
				)
		)
		.get(
			'/bans',
			{
				beforeHandle: [requireAuth, requireAdmin],
				detail: {
					tags: ['Admin'],
					summary: 'List manual UNO account bans',
				},
			},
			async () => listUnoBans()
		)
		.post(
			'/bans',
			{
				beforeHandle: [requireAuth, requireAdmin],
				body: t.Object({
					user_id: t.Numeric({ minimum: 1 }),
					reason: t.Optional(t.String({ maxLength: 200 })),
				}),
				detail: {
					tags: ['Admin'],
					summary: 'Manually ban account from UNO API',
				},
			},
			async ({ body, store }) =>
				banUnoUser(
					body.user_id,
					body.reason?.trim() || DEFAULT_BAN_REASON,
					String(fromStore(store).user_id)
				)
		)
		.delete(
			'/bans/:user_id',
			{
				beforeHandle: [requireAuth, requireAdmin],
				params: userIdParams,
				detail: {
					tags: ['Admin'],
					summary: 'Remove manual UNO account ban',
				},
			},
			async ({ params }) => {
				await unbanUnoUser(params.user_id)
				return { ok: true }
			}
		)
		.get(
			'/maintenance',
			{
				beforeHandle: [requireAuth, requireAdmin],
				detail: {
					tags: ['Admin'],
					summary: 'Read UNO maintenance mode state',
				},
			},
			async () => getUnoMaintenance(true)
		)
		.put(
			'/maintenance',
			{
				beforeHandle: [requireAuth, requireAdmin],
				body: t.Object({
					enabled: t.Boolean(),
					message: t.Optional(t.String({ maxLength: 500 })),
				}),
				detail: {
					tags: ['Admin'],
					summary: 'Enable or disable UNO maintenance mode',
				},
			},
			async ({ body, store }) =>
				setUnoMaintenance(
					{ enabled: body.enabled, message: body.message },
					fromStore(store).user_id
				)
		)
)

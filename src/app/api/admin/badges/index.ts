import { t } from 'elysia'

import { requireAdmin, requireAuth } from '@/utils/auth.guard'
import { createElysia } from '@/utils/elysia'
import { jwtPlugin } from '@/utils/jwt.plugin'
import { badgesService } from './badges.service'

export const badgesRoutes = createElysia().group('/badges', (app) =>
	app
		.use(jwtPlugin)
		.get(
			'',
			{
				beforeHandle: [requireAuth, requireAdmin],
				detail: { tags: ['Admin'] },
			},
			async () => badgesService.list()
		)

		.get(
			'/:id',
			{
				beforeHandle: [requireAuth, requireAdmin],
				params: t.Object({ id: t.Numeric() }),
				detail: { tags: ['Admin'] },
			},
			async ({ params, set }) => {
				const result = await badgesService.get(Number(params.id))
				if (!result) {
					set.status = 404
					return { error: 'Badge not found' }
				}
				return result
			}
		)

		.post(
			'/image',
			{
				beforeHandle: [requireAuth, requireAdmin],
				body: t.Object({
					file: t.File({ maxSize: '10m' }),
					previous_url: t.Optional(t.String()),
				}),
				detail: { tags: ['Admin'] },
			},
			async ({ body, set }) => {
				const file = Buffer.from(await body.file.arrayBuffer())
				const result = await badgesService.uploadImage(
					file,
					body.previous_url
				)
				if ('error' in result) {
					set.status =
						result.error === 'image_storage_error' ? 500 : 422
					return result
				}
				return result
			}
		)

		.post(
			'',
			{
				beforeHandle: [requireAuth, requireAdmin],
				body: t.Object({
					name: t.String({}),
					icon: t.Optional(t.String()),
					color: t.Optional(t.String()),
					image: t.Optional(t.String()),
				}),
				detail: { tags: ['Admin'] },
			},
			async ({ body }) => {
				const result = await badgesService.create(
					body.name,
					body.icon,
					body.color,
					body.image
				)
				if ('error' in result) return result
				return result
			}
		)

		.patch(
			'/:id',
			{
				beforeHandle: [requireAuth, requireAdmin],
				params: t.Object({ id: t.Numeric() }),
				body: t.Object({
					name: t.Optional(t.String()),
					icon: t.Optional(t.String()),
					color: t.Optional(t.String()),
					image: t.Optional(t.Nullable(t.String())),
				}),
				detail: { tags: ['Admin'] },
			},
			async ({ params, body, set }) => {
				const result = await badgesService.update(
					Number(params.id),
					body
				)
				if (!result) {
					set.status = 404
					return { error: 'Badge not found' }
				}
				if ('error' in result) return result
				return result
			}
		)

		.delete(
			'/:id',
			{
				beforeHandle: [requireAuth, requireAdmin],
				params: t.Object({ id: t.Numeric() }),
				detail: { tags: ['Admin'] },
			},
			async ({ params }) => {
				const ok = await badgesService.remove(Number(params.id))
				if (!ok) return { error: 'Badge not found' }
				return { success: true }
			}
		)

		.post(
			'/:id/users/:user_id',
			{
				beforeHandle: [requireAuth, requireAdmin],
				params: t.Object({
					id: t.Numeric(),
					user_id: t.Numeric(),
				}),
				detail: { tags: ['Admin'] },
			},
			async ({ params, set }) => {
				const result = await badgesService.assignToUser(
					Number(params.user_id),
					Number(params.id)
				)
				if (!result) {
					set.status = 404
					return { error: 'User or Badge not found' }
				}
				if ('error' in result) return result
				return result
			}
		)

		.delete(
			'/:id/users/:user_id',
			{
				beforeHandle: [requireAuth, requireAdmin],
				params: t.Object({
					id: t.Numeric(),
					user_id: t.Numeric(),
				}),
				detail: { tags: ['Admin'] },
			},
			async ({ params, set }) => {
				const result = await badgesService.removeFromUser(
					Number(params.user_id),
					Number(params.id)
				)
				if (!result) {
					set.status = 404
					return { error: 'User not found' }
				}
				return result
			}
		)

		.get(
			'/user/:user_id',
			{
				beforeHandle: [requireAuth, requireAdmin],
				params: t.Object({ user_id: t.Numeric() }),
				detail: { tags: ['Admin'] },
			},
			async ({ params, set }) => {
				const result = await badgesService.getUserBadges(
					Number(params.user_id)
				)
				if (!result) {
					set.status = 404
					return { error: 'User not found' }
				}
				return result
			}
		)
)

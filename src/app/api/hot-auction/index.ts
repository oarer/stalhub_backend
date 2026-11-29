import { t } from 'elysia'
import { fromStore, requireAdmin, requireAuth } from '@/utils/auth.guard'
import { createElysia } from '@/utils/elysia'
import { jwtPlugin } from '@/utils/jwt.plugin'
import {
	getStats,
	type HotAuctionAdminHub,
	HotAuctionCrmError,
	kickConnection,
	listConnections,
	patchConfig,
} from './crm'
import type { HotAuctionHub } from './hub'
import { HotAuctionSettingsError, loadHotAuctionConfig } from './settings'

// Compile-time proof that the live hub satisfies the admin CRM contract.
type HubContract = HotAuctionHub extends HotAuctionAdminHub ? true : never
const hubContract: HubContract = true
void hubContract

const actorId = (store: Record<string, unknown>): number =>
	fromStore(store).user_id

async function authorize(context: Parameters<typeof requireAuth>[0]) {
	if (!context.store) context.store = {}
	return requireAuth(context)
}

const guard = [authorize, requireAdmin]

async function defaultHub(): Promise<HotAuctionAdminHub> {
	const { hotAuctionHub } = await import('./hub')
	return hotAuctionHub
}

function fail(set: { status?: number | string }, error: unknown) {
	if (error instanceof HotAuctionSettingsError)
		return respond(set, 422, error.code, error.message)
	if (error instanceof HotAuctionCrmError)
		return respond(set, error.status, error.code, error.message)
	console.error('[hot-auction] admin request failed:', error)
	return respond(set, 500, 'internal_error', 'Internal error')
}

function respond(
	set: { status?: number | string },
	status: number,
	code: string,
	message: string
) {
	set.status = status
	return { error: message, code }
}

export function createHotAuctionAdminRoutes(
	resolveHub: () => Promise<HotAuctionAdminHub> = defaultHub
) {
	return createElysia().group('/hot-auction', (app) =>
		app
			.use(jwtPlugin)
			.get(
				'/stats',
				{
					beforeHandle: guard,
					detail: {
						tags: ['Admin'],
						summary: 'Hot auction live statistics',
					},
				},
				async ({ set }) => {
					try {
						return getStats(await resolveHub())
					} catch (error) {
						return fail(set, error)
					}
				}
			)
			.get(
				'/connections',
				{
					beforeHandle: guard,
					query: t.Object({
						topic: t.Optional(t.String()),
						region: t.Optional(t.String()),
						user: t.Optional(t.String()),
						limit: t.Optional(t.String()),
						offset: t.Optional(t.String()),
					}),
					detail: {
						tags: ['Admin'],
						summary: 'List live hot auction connections',
					},
				},
				async ({ query, set }) => {
					try {
						return listConnections(await resolveHub(), query)
					} catch (error) {
						return fail(set, error)
					}
				}
			)
			.delete(
				'/connections/:id',
				{
					beforeHandle: guard,
					params: t.Object({
						id: t.String({ minLength: 1, maxLength: 128 }),
					}),
					body: t.Optional(
						t.Object({
							reason: t.Optional(t.String({ maxLength: 500 })),
						})
					),
					detail: {
						tags: ['Admin'],
						summary: 'Kick a live hot auction connection',
					},
				},
				async ({ params, body, store, set }) => {
					try {
						const reason = (body as { reason?: string } | undefined)
							?.reason
						return await kickConnection(
							await resolveHub(),
							params.id,
							actorId(store),
							reason
						)
					} catch (error) {
						return fail(set, error)
					}
				}
			)
			.get(
				'/config',
				{
					beforeHandle: guard,
					detail: {
						tags: ['Admin'],
						summary: 'Hot auction runtime configuration',
					},
				},
				async ({ set }) => {
					try {
						return await loadHotAuctionConfig()
					} catch (error) {
						return fail(set, error)
					}
				}
			)
			.patch(
				'/config',
				{
					beforeHandle: guard,
					body: t.Unknown(),
					detail: {
						tags: ['Admin'],
						summary: 'Update hot auction runtime configuration',
					},
				},
				async ({ body, store, set }) => {
					try {
						return await patchConfig(
							await resolveHub(),
							body,
							actorId(store)
						)
					} catch (error) {
						return fail(set, error)
					}
				}
			)
	)
}

export const hotAuctionAdminRoutes = createHotAuctionAdminRoutes()

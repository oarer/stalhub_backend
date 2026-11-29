import '@/setup-typebox'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHmac, randomUUID } from 'node:crypto'

const enabled = process.env.STALHUB_HOT_AUCTION_TEST === '1'
const prefix = `hot_auction_${Date.now()}`

if (!enabled) {
	test.skip(
		'Hot auction CRM integration tests require STALHUB_HOT_AUCTION_TEST=1'
	)
} else {
	const databaseUrl = new URL(process.env.DATABASE_URL ?? '')
	if (
		!['localhost', '127.0.0.1'].includes(databaseUrl.hostname) ||
		databaseUrl.pathname !== '/stalhub_hot_auction_crm_test'
	) {
		test.skip(
			'Hot auction CRM tests require a disposable stalhub_hot_auction_crm_test database'
		)
	} else {
		describe('hot auction CRM admin endpoints', () => {
			let db: typeof import('../../../src/lib/prisma').prisma
			let app: ReturnType<
				typeof import('../../../src/utils/elysia').createElysia
			>
			const users: Record<string, { id: number; cookie: string }> = {}
			const calls: { kicks: string[]; configured: unknown[] } = {
				kicks: [],
				configured: [],
			}
			let userId = 0

			async function request(
				path: string,
				who = 'admin',
				method = 'GET',
				body?: unknown
			) {
				return app.handle(
					new Request(
						`http://localhost/api/v1/admin/hot-auction${path}`,
						{
							method,
							headers: {
								...(users[who]
									? { cookie: users[who].cookie }
									: {}),
								...(body === undefined
									? {}
									: { 'content-type': 'application/json' }),
							},
							...(body === undefined
								? {}
								: { body: JSON.stringify(body) }),
						}
					)
				)
			}

			async function json(
				path: string,
				who = 'admin',
				method = 'GET',
				body?: unknown,
				expected = 200
			) {
				const response = await request(path, who, method, body)
				const value = await response.json()
				expect({ status: response.status }).toEqual({
					status: expected,
				})
				return value
			}

			beforeAll(async () => {
				process.env.NODE_ENV = 'development'
				process.env.JWT_SECRET =
					'hot-auction-crm-test-only-key-0123456789'
				db = (await import('../../../src/lib/prisma')).prisma

				const settings = await import(
					'../../../src/app/api/hot-auction/settings'
				)
				const { createHotAuctionAdminRoutes } = await import(
					'../../../src/app/api/hot-auction'
				)
				const { createElysia } = await import(
					'../../../src/utils/elysia'
				)

				const fake = {
					snapshot: () => [
						{
							id: 'conn-1',
							user_id: userId,
							username: 'viewer',
							ip: '127.0.0.1',
							topics: ['hot-auction'],
							regions: ['ru'],
							subscriptions: [
								{
									region: 'ru',
									item_id: '11205',
									game_id: '11205',
								},
							],
							connected_at: '2026-11-29T00:00:00.000Z',
							last_message_at: '2026-11-29T00:01:00.000Z',
							messages: 4,
						},
					],
					kick: (id: string) => {
						calls.kicks.push(id)
						return id === 'conn-1'
					},
					stats: () => ({
						connections: 1,
						unique_users: 1,
						active_channels: 1,
						upstream_rps: 0,
						upstream_requests_per_minute: 2,
						cache_hits: 3,
						cache_misses: 1,
						errors: 0,
						dropped: 0,
						average_latency_ms: 12.5,
					}),
					configure: (value: unknown) => {
						calls.configured.push(value)
					},
				}
				app = createElysia({ prefix: '/api/v1/admin' }).use(
					createHotAuctionAdminRoutes(async () => fake)
				) as typeof app

				const permission = await db.permission.upsert({
					where: { name: 'user:manage' },
					create: { name: 'user:manage' },
					update: {},
				})
				const role = await db.role.create({
					data: {
						name: `${prefix}_admin`,
						permissions: { connect: { id: permission.id } },
					},
				})
				const plain = await db.role.create({
					data: { name: `${prefix}_plain` },
				})
				for (const [name, admin] of [
					['admin', true],
					['plain', false],
					['guest', false],
				] as const) {
					const user = await db.user.create({
						data: {
							username: `${prefix}_${name}`,
							name,
							user_settings: { create: {} },
							roles: {
								connect: { id: admin ? role.id : plain.id },
							},
						},
					})
					users[name] = { id: user.id, cookie: '' }
					if (admin) userId = user.id
				}
				for (const [name, entry] of Object.entries(users)) {
					const session = await db.sessions.create({
						data: { user_id: entry.id, session_id: randomUUID() },
					})
					const encode = (value: unknown) =>
						Buffer.from(JSON.stringify(value)).toString('base64url')
					const data = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(
						{
							sub: String(entry.id),
							sid: session.session_id,
							username: `${prefix}_${name}`,
							role: [],
							exp: Math.floor(Date.now() / 1000) + 3600,
						}
					)}`
					entry.cookie = `access_token=${data}.${createHmac(
						'sha256',
						process.env.JWT_SECRET as string
					)
						.update(data)
						.digest('base64url')}`
				}
				await settings.invalidateHotAuctionSettingsCache()
			})

			afterAll(async () => {
				if (!db) return
				await db.hotAuctionConfig.deleteMany({})
				await db.adminAuditLog.deleteMany({
					where: { entity: { startsWith: 'hot_auction' } },
				})
				await db.sessions.deleteMany({
					where: {
						user_id: { in: Object.values(users).map((u) => u.id) },
					},
				})
				await db.user.deleteMany({
					where: {
						id: { in: Object.values(users).map((u) => u.id) },
					},
				})
				await db.role.deleteMany({
					where: { name: { startsWith: prefix } },
				})
				await db.$disconnect()
			})

			test('rejects unauthenticated and non-admin callers', async () => {
				const denied = await json(
					'/stats',
					'guest',
					'GET',
					undefined,
					403
				)
				expect(denied.error).toBeDefined()
				await json('/connections')
			})

			test('returns live stats from the hub', async () => {
				const stats = await json('/stats')
				expect(stats).toEqual({
					connections: 1,
					unique_users: 1,
					active_channels: 1,
					upstream_rps: 0,
					upstream_requests_per_minute: 2,
					cache_hits: 3,
					cache_misses: 1,
					errors: 0,
					dropped: 0,
					average_latency_ms: 12.5,
				})
			})

			test('lists connections with pagination and filters', async () => {
				const page = await json('/connections?limit=10&offset=0')
				expect(page).toMatchObject({ total: 1, limit: 10, offset: 0 })
				expect(page.connections[0]).toMatchObject({
					id: 'conn-1',
					topics: ['hot-auction'],
					subscriptions: [
						{ region: 'ru', item_id: '11205', game_id: '11205' },
					],
				})
				expect(
					(await json(`/connections?user=${users.admin.id}`)).total
				).toBe(1)
				expect((await json('/connections?region=eu')).total).toBe(0)
				await json(
					'/connections?limit=0',
					'admin',
					'GET',
					undefined,
					400
				)
				await json(
					'/connections?topic=hot-auction',
					'plain',
					'GET',
					undefined,
					403
				)
			})

			test('kick writes an audit entry and reports missing ids', async () => {
				const result = await json(
					'/connections/conn-1',
					'admin',
					'DELETE',
					{
						reason: 'abuse',
					}
				)
				expect(result).toEqual({ id: 'conn-1', reason: 'abuse' })
				expect(calls.kicks).toContain('conn-1')
				const audit = await db.adminAuditLog.findFirst({
					where: { action: 'hot_auction.kick', entity_id: 'conn-1' },
					orderBy: { id: 'desc' },
				})
				expect(audit).not.toBeNull()
				expect(audit?.meta).toMatchObject({ reason: 'abuse' })
				expect(audit?.actor_id).toBe(users.admin.id)

				const missing = await request(
					'/connections/unknown',
					'admin',
					'DELETE'
				)
				expect(missing.status).toBe(404)
				await request('/connections/conn-1', 'guest', 'DELETE').then(
					(response) => expect(response.status).toBe(403)
				)
			})

			test('config defaults to the env baseline before a row exists', async () => {
				await db.hotAuctionConfig.deleteMany({})
				const { invalidateHotAuctionSettingsCache } = await import(
					'../../../src/app/api/hot-auction/settings'
				)
				invalidateHotAuctionSettingsCache()
				const config = await json('/config')
				expect(config).toMatchObject({
					enabled: true,
					ttl_ms: 15_000,
					jitter_min_ms: 500,
					jitter_max_ms: 2500,
					max_items_per_conn: 2,
					allowed_regions: ['ru', 'eu'],
					allowed_items: [],
					auth_required: true,
					updated_at: null,
					updated_by: null,
				})
			})

			test('patch persists settings, reconfigures the hub and audits', async () => {
				const patched = await json('/config', 'admin', 'PATCH', {
					ttl_ms: 20_000,
					jitter_min_ms: 100,
					jitter_max_ms: 900,
					max_items_per_conn: 3,
					allowed_regions: ['eu'],
					allowed_items: ['11205', ' 3310 '],
				})
				expect(patched).toMatchObject({
					ttl_ms: 20_000,
					jitter_min_ms: 100,
					jitter_max_ms: 900,
					max_items_per_conn: 3,
					allowed_regions: ['eu'],
					allowed_items: ['11205', '3310'],
					updated_by: users.admin.id,
				})
				expect(
					calls.configured[calls.configured.length - 1]
				).toMatchObject({
					ttl_ms: 20_000,
				})

				const row = await db.hotAuctionConfig.findUniqueOrThrow({
					where: { id: 1 },
				})
				expect(row.ttl_ms).toBe(20_000)
				expect(row.allowed_items).toEqual(['11205', '3310'])
				expect(row.updated_by).toBe(users.admin.id)

				const audit = await db.adminAuditLog.findFirst({
					where: { action: 'hot_auction.config.update' },
					orderBy: { id: 'desc' },
				})
				expect(audit?.actor_id).toBe(users.admin.id)

				const reread = await json('/config')
				expect(reread).toMatchObject({
					ttl_ms: 20_000,
					allowed_items: ['11205', '3310'],
				})
			})

			test('patch validates ranges, regions and unknown keys', async () => {
				for (const [body, status] of [
					[{ ttl_ms: 500 }, 422],
					[{ jitter_min_ms: 5000, jitter_max_ms: 100 }, 422],
					[{ max_items_per_conn: 0 }, 422],
					[{ allowed_regions: [] }, 422],
					[{ allowed_regions: ['us'] }, 422],
					[{ allowed_items: ['bad item'] }, 422],
					[{ unknown: true }, 422],
				] as const) {
					await json('/config', 'admin', 'PATCH', body, status)
				}
				const row = await db.hotAuctionConfig.findUniqueOrThrow({
					where: { id: 1 },
				})
				expect(row.ttl_ms).toBe(20_000)
			})

			test('non-admin cannot patch config', async () => {
				await json('/config', 'plain', 'PATCH', { ttl_ms: 30_000 }, 403)
				await json('/config', 'guest', 'GET', undefined, 403)
			})

			test('lists and kicks an authenticated socket serving UNO lots', async () => {
				const { createElysia } = await import('@/utils/elysia')
				const { createWsRoutes } = await import('@/ws')
				const { HotAuctionHub } = await import(
					'@/app/api/hot-auction/hub'
				)
				const { createHotAuctionAdminRoutes } = await import(
					'@/app/api/hot-auction'
				)
				const hub = new HotAuctionHub({
					cache: {
						get: async () => null,
						set: async () => undefined,
					},
					fetchLots: async (_region, itemId) => ({
						lots: [{ item_id: Number(itemId), date_start_sec: 1 }],
					}),
					jitter: () => 0,
					graceMs: 10,
				})
				const server = createElysia()
					.use(createWsRoutes([], hub))
					.group('/api/v1/admin', (admin) =>
						admin.use(createHotAuctionAdminRoutes(async () => hub))
					)
					.listen({ hostname: '127.0.0.1', port: 0 })
				const base = `http://127.0.0.1:${server.server?.port}`
				const crm = (path: string, method = 'GET', data?: unknown) =>
					fetch(`${base}/api/v1/admin/hot-auction${path}`, {
						method,
						headers: {
							cookie: users.admin.cookie,
							...(data !== undefined && {
								'content-type': 'application/json',
							}),
						},
						body:
							data === undefined
								? undefined
								: JSON.stringify(data),
					})
				let socket: WebSocket | undefined
				try {
					const config = await crm('/config', 'PATCH', {
						allowed_regions: ['ru'],
						allowed_items: ['y57k'],
						max_channels: 0,
					})
					expect(config.status).toBe(200)
					const Client = WebSocket as unknown as new (
						url: string,
						options: { headers: Record<string, string> }
					) => WebSocket
					const ws = new Client(
						`${base.replace('http:', 'ws:')}/ws`,
						{ headers: { cookie: users.plain.cookie } }
					)
					socket = ws
					const lots = Promise.withResolvers<unknown>()
					const closed = Promise.withResolvers<number>()
					ws.addEventListener(
						'close',
						(event) => closed.resolve(event.code),
						{ once: true }
					)
					ws.addEventListener('message', (event) => {
						const message = JSON.parse(String(event.data))
						if (message.type === 'ready')
							ws.send(
								JSON.stringify({
									type: 'subscribe',
									topic: 'hot-auction',
									region: 'ru',
									itemId: 'y57k',
								})
							)
						if (message.type === 'lots') lots.resolve(message)
						if (message.type === 'error')
							lots.reject(new Error(message.message))
					})
					expect(await lots.promise).toMatchObject({
						gameId: '11205',
						itemId: 'y57k',
						total: 1,
					})
					const { connections } = await (
						await crm('/connections?region=ru')
					).json()
					expect(connections).toHaveLength(1)
					expect(connections[0]).toMatchObject({
						user_id: users.plain.id,
						subscriptions: [
							{ region: 'ru', item_id: 'y57k', game_id: '11205' },
						],
					})
					const kicked = await crm(
						`/connections/${connections[0].id}`,
						'DELETE',
						{ reason: 'e2e' }
					)
					expect(kicked.status).toBe(200)
					expect(await closed.promise).toBe(4403)
				} finally {
					socket?.close()
					await server.stop(true)
				}
			})
		})
	}
}

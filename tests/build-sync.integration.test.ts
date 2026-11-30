import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHmac, randomUUID } from 'node:crypto'
import { ArtQuality } from '../src/types/build.type'
import {
	BUILD_SYNC_LIMIT,
	BuildSyncError,
} from '../src/app/api/build-sync/build-sync.service'
import {
	BUILD_SYNC_MAX_BYTES,
	parseSavedBuild,
} from '../src/app/api/build-sync/schema'

const sampleBuild = {
	arts: [
		{
			instance_id: randomUUID(),
			item_id: 'art-1',
			percent: 115,
			potential: 5,
			selected_stats: ['stat.a', null],
			quality_class: 'ART_QUALITY_UNCOMMON',
		},
	],
	boost: {
		'item.effects.effect_type.long_time_medicine': 'boost-1',
		'item.effects.effect_type.mobility': null,
	},
	armor: { id: 'armor-1', level: 15 },
	container: { id: 'cont-1', slots: [null] as (string | null)[] },
	reaction: 'stalker.artefact_properties.factor.reaction_to_burn',
	sickness: { rad: 2 },
}

const sampleDefaults = {
	art: { percent: 85, potential: 0 },
	armor: { level: 15 },
	sicknessDisplay: 'new' as const,
}

const sampleSavedBuild = (id = randomUUID(), now = Date.now()) => ({
	id,
	name: 'Сборка для синхронизации',
	build: structuredClone(sampleBuild),
	defaults: structuredClone(sampleDefaults),
	apiBuildId: 'a1b2c3d4',
	tags: ['fat', 'speed'],
	createdAt: now,
	updatedAt: now,
})

describe('build sync payload validation', () => {
	test('accepts a full saved build and keeps unknown presentation fields', () => {
		const input = sampleSavedBuild()
		input.build.container = {
			id: 'cont-1',
			slots: [null, input.build.arts[0].instance_id],
		}
		;(input.build as Record<string, unknown>).future_field = { x: 1 }
		const result = parseSavedBuild(input)
		expect(result.ok).toBe(true)
		if (!result.ok) return
		expect(result.value.id).toBe(input.id)
		expect(result.value.tags).toEqual(['fat', 'speed'])
		expect(
			(result.value.build as Record<string, unknown>).future_field
		).toEqual({ x: 1 })
	})

	test('accepts a numeric apiBuildId and stores it as a string', () => {
		const input = { ...sampleSavedBuild(), apiBuildId: 2 }
		const result = parseSavedBuild(input)
		expect(result.ok).toBe(true)
		if (!result.ok) return
		expect(result.value.apiBuildId).toBe('2')
	})

	test('accepts builds without optional fields', () => {
		const input = sampleSavedBuild()
		delete (input as Record<string, unknown>).apiBuildId
		delete (input as Record<string, unknown>).tags
		delete (input.build as Record<string, unknown>).container
		expect(parseSavedBuild(input).ok).toBe(true)
	})

	test('rejects malformed builds instead of silently accepting them', () => {
		const cases: unknown[] = [
			null,
			'build',
			{ ...sampleSavedBuild(), id: 'not-a-uuid' },
			{ ...sampleSavedBuild(), createdAt: -1 },
			{ ...sampleSavedBuild(), createdAt: 1.5 },
			{ ...sampleSavedBuild(), createdAt: 2 ** 60 },
			{
				...sampleSavedBuild(),
				build: { ...sampleBuild, arts: 'many' },
			},
			{
				...sampleSavedBuild(),
				build: {
					...sampleBuild,
					arts: Array.from({ length: 16 }, () => sampleBuild.arts[0]),
				},
			},
			{
				...sampleSavedBuild(),
				build: {
					...sampleBuild,
					arts: [{ ...sampleBuild.arts[0], percent: Number.NaN }],
				},
			},
			{
				...sampleSavedBuild(),
				build: {
					...sampleBuild,
					arts: [
						{
							...sampleBuild.arts[0],
							quality_class: 'NOT_A_QUALITY',
						},
					],
				},
			},
			{
				...sampleSavedBuild(),
				build: {
					...sampleBuild,
					boost: { 'item.effects.effect_type.mobility': 42 },
				},
			},
			{
				...sampleSavedBuild(),
				tags: Array.from({ length: 21 }, () => 't'),
			},
			{ ...sampleSavedBuild(), tags: ['\0bad'] },
		]
		for (const input of cases) expect(parseSavedBuild(input).ok).toBe(false)
	})

	test('accepts and normalises legacy camelCase artifact fields', () => {
		const input = sampleSavedBuild()
		;(input.build as Record<string, unknown>).arts = [
			{
				instanceId: 'legacy-instance',
				itemId: 'legacy-item',
				percent: 100,
				potential: 0,
				selectedStats: ['a', null],
				qualityClass: 'ART_QUALITY_RARE',
			},
		]
		const result = parseSavedBuild(input)
		expect(result.ok).toBe(true)
		if (!result.ok) return
		expect(result.value.build.arts[0]).toEqual({
			instance_id: 'legacy-instance',
			item_id: 'legacy-item',
			percent: 100,
			potential: 0,
			selected_stats: ['a', null],
			quality_class: ArtQuality.ART_QUALITY_RARE,
		})
	})

	test('rejects an oversized serialized build', () => {
		const input = sampleSavedBuild()
		;(input.build as Record<string, unknown>).padding = 'x'.repeat(
			BUILD_SYNC_MAX_BYTES
		)
		const result = parseSavedBuild(input)
		expect(result).toEqual({
			ok: false,
			error: 'build payload exceeds maximum size',
		})
	})
})

const enabled = process.env.STALHUB_BUILD_SYNC_TEST === '1'
const databaseUrl = new URL(process.env.DATABASE_URL ?? 'http://invalid')

if (!enabled) {
	test.skip('build sync integration tests require STALHUB_BUILD_SYNC_TEST=1')
} else if (
	!['localhost', '127.0.0.1'].includes(databaseUrl.hostname) ||
	!databaseUrl.pathname.endsWith('_build_sync_test')
) {
	test.skip(
		'build sync tests require a disposable *_build_sync_test database'
	)
} else {
	describe('build sync HTTP contract', () => {
		let db: typeof import('../src/lib/prisma').prisma
		let app: ReturnType<typeof import('../src/utils/elysia').createElysia>
		const users: Record<string, { id: number; cookie: string }> = {}
		const prefix = `build_sync_${Date.now()}`

		function mintToken(userId: number, sessionId: string) {
			const encode = (value: unknown) =>
				Buffer.from(JSON.stringify(value)).toString('base64url')
			const header = encode({ alg: 'HS256', typ: 'JWT' })
			const payload = encode({
				sub: String(userId),
				sid: sessionId,
				exp: Math.floor(Date.now() / 1000) + 3600,
			})
			const token = `${header}.${payload}`
			const signature = createHmac(
				'sha256',
				process.env.JWT_SECRET as string
			)
				.update(token)
				.digest('base64url')
			return `access_token=${token}.${signature}`
		}

		async function request(
			path: string,
			who = '',
			method = 'GET',
			body?: unknown
		) {
			return app.handle(
				new Request(`http://localhost/api/v1/build-sync${path}`, {
					method,
					headers: {
						...(users[who] ? { cookie: users[who].cookie } : {}),
						...(body === undefined
							? {}
							: { 'content-type': 'application/json' }),
					},
					...(body === undefined
						? {}
						: { body: JSON.stringify(body) }),
				})
			)
		}

		async function json(
			path: string,
			who = '',
			method = 'GET',
			body?: unknown,
			expected = 200
		) {
			const response = await request(path, who, method, body)
			const text = await response.text()
			expect(response.status, text).toBe(expected)
			return text ? JSON.parse(text) : null
		}

		async function put(
			who: string,
			build: Record<string, unknown>,
			revision: number | null,
			expected = 200
		) {
			return json(
				`/${build.id}`,
				who,
				'PUT',
				{ build, revision },
				expected
			)
		}

		beforeAll(async () => {
			process.env.NODE_ENV = 'development'
			process.env.LAUNCHER_SOURCES = 'https://offline.invalid'
			process.env.LAUNCHER_AUTH_QUERY = 'offline'
			process.env.OPENAI_API_KEY = 'offline-test'
			if (!process.env.JWT_SECRET) {
				process.env.JWT_SECRET = 'build-sync-test-only-secret-key-32ch'
			}
			db = (await import('../src/lib/prisma')).prisma
			const { buildSyncRoutes } = await import(
				'../src/app/api/build-sync'
			)
			const { createElysia } = await import('../src/utils/elysia')
			app = createElysia({ prefix: '/api/v1' }).use(
				buildSyncRoutes
			) as typeof app

			for (const name of ['owner', 'other']) {
				const user = await db.user.create({
					data: { username: `${prefix}_${name}` },
				})
				const sessionId = randomUUID()
				await db.sessions.create({
					data: { user_id: user.id, session_id: sessionId },
				})
				users[name] = {
					id: user.id,
					cookie: mintToken(user.id, sessionId),
				}
			}
		})

		afterAll(async () => {
			if (!db) return
			await db.buildSync.deleteMany({
				where: {
					user_id: { in: Object.values(users).map((u) => u.id) },
				},
			})
			await db.user.deleteMany({
				where: { id: { in: Object.values(users).map((u) => u.id) } },
			})
			await db.$disconnect()
		})

		test('requires an authenticated session', async () => {
			await json('', '', 'GET', undefined, 401)
			await json(
				`/${randomUUID()}`,
				'',
				'PUT',
				{ build: sampleSavedBuild(), revision: null },
				401
			)
			await json(`/${randomUUID()}`, '', 'DELETE', { revision: 1 }, 401)
		})

		test('creates build with revision 1 and lists it for its owner only', async () => {
			const build = sampleSavedBuild()
			const created = await put('owner', build, null)
			expect(created).toEqual({ build: { ...build, revision: 1 } })
			expect(created.build.build.sickness).toEqual({ rad: 2 })

			const list = await json('', 'owner')
			expect(list.builds).toHaveLength(1)
			expect(list.builds[0]).toEqual({ ...build, revision: 1 })
			expect((await json('', 'other')).builds).toEqual([])
		})

		test('revision null on an existing build conflicts', async () => {
			const { builds } = await json('', 'owner')
			const existing = builds[0]
			await put('owner', existing, null, 409).then((body) =>
				expect(body).toEqual({ error: 'BUILD_SYNC_CONFLICT' })
			)
		})

		test('path id must match the payload id', async () => {
			const build = sampleSavedBuild()
			await json(
				`/${randomUUID()}`,
				'owner',
				'PUT',
				{ build, revision: null },
				422
			)
			expect((await json('', 'owner')).builds).toHaveLength(1)
		})

		test('updates only with the current revision and bumps it', async () => {
			const { builds } = await json('', 'owner')
			const current = builds[0]
			const next = {
				...current,
				name: 'Обновлённая сборка',
				updatedAt: current.updatedAt + 1000,
			}
			const updated = await put('owner', next, current.revision)
			expect(updated.build.revision).toBe(current.revision + 1)
			expect(updated.build.name).toBe('Обновлённая сборка')

			const stale = await put('owner', next, current.revision, 409)
			expect(stale).toEqual({ error: 'BUILD_SYNC_CONFLICT' })

			const missing = sampleSavedBuild()
			const missingBody = await put('owner', missing, 1, 409)
			expect(missingBody).toEqual({ error: 'BUILD_SYNC_CONFLICT' })
			expect((await json('', 'owner')).builds).toHaveLength(1)
		})

		test('deletes with the current revision, idempotently for missing ids', async () => {
			const { builds } = await json('', 'owner')
			const current = builds[0]
			const stale = await json(
				`/${current.id}`,
				'owner',
				'DELETE',
				{ revision: current.revision + 5 },
				409
			)
			expect(stale).toEqual({ error: 'BUILD_SYNC_CONFLICT' })
			expect((await json('', 'owner')).builds).toHaveLength(1)

			const first = await request(`/${current.id}`, 'owner', 'DELETE', {
				revision: current.revision,
			})
			expect(first.status).toBe(204)
			expect(await first.text()).toBe('')
			expect((await json('', 'owner')).builds).toHaveLength(0)

			const repeated = await request(
				`/${current.id}`,
				'owner',
				'DELETE',
				{ revision: current.revision }
			)
			expect(repeated.status).toBe(204)
			const unknown = await request(
				`/${randomUUID()}`,
				'owner',
				'DELETE',
				{ revision: 1 }
			)
			expect(unknown.status).toBe(204)
		})

		test('another user cannot see, overwrite or delete foreign builds', async () => {
			const build = sampleSavedBuild()
			const created = await put('owner', build, null)
			expect(created.build.revision).toBe(1)

			expect((await json('', 'other')).builds).toEqual([])
			const stolen = await put(
				'other',
				{ ...build, name: 'stolen' },
				1,
				409
			)
			expect(stolen).toEqual({ error: 'BUILD_SYNC_CONFLICT' })
			const deleted = await request(`/${build.id}`, 'other', 'DELETE', {
				revision: 1,
			})
			expect(deleted.status).toBe(204)

			const ownerList = await json('', 'owner')
			expect(ownerList.builds).toHaveLength(1)
			expect(ownerList.builds[0].name).toBe(build.name)
			expect(ownerList.builds[0].revision).toBe(1)
		})

		test('enforces the per-user limit under concurrent creates', async () => {
			await db.buildSync.deleteMany({
				where: { user_id: users.other.id },
			})
			const candidates = Array.from(
				{ length: BUILD_SYNC_LIMIT + 1 },
				() => sampleSavedBuild()
			)
			const responses = await Promise.all(
				candidates.map((build) =>
					request(`/${build.id}`, 'other', 'PUT', {
						build,
						revision: null,
					})
				)
			)
			const statuses = responses.map((r) => r.status)
			expect(statuses.filter((s) => s === 200)).toHaveLength(
				BUILD_SYNC_LIMIT
			)
			expect(statuses.filter((s) => s === 409)).toHaveLength(1)
			const conflict = await Promise.all(
				responses
					.filter((r) => r.status === 409)
					.map(async (r) => r.json())
			)
			expect(conflict).toEqual([{ error: 'BUILD_SYNC_LIMIT' }])
			expect(
				await db.buildSync.count({ where: { user_id: users.other.id } })
			).toBe(BUILD_SYNC_LIMIT)

			const extra = sampleSavedBuild()
			const rejected = await put('other', extra, null, 409)
			expect(rejected).toEqual({ error: 'BUILD_SYNC_LIMIT' })

			const existing = (await json('', 'other')).builds[0]
			const updated = await put(
				'other',
				{ ...existing, name: 'no new slot' },
				existing.revision
			)
			const removed = await request(
				`/${existing.id}`,
				'other',
				'DELETE',
				{ revision: updated.build.revision }
			)
			expect(removed.status).toBe(204)
			expect((await put('other', extra, null)).build.revision).toBe(1)
		})

		test('rejects invalid and oversized payloads without writing', async () => {
			const invalid = sampleSavedBuild()
			;(invalid.build as Record<string, unknown>).arts = [{ bad: true }]
			await put('owner', invalid, null, 422)

			const oversized = sampleSavedBuild()
			;(oversized.build as Record<string, unknown>).padding = 'x'.repeat(
				BUILD_SYNC_MAX_BYTES
			)
			const response = await put('owner', oversized, null, 422)
			expect(response).toEqual({
				error: 'build payload exceeds maximum size',
			})

			const stored = await db.buildSync.count({
				where: { user_id: users.owner.id },
			})
			expect(stored).toBe(1)
		})

		test('conflict errors carry a stable shape', () => {
			const error = new BuildSyncError(409, 'BUILD_SYNC_CONFLICT')
			expect(error.status).toBe(409)
			expect(error.code).toBe('BUILD_SYNC_CONFLICT')
		})
	})
}

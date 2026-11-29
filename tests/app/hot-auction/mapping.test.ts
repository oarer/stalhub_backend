import { describe, expect, test } from 'bun:test'
import {
	AUCTION_REGIONS,
	createGameIdResolver,
	type GameIdAliases,
	type ResolverOptions,
} from '@/app/api/hot-auction/mapping'
import table from '@/data/hot-auction-ids.json'

const staticResolver = (
	overrides: ResolverOptions = {},
	aliases: GameIdAliases = {}
) =>
	createGameIdResolver({
		aliases,
		loadSnapshot: null,
		version: null,
		...overrides,
	})

describe('hot auction id table', () => {
	test('has the documented shape', () => {
		const entries = Object.entries(table.items)

		expect(table.source).toBe('stalzone-item-ids')
		expect(table.encoding).toBe('base24')
		expect(entries).toHaveLength(8342)

		for (const [apiId, gameId] of entries) {
			expect(apiId).toMatch(/^[A-Za-z0-9_-]{4,5}$/)
			expect(Number.isInteger(gameId)).toBe(true)
			expect(gameId).toBeGreaterThan(0)
		}
	})

	test('keeps both columns unique', () => {
		expect(new Set(Object.keys(table.items)).size).toBe(8342)
		expect(new Set(Object.values(table.items)).size).toBe(8342)
	})

	test('stores the numeric clientId, not the base24 apiId', () => {
		expect(table.items.y57k).toBe(11205)
		expect(table.items.knmdv).toBe(20580)
		expect(table.items.nknq6).toBe(31440)
	})
})

describe('resolveGameId', () => {
	test('maps catalog apiIds to numeric UNO item ids', async () => {
		const resolve = staticResolver()

		expect(await resolve.resolve('y57k', 'ru')).toBe('11205')
		expect(await resolve.resolve('knmdv', 'ru')).toBe('20580')
		expect(await resolve.resolve('qyvk', 'eu')).toBe('1981')
		expect(await resolve.resolve('2d76', 'ru')).toBe('6120')
		expect(await resolve.resolve('7l5rj', 'eu')).toBe('20994')
	})

	test('covers items that never appear on the auction', async () => {
		const resolve = staticResolver()

		expect(await resolve.resolve('7zz9', 'ru')).toBe('12022')
		expect(await resolve.resolve('96nvy', 'eu')).toBe('25124')
	})

	test('accepts a numeric game id the table knows', async () => {
		const resolve = staticResolver()

		// the pre-conversion item pages use the numeric clientId as the id
		expect(await resolve.resolve('11205', 'ru')).toBe('11205')
		expect(await resolve.resolve('20580', 'eu')).toBe('20580')
		expect(await resolve.resolve('31440', 'ru')).toBe('31440')
	})

	test('prefers the alias override over the generated table', async () => {
		const resolve = staticResolver({}, { y57k: '4242' })

		expect(await resolve.resolve('y57k', 'ru')).toBe('4242')
		expect(await resolve.resolve('y57k', 'eu')).toBe('4242')
		expect(await resolve.resolve('knmdv', 'ru')).toBe('20580')
	})

	test('supports region-scoped and numeric aliases', async () => {
		const resolve = staticResolver(
			{},
			{
				y57k: { gameId: '777', regions: ['eu'] },
				'my-item': { gameId: 8080 },
			}
		)

		expect(await resolve.resolve('y57k', 'eu')).toBe('777')
		expect(await resolve.resolve('y57k', 'ru')).toBeNull()
		expect(await resolve.resolve('my-item', 'ru')).toBe('8080')
	})

	test('ignores malformed alias entries instead of guessing', async () => {
		const resolve = staticResolver(
			{},
			{
				y57k: 'not-a-number',
				z1z1: { gameId: '12x4' },
				z2z2: { gameId: '1234', regions: [] },
				z3z3: '   ',
			}
		)

		expect(await resolve.resolve('y57k', 'ru')).toBe('11205')
		expect(await resolve.resolve('z1z1', 'ru')).toBeNull()
		expect(await resolve.resolve('z2z2', 'ru')).toBeNull()
		expect(await resolve.resolve('z3z3', 'ru')).toBeNull()
	})

	test('returns null for unknown and malformed ids', async () => {
		const resolve = staticResolver()

		for (const apiId of [
			'',
			'   ',
			'unknown',
			'nknq7',
			'99999',
			'../etc/passwd',
			'__proto__',
			'constructor',
			'hasOwnProperty',
			'a'.repeat(65),
		]) {
			expect(await resolve.resolve(apiId, 'ru')).toBeNull()
		}
	})

	test('rejects regions outside ru|eu', async () => {
		const resolve = staticResolver()

		expect(AUCTION_REGIONS).toEqual(['ru', 'eu'])
		// biome-ignore lint/suspicious/noExplicitAny: checking the runtime guard
		expect(await resolve.resolve('y57k', 'na' as any)).toBeNull()
	})
})

describe('numeric apiIds', () => {
	test('resolve as the apiId, not as the colliding clientId', async () => {
		const resolve = staticResolver()

		// 7933 is the apiId of item.amm.9sep (clientId 12822) and also the
		// clientId of item.7933 (apiId qk7k); the apiId wins.
		expect(await resolve.resolve('7933', 'ru')).toBe('12822')
		expect(await resolve.resolve('qk7k', 'ru')).toBe('7933')
		expect(await resolve.resolve('7067', 'ru')).toBe('4946')
		expect(await resolve.resolve('dvpj', 'ru')).toBe('7067')
	})
})

describe('listing snapshot fallback', () => {
	const snapshot = {
		weapon: {
			'909090': { id: '909090', uno: true },
			'808080': { id: '808080' },
			'777777': { id: '777778', uno: true },
			mnnk: { id: 'mnnk' },
		},
		artefact: {
			'666666': { id: '666666', uno: true, name: { key: 'item.x.name' } },
		},
	}

	test('accepts numeric ids the snapshot marks as UNO items', async () => {
		const resolve = createGameIdResolver({
			aliases: {},
			loadSnapshot: () => snapshot,
			version: () => 'snapshot-1',
		})

		expect(await resolve.resolve('909090', 'ru')).toBe('909090')
		expect(await resolve.resolve('666666', 'eu')).toBe('666666')
	})

	test('does not infer identity from names, mismatched ids or other kinds', async () => {
		const resolve = createGameIdResolver({
			aliases: {},
			loadSnapshot: () => snapshot,
			version: () => 'snapshot-1',
		})

		expect(await resolve.resolve('808080', 'ru')).toBeNull()
		expect(await resolve.resolve('777777', 'ru')).toBeNull()
		expect(await resolve.resolve('mnnk2', 'ru')).toBeNull()
	})

	test('caches the snapshot until its version changes', async () => {
		let version = 'v1'
		let loads = 0
		const resolve = createGameIdResolver({
			aliases: {},
			version: () => version,
			loadSnapshot: () => {
				loads++
				return loads === 1
					? snapshot
					: { weapon: { '424242': { id: '424242', uno: true } } }
			},
		})

		expect(await resolve.resolve('909090', 'ru')).toBe('909090')
		expect(await resolve.resolve('808080', 'ru')).toBeNull()
		expect(loads).toBe(1)

		version = 'v2'
		expect(await resolve.resolve('424242', 'ru')).toBe('424242')
		expect(await resolve.resolve('909090', 'ru')).toBeNull()
		expect(loads).toBe(2)

		resolve.reset()
		expect(await resolve.resolve('424242', 'ru')).toBe('424242')
		expect(loads).toBe(3)
	})

	test('never reads the snapshot without a local version stamp', async () => {
		let loads = 0
		const resolve = createGameIdResolver({
			aliases: {},
			version: () => '',
			loadSnapshot: () => {
				loads++
				return snapshot
			},
		})

		expect(await resolve.resolve('909090', 'ru')).toBeNull()
		expect(loads).toBe(0)
	})

	test('is disabled when the caller opts out', async () => {
		const resolve = createGameIdResolver({
			aliases: {},
			version: null,
			loadSnapshot: () => snapshot,
		})

		expect(await resolve.resolve('909090', 'ru')).toBeNull()
	})

	test('collapses concurrent snapshot loads into one read', async () => {
		let loads = 0
		const resolve = createGameIdResolver({
			aliases: {},
			version: () => 'snapshot-1',
			loadSnapshot: async () => {
				loads++
				await Bun.sleep(5)
				return snapshot
			},
		})

		const results = await Promise.all([
			resolve.resolve('909090', 'ru'),
			resolve.resolve('666666', 'eu'),
			resolve.resolve('808080', 'ru'),
		])

		expect(results).toEqual(['909090', '666666', null])
		expect(loads).toBe(1)
	})

	test('keeps resolving table ids when the snapshot is missing', async () => {
		const resolve = createGameIdResolver({
			aliases: {},
			version: () => 'empty',
			loadSnapshot: () => null,
		})

		expect(await resolve.resolve('909090', 'ru')).toBeNull()
		expect(await resolve.resolve('y57k', 'ru')).toBe('11205')
	})
})

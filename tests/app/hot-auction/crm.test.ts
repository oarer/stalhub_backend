import { describe, expect, test } from 'bun:test'
import {
	filterConnections,
	type HotAuctionAdminHub,
	type HotAuctionConnection,
	HotAuctionCrmError,
	paginateConnections,
	parseConnectionQuery,
} from '@/app/api/hot-auction/crm'
import type { HotAuctionSettings } from '@/app/api/hot-auction/settings'

const connection = (
	id: string,
	overrides: Partial<HotAuctionConnection> = {}
): HotAuctionConnection => ({
	id,
	user_id: 1,
	username: 'viewer',
	ip: '127.0.0.1',
	topics: ['hot-auction'],
	regions: ['ru'],
	subscriptions: [{ region: 'ru', item_id: '11205', game_id: '11205' }],
	connected_at: '2026-11-29T00:00:00.000Z',
	last_message_at: '2026-11-29T00:01:00.000Z',
	messages: 3,
	...overrides,
})

describe('hot auction CRM connection query', () => {
	test('applies safe pagination defaults', () => {
		expect(parseConnectionQuery({})).toEqual({
			filter: {},
			limit: 50,
			offset: 0,
		})
	})

	test('caps the page size and rejects junk', () => {
		expect(parseConnectionQuery({ limit: '200' }).limit).toBe(200)
		for (const query of [
			{ limit: '0' },
			{ limit: '201' },
			{ limit: '1.5' },
			{ limit: 'abc' },
			{ offset: '-1' },
			{ user: '0' },
			{ user: 'nope' },
		] as Record<string, string>[])
			expect(() => parseConnectionQuery(query)).toThrow(
				HotAuctionCrmError
			)
	})

	test('builds a filter from topic, region and user', () => {
		expect(
			parseConnectionQuery({
				topic: 'hot-auction',
				region: 'eu',
				user: '42',
			})
		).toEqual({
			filter: { topic: 'hot-auction', region: 'eu', user: 42 },
			limit: 50,
			offset: 0,
		})
	})

	test('filters connections by topic, region and user', () => {
		const list = [
			connection('a'),
			connection('b', { user_id: 2, regions: ['eu'] }),
			connection('c', { regions: [] }),
		]
		expect(
			filterConnections(list, { region: 'ru' }).map((c) => c.id)
		).toEqual(['a'])
		expect(filterConnections(list, { user: 2 }).map((c) => c.id)).toEqual([
			'b',
		])
		expect(filterConnections(list, { topic: 'hot-auction' })).toHaveLength(
			3
		)
		expect(filterConnections(list, { topic: 'other' })).toHaveLength(0)
	})

	test('paginates and reports the unfiltered total', () => {
		const list = Array.from({ length: 5 }, (_, i) => connection(`${i}`))
		const page = paginateConnections(list, 2, 2)
		expect(page.connections.map((c) => c.id)).toEqual(['2', '3'])
		expect(page.total).toBe(5)
		expect(page.limit).toBe(2)
		expect(page.offset).toBe(2)
		expect(paginateConnections(list, 10, 10).connections).toEqual([])
	})
})

describe('hot auction CRM hub contract', () => {
	const settings: HotAuctionSettings = {
		enabled: true,
		ttl_ms: 15_000,
		jitter_min_ms: 500,
		jitter_max_ms: 2500,
		max_items_per_conn: 2,
		max_conns_per_user: 0,
		max_connections: 0,
		max_channels: 500,
		allowed_regions: ['ru', 'eu'],
		allowed_items: [],
		auth_required: true,
	}
	const hub: HotAuctionAdminHub = {
		snapshot: () => [connection('a')],
		kick: (id) => id === 'a',
		stats: () => ({
			connections: 1,
			unique_users: 1,
			active_channels: 1,
			upstream_rps: 0,
			upstream_requests_per_minute: 0,
			cache_hits: 0,
			cache_misses: 0,
			errors: 0,
			dropped: 0,
			average_latency_ms: 0,
		}),
		configure: (value) => {
			expect(value).toEqual(settings)
		},
	}

	test('uses only the documented hub methods', () => {
		expect(hub.snapshot()[0]?.id).toBe('a')
		expect(hub.kick('a')).toBe(true)
		expect(hub.kick('missing')).toBe(false)
		expect(hub.stats().active_channels).toBe(1)
		hub.configure(settings)
	})
})

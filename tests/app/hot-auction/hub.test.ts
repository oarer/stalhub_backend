import '@/setup-typebox'
import { describe, expect, test } from 'bun:test'
import type { AuctionPayload } from '@/app/api/hot-auction/cache'
import { HotAuctionHub } from '@/app/api/hot-auction/hub'
import type { HotAuctionSettings } from '@/app/api/hot-auction/settings'
import { UnoApiError } from '@/app/api/uno/service'
import { env } from '@/env'
import { createWsRoutes } from '@/ws'
import type { ServerMessage } from '@/ws/protocol'

const settings: HotAuctionSettings = {
	enabled: true,
	ttl_ms: 1000,
	jitter_min_ms: 500,
	jitter_max_ms: 2500,
	max_items_per_conn: 2,
	max_conns_per_user: 0,
	max_connections: 0,
	max_channels: 5,
	allowed_regions: ['ru', 'eu'],
	allowed_items: [],
	auth_required: true,
}
const identity = { userId: 42, username: 'viewer' }
const sub = (itemId: string) => ({
	type: 'subscribe',
	topic: 'hot-auction',
	region: 'ru',
	itemId,
})
const page = {
	lots: [
		{ item_id: 123, price_buyout: 500, date_start_sec: 1 },
		{
			item_id: 123,
			price_buyout: 1,
			date_start_sec: Math.floor(Date.now() / 1000),
		},
	],
	observed_at: '2026-11-28T12:00:00Z',
}

function createHub(opts: ConstructorParameters<typeof HotAuctionHub>[0] = {}) {
	const calls: string[] = []
	const jitters: number[][] = []
	const cache = new Map<string, AuctionPayload>()
	const gameIds = new Map([
		['a', '123'],
		['alias', '123'],
		['b', '456'],
		['c', '789'],
	])
	const hub = new HotAuctionHub({
		resolve: async (id) => gameIds.get(id) ?? null,
		fetchLots: async (_, id) => {
			calls.push(id)
			return page
		},
		cache: {
			get: async (key) => cache.get(key) ?? null,
			set: async (key, payload) => {
				cache.set(key, payload)
			},
		},
		graceMs: 20,
		rps: 0,
		jitter: (min, max) => {
			jitters.push([min, max])
			return 5
		},
		...opts,
	})
	hub.configure(settings)
	return { hub, calls, jitters }
}

function virtualClient(hub: HotAuctionHub, id: string) {
	const messages: ServerMessage[] = []
	let closed: number | undefined
	hub.open(
		id,
		{
			send: (text) => {
				messages.push(JSON.parse(text))
				return text.length
			},
			close: (code) => {
				closed = code
			},
		},
		identity,
		'127.0.0.1'
	)
	return {
		messages,
		send: (body: unknown) => hub.ws.message(id, body),
		close: () => hub.ws.remove(id),
		closed: () => closed,
	}
}

async function until(condition: () => unknown, timeout = 800) {
	const deadline = Date.now() + timeout
	while (!condition()) {
		if (Date.now() > deadline)
			throw new Error('Timed out waiting for auction event')
		await Bun.sleep(5)
	}
}

const latest = (messages: ServerMessage[]) => messages[messages.length - 1]

function client(url: string) {
	const ws = new WebSocket(url)
	const messages: ServerMessage[] = []
	const closed = new Promise<number>((resolve) =>
		ws.addEventListener('close', (event) => resolve(event.code), {
			once: true,
		})
	)
	ws.addEventListener('message', (event) =>
		messages.push(JSON.parse(String(event.data)))
	)
	return {
		ws,
		messages,
		closed,
		send: (body: unknown) => ws.send(JSON.stringify(body)),
	}
}

describe('hot auction', () => {
	test('coalesces aliases, shares fresh data, refreshes after TTL and applies the limit', async () => {
		let now = Date.now()
		const { hub, calls, jitters } = createHub({ now: () => now })
		const a = virtualClient(hub, 'a')
		const b = virtualClient(hub, 'b')
		try {
			await Promise.all([a.send(sub('a')), b.send(sub('alias'))])
			await until(() =>
				a.messages.some((message) => message.type === 'lots')
			)
			expect(calls).toEqual(['123'])
			expect(jitters).toEqual([[500, 2500]])
			expect(latest(b.messages)).toMatchObject({
				type: 'lots',
				itemId: 'alias',
				gameId: '123',
				ttlMs: 1000,
				total: 1,
				observedAt: '2026-11-28T12:00:00.000Z',
			})
			await a.send(sub('a'))
			expect(latest(a.messages)).toMatchObject({
				type: 'lots',
				itemId: 'a',
			})
			expect(calls).toHaveLength(1)
			expect(hub.snapshot()[0].subscriptions).toHaveLength(1)
			now += 1000
			hub.configure({ ...settings, jitter_min_ms: 501 })
			await until(() => calls.length === 2)
			await a.send(sub('b'))
			await a.send(sub('c'))
			expect(latest(a.messages)).toMatchObject({
				type: 'error',
				code: 'LIMIT_EXCEEDED',
				itemId: 'c',
			})
			await a.send({ ...sub('b'), type: 'unsubscribe' })
			await a.send(sub('not-found'))
			expect(latest(a.messages)).toMatchObject({
				type: 'error',
				code: 'ITEM_NOT_FOUND',
			})
		} finally {
			a.close()
			b.close()
		}
		expect(hub.stats()).toMatchObject({
			connections: 0,
			active_channels: 0,
		})
	})

	test('uses Redis-cache payloads and releases idle channel capacity', async () => {
		const { hub, calls } = createHub({
			cache: {
				get: async () => ({
					cachedAt: Date.now(),
					observedAt: new Date().toISOString(),
					total: 0,
					lots: [],
				}),
				set: async () => undefined,
			},
		})
		const a = virtualClient(hub, 'a')
		try {
			hub.configure({ ...settings, max_channels: 1 })
			await a.send(sub('a'))
			await until(() =>
				a.messages.some((message) => message.type === 'lots')
			)
			expect(calls).toHaveLength(0)
			await a.send(sub('b'))
			expect(latest(a.messages)).toMatchObject({
				type: 'error',
				code: 'LIMIT_EXCEEDED',
			})
			await a.send({ ...sub('a'), type: 'unsubscribe' })
			await Bun.sleep(30)
			await a.send(sub('b'))
			expect(latest(a.messages)).toMatchObject({
				type: 'subscribed',
				itemId: 'b',
			})
		} finally {
			a.close()
		}
	})

	test('broadcasts upstream failures, backs off, and applies settings to live connections', async () => {
		let calls = 0
		const { hub } = createHub({
			fetchLots: async () => {
				calls++
				throw new UnoApiError(429, null)
			},
		})
		const a = virtualClient(hub, 'a')
		const b = virtualClient(hub, 'b')
		try {
			await Promise.all([a.send(sub('a')), b.send(sub('alias'))])
			await until(() => a.messages.some((m) => m.type === 'error'))
			expect(latest(b.messages)).toMatchObject({
				type: 'error',
				code: 'UPSTREAM_ERROR',
			})
			await b.send(sub('alias'))
			await Bun.sleep(40)
			expect(calls).toBe(1)
			hub.configure({
				...settings,
				allowed_items: ['a'],
				max_conns_per_user: 1,
			})
			expect(b.closed()).toBe(4403)
			expect(hub.snapshot()).toHaveLength(1)
			await a.send(sub('b'))
			expect(latest(a.messages)).toMatchObject({
				type: 'error',
				code: 'BAD_REQUEST',
			})
		} finally {
			a.close()
			b.close()
		}
	})

	test('serves real /ws clients on a shared channel and rejects missing or bad auth', async () => {
		const calls: string[] = []
		const upstream = Bun.serve({
			port: 0,
			hostname: '127.0.0.1',
			fetch(request) {
				const url = new URL(request.url)
				calls.push(`${url.pathname}?${url.searchParams}`)
				return Response.json(page)
			},
		})
		const previous = { url: env.UNO_API_URL, token: env.UNO_API_TOKEN }
		env.UNO_API_URL = upstream.url.toString()
		env.UNO_API_TOKEN = 'test-only'
		const hub = new HotAuctionHub({
			resolve: async () => '123',
			cache: { get: async () => null, set: async () => undefined },
			jitter: () => 10,
			graceMs: 10,
		})
		const app = createWsRoutes(
			['http://localhost:3000'],
			hub,
			async () => ({ ...settings, auth_required: false })
		).listen({ hostname: '127.0.0.1', port: 0 })
		const secure = createWsRoutes(
			[],
			createHub().hub,
			async () => settings
		).listen({ hostname: '127.0.0.1', port: 0 })
		const address = `ws://127.0.0.1:${app.server?.port}/ws`
		const secureAddress = `ws://127.0.0.1:${secure.server?.port}/ws`
		const clients: ReturnType<typeof client>[] = []
		try {
			expect(await client(secureAddress).closed).toBe(4401)
			expect(await client(`${secureAddress}?token=invalid`).closed).toBe(
				4401
			)
			for (let i = 0; i < 20; i++) clients.push(client(address))
			await until(() =>
				clients.every((c) => c.messages[0]?.type === 'ready')
			)
			clients[0].ws.send('  {"type":"ping"}')
			for (const c of clients) c.send(sub('a'))
			await until(() =>
				clients.every((c) =>
					c.messages.some((msg) => msg.type === 'lots')
				)
			)
			expect(clients[0].messages).toContainEqual({ type: 'pong' })
			expect(calls).toEqual([
				'/v1/auction/lots?item_id=123&region=ru&limit=100&offset=0&sort=1&descending=true',
			])
			expect(hub.kick(hub.snapshot()[0].id)).toBeTrue()
			expect(await Promise.race(clients.map((c) => c.closed))).toBe(4403)
			await until(() => hub.stats().connections === 19)
		} finally {
			for (const c of clients) c.ws.close()
			await app.stop(true)
			await secure.stop(true)
			await upstream.stop(true)
			env.UNO_API_URL = previous.url
			env.UNO_API_TOKEN = previous.token
		}
	})
})

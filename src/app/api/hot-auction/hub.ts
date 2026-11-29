import { randomInt } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { matureLotsPage } from '@/app/api/uno/auction'
import { UnoApiError, unoService } from '@/app/api/uno/service'
import { env } from '@/env'
import type { UnoRawAuctionPage } from '@/types/uno.type'
import { type Connection, type Identity, WsHub } from '@/ws/hub'
import type { AuctionRegion, TopicCommand } from '@/ws/protocol'
import {
	type AuctionCache,
	type AuctionPayload,
	auctionCache,
	auctionQuery,
} from './cache'
import { resolveGameId } from './mapping'
import { auctionMetrics } from './metrics'
import type { HotAuctionSettings } from './settings'

const topic = 'hot-auction' as const
const MAX_BACKOFF_MS = 120_000
const GRACE_MS = 30_000

type Subscription = { key: string; itemId: string; channel: Channel }
interface Channel {
	key: string
	region: AuctionRegion
	gameId: string
	members: Map<string, Set<Subscription>>
	payload?: AuctionPayload
	inflight?: Promise<void>
	abort?: AbortController
	timer?: ReturnType<typeof setTimeout>
	failures: number
	retryAt: number
}

interface Dependencies {
	resolve: typeof resolveGameId
	fetchLots(
		region: AuctionRegion,
		gameId: string,
		signal: AbortSignal
	): Promise<UnoRawAuctionPage>
	cache: AuctionCache
	rps: number
	graceMs: number
	now(): number
	jitter(min: number, max: number): number
}

const dependencies: Dependencies = {
	resolve: resolveGameId,
	fetchLots: (region, gameId, signal) =>
		unoService.request(
			'/auction/lots',
			{
				item_id: gameId,
				region,
				...auctionQuery,
			},
			{ signal }
		),
	cache: auctionCache,
	rps: env.UNO_RPS_THRESHOLD,
	graceMs: GRACE_MS,
	now: Date.now,
	jitter: (min, max) => randomInt(min, max + 1),
}

export class HotAuctionHub {
	private readonly channels = new Map<string, Channel>()
	private readonly subscriptions = new Map<
		string,
		Map<string, Subscription>
	>()
	private readonly defaults = new Map<string, AuctionRegion>()
	private readonly users = new Map<number, number>()
	private readonly requestBuckets = new Map<number, number>()
	private settings?: HotAuctionSettings
	private settingsKey?: string
	private cacheHits = 0
	private cacheMisses = 0
	private errors = 0
	private dropped = 0
	private upstreamCount = 0
	private totalLatency = 0
	private nextRequestAt = 0
	private readonly deps: Dependencies
	readonly ws: WsHub

	constructor(
		opts: Partial<Dependencies> = {},
		heartbeatMs = env.HOT_AUCTION_HEARTBEAT_MS
	) {
		this.deps = { ...dependencies, ...opts }
		this.ws = new WsHub(heartbeatMs, (reason) => this.drop(reason))
		this.ws.registerTopic(topic, {
			message: (conn, command) => this.message(conn, command),
			close: (conn) => this.closed(conn),
		})
	}

	configure(settings: HotAuctionSettings) {
		const key = JSON.stringify(settings)
		if (this.settingsKey === key) return
		this.settingsKey = key
		this.settings = settings
		const userCounts = new Map<number, number>()
		let accepted = 0
		for (const conn of this.ws.connections()) {
			const count =
				conn.userId === null ? 0 : (userCounts.get(conn.userId) ?? 0)
			if (
				!settings.enabled ||
				(settings.auth_required && conn.userId === null) ||
				(settings.max_connections > 0 &&
					accepted >= settings.max_connections) ||
				(settings.max_conns_per_user > 0 &&
					count >= settings.max_conns_per_user)
			) {
				this.ws.close(conn.id, 4403, 'Auction settings changed')
				continue
			}
			accepted++
			if (conn.userId !== null) userCounts.set(conn.userId, count + 1)
			const subscriptions = this.subscriptions.get(conn.id)
			if (!subscriptions) continue
			let kept = 0
			for (const sub of subscriptions.values()) {
				if (
					!this.allowed(settings, sub.channel.region, sub.itemId) ||
					kept >= settings.max_items_per_conn
				) {
					this.unsubscribe(conn.id, sub)
					this.ws.send(conn.id, {
						type: 'unsubscribed',
						topic,
						region: sub.channel.region,
						itemId: sub.itemId,
					})
				} else kept++
			}
		}
		let kept = 0
		for (const channel of this.channels.values()) {
			if (!channel.members.size) continue
			if (++kept > settings.max_channels && settings.max_channels > 0) {
				for (const [id, subs] of channel.members) {
					for (const sub of subs) {
						this.unsubscribe(id, sub)
						this.ws.send(id, {
							type: 'unsubscribed',
							topic,
							region: channel.region,
							itemId: sub.itemId,
						})
					}
				}
				continue
			}
			this.clearTimer(channel)
			this.schedule(channel)
		}
	}

	open(
		id: string,
		socket: Parameters<WsHub['open']>[1],
		identity: Identity,
		ip: string
	) {
		const settings = this.settings
		if (!settings?.enabled) return socket.close(4403, 'Auction disabled')
		if (settings.auth_required && identity.userId === null)
			return socket.close(4401, 'Unauthorized')
		const count =
			identity.userId === null
				? 0
				: (this.users.get(identity.userId) ?? 0)
		if (
			(settings.max_connections > 0 &&
				this.defaults.size >= settings.max_connections) ||
			(settings.max_conns_per_user > 0 &&
				count >= settings.max_conns_per_user)
		) {
			this.drop('limit')
			return socket.close(4403, 'Connection limit exceeded')
		}
		this.ws.open(id, socket, identity, ip)
		this.defaults.set(id, settings.allowed_regions[0] ?? 'ru')
		this.subscriptions.set(id, new Map())
		if (identity.userId !== null) this.users.set(identity.userId, count + 1)
		auctionMetrics.connections.inc({ topic })
		this.ws.send(id, {
			type: 'ready',
			userId: identity.userId,
			limits: { hotAuctionItems: settings.max_items_per_conn },
		})
	}

	kick(id: string) {
		return this.ws.close(id, 4403, 'Disconnected by an administrator')
	}

	snapshot() {
		return Array.from(this.ws.connections(), (conn) => {
			const subscriptions = Array.from(
				this.subscriptions.get(conn.id)?.values() ?? [],
				(sub) => ({
					region: sub.channel.region,
					item_id: sub.itemId,
					game_id: sub.channel.gameId,
				})
			)
			return {
				id: conn.id,
				user_id: conn.userId,
				username: conn.username,
				ip: conn.ip,
				topics: [topic],
				regions: [...new Set(subscriptions.map((sub) => sub.region))],
				subscriptions,
				connected_at: new Date(conn.connectedAt).toISOString(),
				last_message_at: new Date(conn.lastMessageAt).toISOString(),
				messages: conn.messages,
			}
		})
	}

	stats() {
		const second = Math.floor(this.deps.now() / 1000)
		return {
			connections: this.defaults.size,
			unique_users: this.users.size,
			active_channels: [...this.channels.values()].filter(
				(channel) => channel.members.size > 0
			).length,
			upstream_rps: this.requestBuckets.get(second) ?? 0,
			upstream_requests_per_minute: [...this.requestBuckets].reduce(
				(sum, [time, count]) =>
					time > second - 60 ? sum + count : sum,
				0
			),
			cache_hits: this.cacheHits,
			cache_misses: this.cacheMisses,
			errors: this.errors,
			dropped: this.dropped,
			average_latency_ms: this.upstreamCount
				? this.totalLatency / this.upstreamCount
				: 0,
		}
	}

	private closed(conn: Connection) {
		if (!this.defaults.delete(conn.id)) return
		for (const sub of this.subscriptions.get(conn.id)?.values() ?? [])
			this.unsubscribe(conn.id, sub)
		this.subscriptions.delete(conn.id)
		if (conn.userId !== null) {
			const count = this.users.get(conn.userId) ?? 0
			if (count > 1) this.users.set(conn.userId, count - 1)
			else this.users.delete(conn.userId)
		}
		auctionMetrics.connections.dec({ topic })
	}

	private drop(reason: 'limit' | 'closed' | 'backpressure') {
		this.dropped++
		auctionMetrics.dropped.inc({ reason })
	}

	private allowed(
		settings: HotAuctionSettings,
		region: AuctionRegion,
		itemId: string
	) {
		return (
			settings.allowed_regions.includes(region) &&
			(!settings.allowed_items.length ||
				settings.allowed_items.includes(itemId))
		)
	}

	private async message(conn: Connection, command: TopicCommand) {
		const { id } = conn
		const itemId = command.itemId
		const region = command.region ?? this.defaults.get(id) ?? 'ru'
		const target = { topic, region, itemId }
		const key = `${region}:${itemId}`
		const subscriptions = this.subscriptions.get(id)
		if (!subscriptions) return
		const old = subscriptions.get(key)
		if (command.type === 'unsubscribe') {
			if (old) this.unsubscribe(id, old)
			this.ws.send(id, { type: 'unsubscribed', ...target })
			return
		}
		const subscribeAllowed = () => {
			const settings = this.settings
			if (!settings?.enabled || !this.allowed(settings, region, itemId)) {
				this.ws.error(
					id,
					'BAD_REQUEST',
					'Region or item is not allowed',
					target
				)
				return false
			}
			if (!old && subscriptions.size >= settings.max_items_per_conn) {
				this.drop('limit')
				this.ws.error(
					id,
					'LIMIT_EXCEEDED',
					'Subscription limit exceeded',
					target
				)
				return false
			}
			return true
		}
		if (!subscribeAllowed()) return
		if (old) {
			if (
				this.ws.send(id, {
					type: 'subscribed',
					...target,
					gameId: old.channel.gameId,
				})
			)
				this.sendCached(id, old)
			return
		}
		const gameId = await this.deps.resolve(itemId, region)
		if (!this.ws.has(id) || !subscribeAllowed()) return
		if (!gameId || !/^\d+$/.test(gameId)) {
			this.ws.error(id, 'ITEM_NOT_FOUND', 'Item not found', target)
			return
		}
		const channelKey = `${region}:${gameId}`
		let channel = this.channels.get(channelKey)
		if (!channel) {
			const cap = this.settings?.max_channels ?? 0
			if (cap > 0 && this.channels.size >= cap) {
				for (const idle of this.channels.values()) {
					if (!idle.members.size && !idle.inflight) {
						this.clearTimer(idle)
						this.channels.delete(idle.key)
						auctionMetrics.idleChannels.dec()
						if (this.channels.size < cap) break
					}
				}
			}
			if (cap > 0 && this.channels.size >= cap) {
				this.drop('limit')
				this.ws.error(
					id,
					'LIMIT_EXCEEDED',
					'Channel capacity reached',
					target
				)
				return
			}
			channel = {
				key: channelKey,
				region,
				gameId,
				members: new Map(),
				failures: 0,
				retryAt: 0,
			}
			this.channels.set(channelKey, channel)
			auctionMetrics.activeChannels.inc()
		} else if (!channel.members.size) {
			this.clearTimer(channel)
			auctionMetrics.idleChannels.dec()
			auctionMetrics.activeChannels.inc()
		}
		const sub = { key, itemId, channel }
		subscriptions.set(key, sub)
		const members = channel.members.get(id) ?? new Set<Subscription>()
		members.add(sub)
		channel.members.set(id, members)
		auctionMetrics.subscriptions.inc({ region })
		if (!this.ws.send(id, { type: 'subscribed', ...target, gameId })) return
		this.sendCached(id, sub)
		this.schedule(channel)
	}

	private unsubscribe(id: string, sub: Subscription) {
		const { channel } = sub
		if (!this.subscriptions.get(id)?.delete(sub.key)) return
		this.ws.discard(id, sub.key)
		const members = channel.members.get(id)
		members?.delete(sub)
		if (members && !members.size) channel.members.delete(id)
		auctionMetrics.subscriptions.dec({ region: channel.region })
		if (channel.members.size) return
		auctionMetrics.activeChannels.dec()
		auctionMetrics.idleChannels.inc()
		this.clearTimer(channel)
		this.idle(channel)
	}

	private idle(channel: Channel) {
		channel.timer = setTimeout(() => {
			channel.timer = undefined
			if (channel.members.size) return
			if (channel.inflight) channel.abort?.abort()
			else this.expire(channel)
		}, this.deps.graceMs).unref()
	}

	private expire(channel: Channel) {
		if (this.channels.get(channel.key) !== channel) return
		this.channels.delete(channel.key)
		auctionMetrics.idleChannels.dec()
	}

	private clearTimer(channel: Channel) {
		clearTimeout(channel.timer)
		channel.timer = undefined
	}

	private fresh(
		payload: AuctionPayload | undefined,
		now = this.deps.now()
	): payload is AuctionPayload {
		return (
			payload !== undefined &&
			payload.cachedAt <= now &&
			now - payload.cachedAt < (this.settings?.ttl_ms ?? 0)
		)
	}

	private sendCached(id: string, sub: Subscription) {
		const payload = sub.channel.payload
		if (!this.fresh(payload)) return
		this.cacheHits++
		auctionMetrics.cacheHits.inc()
		this.lots(id, sub, payload)
	}

	private lots(id: string, sub: Subscription, payload: AuctionPayload) {
		const { channel, itemId } = sub
		this.ws.send(
			id,
			{
				type: 'lots',
				topic,
				region: channel.region,
				itemId,
				gameId: channel.gameId,
				cachedAt: new Date(payload.cachedAt).toISOString(),
				observedAt: payload.observedAt,
				ttlMs: this.settings?.ttl_ms ?? 0,
				total: payload.total,
				lots: payload.lots,
			},
			{
				key: sub.key,
				valid: () =>
					this.subscriptions.get(id)?.get(sub.key) === sub &&
					this.fresh(payload),
			}
		)
	}

	private broadcast(channel: Channel, payload: AuctionPayload) {
		channel.payload = payload
		auctionMetrics.broadcasts.inc({ region: channel.region })
		for (const [id, subs] of channel.members)
			for (const sub of subs) this.lots(id, sub, payload)
	}

	private schedule(channel: Channel) {
		const settings = this.settings
		if (
			!settings?.enabled ||
			!channel.members.size ||
			channel.inflight ||
			channel.timer
		)
			return
		const now = this.deps.now()
		const due = Math.max(
			this.fresh(channel.payload, now)
				? channel.payload.cachedAt + settings.ttl_ms
				: now,
			channel.retryAt
		)
		channel.timer = setTimeout(
			() => {
				channel.timer = undefined
				if (!channel.members.size) return
				channel.inflight = this.refresh(channel)
					.catch((error: unknown) => {
						if (channel.abort?.signal.aborted) return
						channel.failures++
						channel.retryAt =
							this.deps.now() +
							Math.min(
								MAX_BACKOFF_MS,
								settings.ttl_ms *
									2 ** Math.min(channel.failures, 16)
							)
						this.errors++
						if (channel.failures === 1)
							console.warn(
								'[hot-auction] Auction refresh failed:',
								channel.region,
								error instanceof UnoApiError
									? error.status
									: 'invalid response'
							)
						for (const [id, subs] of channel.members)
							for (const sub of subs) {
								this.ws.error(
									id,
									'UPSTREAM_ERROR',
									'Auction temporarily unavailable',
									{
										topic,
										region: channel.region,
										itemId: sub.itemId,
									}
								)
							}
					})
					.finally(() => {
						channel.inflight = undefined
						channel.abort = undefined
						if (channel.members.size) this.schedule(channel)
						else if (!channel.timer) this.expire(channel)
					})
			},
			Math.max(0, due - now)
		).unref()
	}

	private async refresh(channel: Channel) {
		const abort = new AbortController()
		channel.abort = abort
		const cached = await this.deps.cache.get(channel.key)
		if (
			abort.signal.aborted ||
			!channel.members.size ||
			!this.settings?.enabled
		)
			return
		if (this.fresh(cached ?? undefined) && cached) {
			this.cacheHits++
			auctionMetrics.cacheHits.inc()
			channel.failures = channel.retryAt = 0
			this.broadcast(channel, cached)
			return
		}
		this.cacheMisses++
		auctionMetrics.cacheMisses.inc()
		const jitter = this.deps.jitter(
			this.settings.jitter_min_ms,
			this.settings.jitter_max_ms
		)
		auctionMetrics.jitter.observe(jitter / 1000)
		if (jitter > 0)
			await sleep(jitter, undefined, { signal: abort.signal, ref: false })
		while (
			channel.members.size &&
			!abort.signal.aborted &&
			this.settings?.enabled
		) {
			const now = this.deps.now()
			const delay = this.nextRequestAt - now
			if (this.deps.rps > 0 && delay > 0) {
				await sleep(delay, undefined, {
					signal: abort.signal,
					ref: false,
				})
				continue
			}
			if (this.deps.rps > 0)
				this.nextRequestAt = now + Math.ceil(1000 / this.deps.rps)
			await this.fetch(channel, now, abort.signal)
			return
		}
	}

	private async fetch(
		channel: Channel,
		startedAt: number,
		signal: AbortSignal
	) {
		const { region, gameId } = channel
		const bucket = Math.floor(startedAt / 1000)
		for (const time of this.requestBuckets.keys())
			if (time <= bucket - 60) this.requestBuckets.delete(time)
		this.requestBuckets.set(
			bucket,
			(this.requestBuckets.get(bucket) ?? 0) + 1
		)
		let status = 'ok'
		let payload: AuctionPayload
		try {
			const page = await this.deps.fetchLots(region, gameId, signal)
			if (
				!page ||
				typeof page !== 'object' ||
				(page.lots !== undefined && !Array.isArray(page.lots))
			)
				throw new Error('Invalid auction response')
			const now = this.deps.now()
			const observedAt =
				typeof page.observed_at === 'string'
					? Date.parse(page.observed_at)
					: NaN
			payload = {
				...matureLotsPage(
					{ ...page, lots: page.lots?.slice(0, auctionQuery.limit) },
					now
				),
				observedAt: new Date(
					Number.isFinite(observedAt) ? observedAt : now
				).toISOString(),
				cachedAt: now,
			}
		} catch (error) {
			status = signal.aborted
				? 'aborted'
				: error instanceof UnoApiError
					? String(error.status)
					: 'error'
			throw error
		} finally {
			const latency = this.deps.now() - startedAt
			this.upstreamCount++
			this.totalLatency += latency
			auctionMetrics.requests.inc({ region, status })
			auctionMetrics.latency.observe(latency / 1000)
		}
		if (signal.aborted || !this.settings?.enabled) return
		channel.failures = channel.retryAt = 0
		this.broadcast(channel, payload)
		await this.deps.cache.set(channel.key, payload, this.settings.ttl_ms)
	}
}

export const hotAuctionHub = new HotAuctionHub()

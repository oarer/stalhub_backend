import { logAdminAction } from '@/lib/admin-audit'
import { prisma } from '@/lib/prisma'
import {
	cloneHotAuctionSettings,
	type HotAuctionConfig,
	type HotAuctionSettings,
	saveHotAuctionConfig,
	settingsFromConfig,
} from './settings'

export interface HotAuctionSubscription {
	region: string
	item_id: string
	game_id: string
}

export interface HotAuctionConnection {
	id: string
	user_id: number | null
	username: string | null
	ip: string
	topics: string[]
	regions: string[]
	subscriptions: HotAuctionSubscription[]
	connected_at: string
	last_message_at: string
	messages: number
}

export interface HotAuctionStats {
	connections: number
	unique_users: number
	active_channels: number
	upstream_rps: number
	upstream_requests_per_minute: number
	cache_hits: number
	cache_misses: number
	errors: number
	dropped: number
	average_latency_ms: number
}

export interface HotAuctionAdminHub {
	snapshot(): HotAuctionConnection[]
	kick(id: string): boolean
	stats(): HotAuctionStats
	configure(settings: HotAuctionSettings): void
}

export interface HotAuctionConnectionFilter {
	topic?: string
	region?: string
	user?: number
}

export interface HotAuctionConnectionPage {
	connections: HotAuctionConnection[]
	total: number
	limit: number
	offset: number
}

export const HOT_AUCTION_CONNECTIONS_MAX_LIMIT = 200
export const HOT_AUCTION_CONNECTIONS_DEFAULT_LIMIT = 50

export class HotAuctionCrmError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string
	) {
		super(message)
		this.name = 'HotAuctionCrmError'
	}
}

function badRequest(code: string, message: string): HotAuctionCrmError {
	return new HotAuctionCrmError(400, code, message)
}

function integerParam(
	value: string | number | undefined,
	name: string,
	fallback: number,
	min: number,
	max: number
): number {
	if (value === undefined || value === '') return fallback
	const parsed = typeof value === 'number' ? value : Number(value.trim())
	if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
		throw badRequest(
			'invalid_query',
			`${name} must be an integer in ${min}..${max}`
		)
	}
	return parsed
}

export function parseConnectionQuery(
	query: Record<string, string | number | undefined>
): { filter: HotAuctionConnectionFilter; limit: number; offset: number } {
	const filter: HotAuctionConnectionFilter = {}
	const topic = query.topic?.toString().trim()
	if (topic) {
		if (topic.length > 32)
			throw badRequest('invalid_query', 'topic is too long')
		filter.topic = topic
	}
	const region = query.region?.toString().trim()
	if (region) {
		if (region.length > 32)
			throw badRequest('invalid_query', 'region is too long')
		filter.region = region
	}
	const user = query.user?.toString().trim()
	if (user) {
		const parsed = Number(user)
		if (!Number.isSafeInteger(parsed) || parsed <= 0) {
			throw badRequest('invalid_query', 'user must be a positive integer')
		}
		filter.user = parsed
	}
	return {
		filter,
		limit: integerParam(
			query.limit,
			'limit',
			HOT_AUCTION_CONNECTIONS_DEFAULT_LIMIT,
			1,
			HOT_AUCTION_CONNECTIONS_MAX_LIMIT
		),
		offset: integerParam(query.offset, 'offset', 0, 0, 1_000_000),
	}
}

export function filterConnections(
	connections: readonly HotAuctionConnection[],
	filter: HotAuctionConnectionFilter
): HotAuctionConnection[] {
	return connections.filter((connection) => {
		if (filter.topic && !connection.topics.includes(filter.topic))
			return false
		if (filter.region && !connection.regions.includes(filter.region))
			return false
		if (filter.user !== undefined && connection.user_id !== filter.user)
			return false
		return true
	})
}

export function paginateConnections(
	connections: HotAuctionConnection[],
	limit: number,
	offset: number
): HotAuctionConnectionPage {
	return {
		connections: connections.slice(offset, offset + limit),
		total: connections.length,
		limit,
		offset,
	}
}

export function listConnections(
	hub: HotAuctionAdminHub,
	query: Record<string, string | number | undefined>
): HotAuctionConnectionPage {
	const { filter, limit, offset } = parseConnectionQuery(query)
	return paginateConnections(
		filterConnections(hub.snapshot(), filter),
		limit,
		offset
	)
}

export function getStats(hub: HotAuctionAdminHub): HotAuctionStats {
	return hub.stats()
}

async function actorName(actorId: number | null): Promise<string> {
	if (actorId === null) return ''
	try {
		const user = await prisma.user.findUnique({
			where: { id: actorId },
			select: { username: true },
		})
		return user?.username ?? ''
	} catch {
		return ''
	}
}

export async function kickConnection(
	hub: HotAuctionAdminHub,
	id: string,
	actorId: number | null,
	reason?: string
): Promise<{ id: string; reason: string | null }> {
	const normalized = typeof reason === 'string' ? reason.trim() || null : null
	if (!hub.kick(id)) {
		throw new HotAuctionCrmError(404, 'not_found', 'Connection not found')
	}
	await logAdminAction({
		actor_id: actorId,
		actor_name: await actorName(actorId),
		action: 'hot_auction.kick',
		entity: 'hot_auction_connection',
		entity_id: id,
		meta: { reason: normalized },
	})
	return { id, reason: normalized }
}

export async function patchConfig(
	hub: HotAuctionAdminHub,
	patch: unknown,
	actorId: number | null
): Promise<HotAuctionConfig> {
	const config = await saveHotAuctionConfig(patch, actorId)
	hub.configure(settingsFromConfig(config))
	await logAdminAction({
		actor_id: actorId,
		actor_name: await actorName(actorId),
		action: 'hot_auction.config.update',
		entity: 'hot_auction_config',
		entity_id: '1',
		meta: {
			patch:
				patch !== null && typeof patch === 'object' ? patch : undefined,
			settings: cloneHotAuctionSettings(config),
		},
	})
	return config
}

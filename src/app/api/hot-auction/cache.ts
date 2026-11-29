import { redis } from 'bun'
import { z } from 'zod'
import type { UnoAuctionLotsResponse } from '@/types/uno.type'

export const auctionQuery = {
	limit: 100,
	offset: 0,
	sort: 1,
	descending: true,
} as const
const lotSchema = z.object({
	itemId: z.string(),
	amount: z.number(),
	startPrice: z.number(),
	currentPrice: z.number().optional(),
	buyoutPrice: z.number().optional(),
	startTime: z.string().nullable(),
	endTime: z.string().nullable(),
	additional: z.record(z.string(), z.unknown()).optional(),
})
const payloadSchema = z.object({
	cachedAt: z.number().int().nonnegative(),
	observedAt: z.iso.datetime({ offset: true }),
	total: z.number().int().nonnegative(),
	lots: z.array(lotSchema).max(auctionQuery.limit),
})

export type AuctionPayload = UnoAuctionLotsResponse & {
	cachedAt: number
	observedAt: string
}
export interface AuctionCache {
	get(channel: string): Promise<AuctionPayload | null>
	set(channel: string, payload: AuctionPayload, ttlMs: number): Promise<void>
}

const cacheKey = (channel: string) =>
	`hot-auction:lots:${channel}:${auctionQuery.limit}:${auctionQuery.offset}:${auctionQuery.sort}:${auctionQuery.descending}`

let lastRedisError = -Infinity
function report(error: unknown) {
	if (Date.now() - lastRedisError < 60_000) return
	lastRedisError = Date.now()
	console.warn('[hot-auction] Redis cache unavailable:', error)
}

export const auctionCache: AuctionCache = {
	async get(channel) {
		try {
			const raw = await redis.get(cacheKey(channel))
			if (!raw) return null
			const parsed = payloadSchema.safeParse(JSON.parse(raw))
			return parsed.success ? parsed.data : null
		} catch (error) {
			report(error)
			return null
		}
	},
	async set(channel, payload, ttlMs) {
		try {
			await redis.send('SET', [
				cacheKey(channel),
				JSON.stringify(payload),
				'PX',
				String(ttlMs),
			])
		} catch (error) {
			report(error)
		}
	},
}

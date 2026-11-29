import { z } from 'zod'
import type { UnoAuctionLotsResponse } from '@/types/uno.type'

export const regionSchema = z.enum(['ru', 'eu'])
export type AuctionRegion = z.infer<typeof regionSchema>
export const itemIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const commandSchema = z.discriminatedUnion('type', [
	z.strictObject({ type: z.literal('ping') }),
	z.strictObject({
		type: z.enum(['subscribe', 'unsubscribe']),
		topic: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
		region: regionSchema.optional(),
		itemId: itemIdSchema,
	}),
])

export type TopicCommand = Exclude<
	z.infer<typeof commandSchema>,
	{ type: 'ping' }
>
export const parseCommand = (body: unknown) => commandSchema.safeParse(body)

type Subscription = {
	topic: 'hot-auction'
	region: AuctionRegion
	itemId: string
}

export type ErrorCode =
	| 'LIMIT_EXCEEDED'
	| 'ITEM_NOT_FOUND'
	| 'UPSTREAM_ERROR'
	| 'BAD_REQUEST'

export type ServerMessage =
	| {
			type: 'ready'
			userId: number | null
			limits: { hotAuctionItems: number }
	  }
	| { type: 'pong' }
	| ({ type: 'subscribed'; gameId: string } & Subscription)
	| ({ type: 'unsubscribed' } & Subscription)
	| ({
			type: 'lots'
			gameId: string
			observedAt: string
			cachedAt: string
			ttlMs: number
	  } & Subscription &
			UnoAuctionLotsResponse)
	| {
			type: 'error'
			code: ErrorCode
			message: string
			topic?: string
			region?: AuctionRegion
			itemId?: string
	  }

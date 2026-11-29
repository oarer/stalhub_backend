import { Counter, Gauge, Histogram } from 'prom-client'
import { register } from '@/app/api/metrics'

function gauge<T extends string>(
	name: string,
	help: string,
	labelNames: T[] = []
) {
	return new Gauge({
		name: `hot_auction_${name}`,
		help,
		labelNames,
		registers: [register],
	})
}

function counter<T extends string>(
	name: string,
	help: string,
	labelNames: T[] = []
) {
	return new Counter({
		name: `hot_auction_${name}_total`,
		help,
		labelNames,
		registers: [register],
	})
}

function histogram(name: string, help: string, buckets: number[]) {
	return new Histogram({
		name: `hot_auction_${name}_seconds`,
		help,
		buckets,
		registers: [register],
	})
}

export const auctionMetrics = {
	connections: gauge('connections', 'Live WebSocket connections by topic', [
		'topic',
	]),
	subscriptions: gauge(
		'subscriptions',
		'Live auction subscriptions by region',
		['region']
	),
	activeChannels: gauge(
		'channels_active',
		'Auction channels with subscribers'
	),
	idleChannels: gauge(
		'channels_idle',
		'Auction channels in the idle grace period'
	),
	requests: counter('upstream_requests', 'Upstream auction requests', [
		'region',
		'status',
	]),
	cacheHits: counter('cache_hits', 'Fresh auction cache reads'),
	cacheMisses: counter('cache_misses', 'Auction cache misses'),
	broadcasts: counter(
		'broadcast',
		'Auction channel updates broadcast to subscribers',
		['region']
	),
	dropped: counter('dropped', 'Auction messages or subscriptions dropped', [
		'reason',
	]),
	latency: histogram(
		'upstream_duration',
		'Upstream auction request duration',
		[0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10]
	),
	jitter: histogram(
		'jitter',
		'Delay before an auction request',
		[0.1, 0.5, 1, 1.5, 2, 2.5, 5, 10]
	),
}

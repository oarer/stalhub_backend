import { statSync } from 'node:fs'
import { join } from 'node:path'
import { balanceConfig } from '@/app/api/balance/config'
import { isSnapshotReady, LISTING_FILES } from '@/app/api/balance/listing'
import aliasesFile from '@/data/hot-auction-ids.json'
import table from '@/data/hot-auction-ids.json'

export type AuctionRegion = 'ru' | 'eu'

export const AUCTION_REGIONS: readonly AuctionRegion[] = ['ru', 'eu']

export interface GameIdAlias {
	gameId: string | number
	regions?: readonly AuctionRegion[]
}

export type GameIdAliases = Record<string, string | GameIdAlias>

export interface GameIdResolver {
	resolve(apiId: string, region: AuctionRegion): Promise<string | null>
	reset(): void
}

type Snapshot = Record<string, Record<string, unknown>>

export interface ResolverOptions {
	table?: Record<string, number>
	aliases?: GameIdAliases
	/** Listing snapshot reader; `null` disables the snapshot fallback. */
	loadSnapshot?: (() => Snapshot | null | Promise<Snapshot | null>) | null
	/** Local snapshot stamp; an empty value disables the snapshot fallback. */
	version?: (() => string) | null
}

const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/
const GAME_ID = /^\d{1,12}$/
const EMPTY_IDS: ReadonlySet<string> = new Set<string>()

function isRegion(value: unknown): value is AuctionRegion {
	return value === 'ru' || value === 'eu'
}

function normalizeGameId(value: unknown): string | null {
	if (typeof value === 'number') {
		return Number.isSafeInteger(value) && value >= 0 ? String(value) : null
	}
	if (typeof value !== 'string') return null
	const trimmed = value.trim()
	if (!GAME_ID.test(trimmed)) return null
	const numeric = Number(trimmed)
	return Number.isSafeInteger(numeric) ? String(numeric) : null
}

function aliasIndex(
	aliases: GameIdAliases
): Map<string, { gameId: string; regions?: readonly AuctionRegion[] }> {
	const index = new Map<
		string,
		{ gameId: string; regions?: readonly AuctionRegion[] }
	>()

	for (const [apiId, raw] of Object.entries(aliases)) {
		if (!ITEM_ID.test(apiId)) continue
		const gameId = normalizeGameId(
			typeof raw === 'string' ? raw : raw?.gameId
		)
		if (!gameId) continue

		const regions =
			typeof raw === 'string'
				? undefined
				: (raw.regions?.filter(isRegion) ?? null)
		if (regions && regions.length === 0) continue

		index.set(apiId, regions ? { gameId, regions } : { gameId })
	}

	return index
}

/**
 * Game ids are the numeric catalog `clientId`s stored as the table values. The
 * UNO auction accepts them as `item_id`, and they are also the file names the
 * item listing serves for UNO entries, so a bare numeric id addresses its item.
 */
function gameIdSet(ids: Record<string, number>): ReadonlySet<string> {
	const set = new Set<string>()
	for (const value of Object.values(ids)) {
		const gameId = normalizeGameId(value)
		if (gameId) set.add(gameId)
	}
	return set
}

/**
 * Numeric ids the listing snapshot itself marks as UNO items, with the entry id
 * equal to its key. Only confirmed ids are taken; nothing is inferred from
 * names, categories or positions.
 */
function snapshotGameIds(snapshot: Snapshot): Set<string> {
	const ids = new Set<string>()

	for (const items of Object.values(snapshot)) {
		if (!items || typeof items !== 'object') continue
		for (const [key, value] of Object.entries(items)) {
			if (!GAME_ID.test(key)) continue
			const item = value as { id?: unknown; uno?: unknown } | null
			if (item?.uno !== true) continue
			if (normalizeGameId(item.id) !== key) continue
			ids.add(key)
		}
	}

	return ids
}

function snapshotVersion(): string {
	return LISTING_FILES.map(({ category }) => {
		try {
			const { mtimeMs } = statSync(
				join(balanceConfig.listingDir, `${category}.json`)
			)
			return String(mtimeMs)
		} catch {
			return '0'
		}
	}).join(':')
}

async function readSnapshot(): Promise<Snapshot | null> {
	if (!isSnapshotReady()) return null

	const snapshot: Snapshot = {}
	for (const { category } of LISTING_FILES) {
		const file = Bun.file(
			join(balanceConfig.listingDir, `${category}.json`)
		)
		if (!(await file.exists())) continue
		try {
			const items: unknown = await file.json()
			if (items && typeof items === 'object' && !Array.isArray(items)) {
				snapshot[category] = items as Record<string, unknown>
			}
		} catch {
			// a half-written snapshot is not an identity source
		}
	}

	return Object.keys(snapshot).length > 0 ? snapshot : null
}

/**
 * Resolves a catalog item id to the numeric UNO `item_id`.
 *
 * Order: static alias override, generated `apiId -> gameId` table, numeric id
 * that already is a known game id, then the local listing snapshot for numeric
 * ids it marks as UNO items. Nothing is downloaded and no identity is invented:
 * an unknown id resolves to `null`.
 *
 * The table owns numeric strings: 74 catalog `apiId`s are digits only and 14 of
 * them also happen to be another item's `clientId` (e.g. `7933` is the apiId of
 * ammo 12822 and the clientId of item `qk7k`). Such inputs resolve as the
 * apiId, because that is the id the catalog and the item pages use.
 */
export function createGameIdResolver(
	options: ResolverOptions = {}
): GameIdResolver {
	const ids: Record<string, number> = options.table ?? table.items
	const aliases = aliasIndex(
		options.aliases ?? (aliasesFile as GameIdAliases)
	)
	const games = gameIdSet(ids)
	const version =
		options.version === undefined ? snapshotVersion : options.version
	const load =
		options.loadSnapshot === undefined ? readSnapshot : options.loadSnapshot

	let memo: { version: string; ids: ReadonlySet<string> } | null = null
	let inflight: { version: string; ids: Promise<ReadonlySet<string>> } | null =
		null

	async function snapshotIds(): Promise<ReadonlySet<string>> {
		if (!version || !load) return EMPTY_IDS
		const current = version()
		if (!current) return EMPTY_IDS
		if (memo?.version === current) return memo.ids
		if (inflight?.version === current) return inflight.ids

		const ids = Promise.resolve(load())
			.then((snapshot) =>
				snapshot ? snapshotGameIds(snapshot) : EMPTY_IDS
			)
			.then((next) => {
				memo = { version: current, ids: next }
				return next
			})
			.finally(() => {
				if (inflight?.ids === ids) inflight = null
			})
		inflight = { version: current, ids }
		return ids
	}

	return {
		async resolve(apiId, region): Promise<string | null> {
			if (!isRegion(region)) return null
			if (typeof apiId !== 'string' || !ITEM_ID.test(apiId)) return null

			const alias = aliases.get(apiId)
			if (alias) {
				if (alias.regions && !alias.regions.includes(region))
					return null
				return alias.gameId
			}

			const mapped = ids[apiId]
			if (mapped !== undefined) return normalizeGameId(mapped)
			if (!GAME_ID.test(apiId)) return null
			if (games.has(apiId)) return apiId

			const known = await snapshotIds()
			return known.has(apiId) ? apiId : null
		},
		reset() {
			memo = null
		},
	}
}

const defaultResolver = createGameIdResolver()

/**
 * Async `apiId -> gameId` lookup used by the hot-auction hub.
 */
export const resolveGameId = (
	apiId: string,
	region: AuctionRegion
): Promise<string | null> => defaultResolver.resolve(apiId, region)

/** Drops cached snapshot ids, e.g. after the listing snapshot is refreshed. */
export function resetGameIdResolution(): void {
	defaultResolver.reset()
}

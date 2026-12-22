import { LOCALE, type Locale } from '@/types/api.type'
import type {
	BarterEntry,
	BarterItemResult,
	BarterOffer,
	BarterRecipe,
	BarterRecipeResult,
	ListingItem,
	UsedInItem,
} from '@/types/barter.type'

const BARTER_URL =
	'https://github.com/EXBO-Studio/stalcraft-database/raw/refs/heads/main/ru/barter_recipes.json'
const LISTING_URL = 'https://cdn.stalhub.dev/db/listing.json'

const fetchJson = async <T>(url: string): Promise<T> => {
	const res = await fetch(url)
	if (!res.ok) throw new Error(`Failed to fetch ${url}`)
	return res.json()
}

let inMemoryBarter: BarterEntry[] | null = null
let inMemoryListing: Record<string, ListingItem> = {}

export const loadBarter = async () => {
	if (!inMemoryBarter) {
		inMemoryBarter = await fetchJson<BarterEntry[]>(BARTER_URL)
		console.log('[Barter] Loaded', inMemoryBarter.length, 'settlements')
	}
	return inMemoryBarter
}

export const loadListing = async () => {
	if (Object.keys(inMemoryListing).length === 0) {
		const items = await fetchJson<ListingItem[]>(LISTING_URL)
		for (const item of items) {
			const id = item.data.split('/').pop()?.replace('.json', '') ?? ''
			inMemoryListing[id] = item
		}
		console.log(
			'[Barter:Listing] Loaded',
			Object.keys(inMemoryListing).length,
			'items'
		)
	}
	return inMemoryListing
}

export const resetCache = () => {
	inMemoryBarter = null
	inMemoryListing = {}
}

type SettlementTitleResult = Record<Locale, string>

export const normalizeTitles = (
	lines: Record<string, string | undefined>
): SettlementTitleResult =>
	LOCALE.reduce((acc, lang) => {
		acc[lang] = lines[lang] ?? ''
		return acc
	}, {} as SettlementTitleResult)

export const getItemInfo = (
	listing: Record<string, ListingItem>,
	item_id: string
) => listing[item_id]

const iconOf = (item: ListingItem): string => {
	if (item.icon) return item.icon
	if (item.data?.startsWith('/items/')) {
		return item.data.replace(/^\/items\//, '/icons/').replace(/\.json$/i, '.png')
	}
	return ''
}

const categoryOf = (item: ListingItem): string => {
	const icon = iconOf(item)
	if (!icon) return ''
	return icon.replace(/^\/icons/, '').replace(/\.png$/i, '')
}

export const transformOffer = (
	offer: BarterOffer,
	listing: Record<string, ListingItem>
): BarterRecipeResult | null => {
	if (offer.currency !== 'money') return null

	const items = offer.requiredItems
		.map((req) => {
			const info = getItemInfo(listing, req.item)
			if (!info) return null

			return {
				item_id: req.item,
				amount: req.amount,
				lines: info.name,
				category: categoryOf(info),
				color: info.color,
			}
		})
		.filter((i): i is BarterItemResult => i !== null)

	if (!items.length && offer.cost === 0) return null

	return {
		money: String(offer.cost),
		items,
	}
}

export const transformRecipe = (
	recipe: BarterRecipe,
	listing: Record<string, ListingItem>
): BarterRecipeResult[] =>
	recipe.offers
		.map((offer) => transformOffer(offer, listing))
		.filter((x): x is BarterRecipeResult => x !== null)

export const collectUsedIn = (
	barterData: BarterEntry[],
	item_id: string,
	listing: Record<string, ListingItem>
): UsedInItem[] => {
	const set = new Map<string, UsedInItem>()

	for (const settlement of barterData) {
		for (const recipe of settlement.recipes) {
			const isUsed = recipe.offers.some((o) =>
				o.requiredItems.some((ri) => ri.item === item_id)
			)

			if (!isUsed) continue

			const info = listing[recipe.item]
			if (!info) continue

			set.set(recipe.item, {
				item_id: recipe.item,
				category: categoryOf(info),
				lines: info.name,
				color: info.color,
			})
		}
	}

	return [...set.values()]
}

export const pickBestMatch = (
	matched: {
		settlement: BarterEntry
		recipe: BarterRecipe
	}[]
) => {
	return matched.reduce((best, curr) => {
		return curr.recipe.settlementRequiredLevel <
			best.recipe.settlementRequiredLevel
			? curr
			: best
	})
}

export const listCraftable = (
	barterData: BarterEntry[],
	listing: Record<string, ListingItem>
) => {
	const minLevel = new Map<string, number>()
	for (const s of barterData) {
		for (const r of s.recipes) {
			const cur = minLevel.get(r.item)
			if (cur === undefined || r.settlementRequiredLevel < cur) {
				minLevel.set(r.item, r.settlementRequiredLevel)
			}
		}
	}
	return [...minLevel.entries()]
		.map(([item_id, level]) => {
			const info = listing[item_id]
			if (!info) return null
			return {
				item_id,
				settlement_required_level: level,
				lines: info.name,
				category: categoryOf(info),
				color: info.color,
			}
		})
		.filter((x): x is NonNullable<typeof x> => x !== null)
		.sort(
			(a, b) => a.settlement_required_level - b.settlement_required_level
		)
}

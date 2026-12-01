const WEAPONS_URL =
	process.env.WEAPONS_DATA_URL ??
	'https://cdn.stalhub.dev/db/listing/weapons.json'
const ICONS_BASE = 'https://cdn.stalhub.dev/db/icons'
const CACHE_TTL_MS = 30 * 60 * 1000
const REQUEST_TIMEOUT_MS = 10_000

type Translation = {
	type?: string
	key?: string
	text?: string
	lines?: Record<string, string>
}

type RawWeapon = {
	id: string
	category?: string
	uno?: boolean
	name?: Translation
	color?: string
}

export type WeaponEntry = {
	id: string
	name: string
	category: string
	icon_url: string
	color: string | null
}

let cache: { loaded_at: number; items: WeaponEntry[] } | null = null
let loading: Promise<WeaponEntry[]> | null = null

function weaponName(weapon: RawWeapon): string {
	const name = weapon.name
	if (!name) return weapon.id
	const lines = name.lines ?? {}
	return lines.ru ?? lines.en ?? name.text ?? name.key ?? weapon.id
}

function mapWeapon(weapon: RawWeapon): WeaponEntry | null {
	if (!weapon.id || weapon.uno || !weapon.category) return null
	if (!weapon.category.startsWith('weapon')) return null
	return {
		id: weapon.id,
		name: weaponName(weapon),
		category: weapon.category,
		icon_url: `${ICONS_BASE}/${weapon.category}/${weapon.id}.png`,
		color: weapon.color ?? null,
	}
}

async function fetchWeapons(): Promise<WeaponEntry[]> {
	const response = await fetch(WEAPONS_URL, {
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	})
	if (!response.ok)
		throw { status: 503, code: 'weapon_catalog_unavailable' }
	const data = (await response.json()) as Record<string, RawWeapon>
	return Object.values(data)
		.map(mapWeapon)
		.filter((item): item is WeaponEntry => item !== null)
}

export async function getWeapons(): Promise<WeaponEntry[]> {
	if (cache && Date.now() - cache.loaded_at < CACHE_TTL_MS)
		return cache.items
	if (loading) return loading
	loading = fetchWeapons()
		.then((items) => {
			cache = { loaded_at: Date.now(), items }
			return items
		})
		.catch((error) => {
			if (cache) return cache.items
			throw error
		})
		.finally(() => {
			loading = null
		})
	return loading
}

export async function searchWeapons(query: string, limit = 20) {
	const items = await getWeapons()
	const needle = query.trim().toLocaleLowerCase()
	if (!needle) return []
	const matches = items.filter((item) =>
		item.name.toLocaleLowerCase().includes(needle)
	)
	matches.sort((a, b) => {
		const aStarts = a.name.toLocaleLowerCase().startsWith(needle)
		const bStarts = b.name.toLocaleLowerCase().startsWith(needle)
		if (aStarts !== bStarts) return aStarts ? -1 : 1
		return a.name.localeCompare(b.name, 'ru')
	})
	return matches.slice(0, Math.min(Math.max(limit, 1), 50))
}

export async function findWeapon(id: string): Promise<WeaponEntry | null> {
	const items = await getWeapons()
	return items.find((item) => item.id === id) ?? null
}

export async function getWeaponColorMap(): Promise<Map<string, string>> {
	try {
		const items = await getWeapons()
		return new Map(
			items.flatMap((item) =>
				item.color ? [[item.id, item.color]] : []
			)
		)
	} catch {
		return new Map()
	}
}

import { BackendError, fetchProfile, type ProfileCache } from '../api/stats'
import type { BotConfig } from '../config'
import {
	type InlineArticle,
	itemArticle,
	messageArticle,
	profileArticle,
} from '../format/format'
import type { ItemLookup } from '../services/items'
import { type ParsedQuery, parseInlineQuery, type Region } from '../services/query'
import { profileSessionKey, type SessionStore } from '../services/session'
import type { PlayerProfile } from '../services/stats'

export type InlineLookup = (
	region: Region,
	character: string
) => Promise<PlayerProfile>

export function emptyHint(): InlineArticle {
	const message =
		'Введите имя персонажа: @StalhubBot Nick или предмет: @StalhubBot /i вспышка. По умолчанию регион RU, другой — @StalhubBot Nick EU'
	return messageArticle(message, 'help', {
		title: 'Поиск StalHub',
		description: message,
	})
}

export function loadingHint(): InlineArticle {
	return messageArticle('Идёт поиск…', 'loading', {
		title: 'Поиск…',
		description: 'Подождите, идёт поиск. Результаты появятся автоматически.',
	})
}

function shortHash(value: string): string {
	let hash = 2_166_136_261
	for (const character of value) {
		hash ^= character.codePointAt(0) ?? 0
		hash = Math.imul(hash, 16_777_619) >>> 0
	}
	return hash.toString(16).padStart(8, '0')
}

export function errorHint(message: string): InlineArticle {
	return messageArticle(message, `error:${shortHash(message)}`, {
		title: 'Ошибка поиска',
		description: message,
	})
}

export async function buildInlineResults(
	input: string,
	lookup: InlineLookup,
	items?: ItemLookup,
	session?: SessionStore<PlayerProfile>,
	userId = 0
): Promise<InlineArticle[]> {
	const parsed = parseInlineQuery(input)
	if (parsed.kind === 'empty') return [emptyHint()]
	if (parsed.kind === 'error') return [errorHint(parsed.message)]
	if (parsed.kind === 'item') return itemResults(parsed, items, userId)

	const lookupResult = await lookupProfiles(parsed, lookup)
	if (lookupResult.successes.length > 0) {
		if (session) {
			for (const { profile, region } of lookupResult.successes) {
				session.set(
					profileSessionKey(region, profile.username),
					profile
				)
			}
		}
		return lookupResult.successes.map(({ profile, region }) =>
			profileArticle(
				profile,
				region,
				userId,
				`${region}:${profile.username}`
			)
		)
	}
	if (lookupResult.errors.every(({ error }) => isNotFound(error))) {
		return [
			errorHint(
				`Персонаж «${parsed.character}» не найден в выбранных регионах.`
			),
		]
	}
	return [errorHint('Не удалось получить данные. Попробуйте позже.')]
}

async function itemResults(
	parsed: Extract<ParsedQuery, { kind: 'item' }>,
	items: ItemLookup | undefined,
	userId: number
): Promise<InlineArticle[]> {
	if (!items) return [errorHint('Поиск предметов недоступен.')]
	try {
		const matches = await items.search(parsed.name)
		if (matches.length === 0)
			return [errorHint(`Предмет «${parsed.name}» не найден.`)]
		return matches.map((entry) =>
			itemArticle(entry, userId, `item:${entry.category}:${entry.id}`)
		)
	} catch {
		return [errorHint('Каталог предметов недоступен. Попробуйте позже.')]
	}
}

type LookupResult = {
	successes: Array<{ region: Region; profile: PlayerProfile }>
	errors: Array<{ region: Region; error: unknown }>
}

async function lookupProfiles(
	parsed: Extract<ParsedQuery, { kind: 'player' }>,
	lookup: InlineLookup
): Promise<LookupResult> {
	const settled = await Promise.allSettled(
		parsed.regions.map(async (region) => ({
			region,
			profile: await lookup(region, parsed.character),
		}))
	)
	const result: LookupResult = { successes: [], errors: [] }
	for (const [index, item] of settled.entries()) {
		if (item.status === 'fulfilled') result.successes.push(item.value)
		else
			result.errors.push({
				region: parsed.regions[index],
				error: item.reason,
			})
	}
	return result
}

export function createLookup(
	config: BotConfig,
	cache: ProfileCache,
	fetchImpl: typeof fetch = fetch
): InlineLookup {
	return async (region, character) => {
		const cached = cache.get(region, character)
		if (cached) return cached
		const profile = await fetchProfile(config, region, character, fetchImpl)
		cache.set(region, character, profile)
		return profile
	}
}

export function isNotFound(error: unknown): boolean {
	return error instanceof BackendError && error.status === 404
}

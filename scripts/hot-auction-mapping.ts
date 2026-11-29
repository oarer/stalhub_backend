/**
 * Regenerates the static apiId -> UNO gameId table for hot-auction.
 *
 * Source of truth: the `stalzone-item-ids` catalog (client/listing.json plus
 * manifest.json with the base-24 alphabets). The UNO auction API accepts the
 * numeric clientId as `item_id`, while the catalog/frontend exposes the short
 * base-24 apiId, so the table is `{ apiId: clientId }`.
 *
 * Usage:
 *   bun run scripts/hot-auction-mapping.ts
 *   bun run scripts/hot-auction-mapping.ts --check
 *   bun run scripts/hot-auction-mapping.ts --source=../stalzone-item-ids --out=src/data/hot-auction-ids.json
 *
 * The script is read-only for the catalog. It fails instead of guessing when an
 * apiId does not match the documented base-24 encoding.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const arg = (name: string, fallback: string): string => {
	const hit = process.argv.find((value) => value.startsWith(`--${name}=`))
	return hit ? hit.slice(`--${name}=`.length) : fallback
}

const SOURCE = resolve(ROOT, arg('source', '../stalzone-item-ids'))
const OUT = resolve(ROOT, arg('out', 'src/data/hot-auction-ids.json'))
const CHECK = process.argv.includes('--check')

const ITEM_KEY = /^[A-Za-z0-9_-]{1,64}$/

interface CatalogEntry {
	clientId?: number
	key?: string
	kind?: string
	apiId?: string | null
}

interface Manifest {
	clientBuild?: string
	encoding?: {
		radix?: number
		prefixAlphabet?: string
		digitAlphabets?: Record<string, string>
	}
}

function fail(message: string): never {
	console.error(`[hot-auction-mapping] ${message}`)
	process.exit(1)
}

function readJson<T>(file: string): T {
	try {
		return JSON.parse(readFileSync(file, 'utf8')) as T
	} catch (error) {
		fail(`cannot read ${relative(ROOT, file)}: ${(error as Error).message}`)
	}
}

const manifest = readJson<Manifest>(resolve(SOURCE, 'manifest.json'))
const encoding = manifest.encoding

if (!encoding?.radix || !encoding.prefixAlphabet || !encoding.digitAlphabets) {
	fail(`${relative(ROOT, SOURCE)}/manifest.json has no base-N encoding`)
}

const radix = encoding.radix
const prefixAlphabet = encoding.prefixAlphabet
const digitAlphabets = encoding.digitAlphabets

function encodeApiId(clientId: number): string {
	const prefix = prefixAlphabet[(clientId % 100) % 24]
	const alphabet = digitAlphabets[prefix]
	if (!prefix || !alphabet) {
		throw new Error(`no digit alphabet for prefix "${prefix}"`)
	}
	let value = clientId
	const digits: string[] = []
	while (value > 0) {
		digits.push(alphabet[value % radix])
		value = Math.floor(value / radix)
	}
	return prefix + digits.reverse().join('')
}

const listing = readJson<unknown>(resolve(SOURCE, 'client/listing.json'))
if (!Array.isArray(listing)) {
	fail(`${relative(ROOT, SOURCE)}/client/listing.json must be an array`)
}

const items: Record<string, number> = {}
const byApiId = new Map<string, number>()
const byClientId = new Map<number, string>()
const mismatches: { clientId: number; apiId: string; encoded: string }[] = []

for (const raw of listing as CatalogEntry[]) {
	if (raw?.kind !== 'item') continue
	const { clientId, apiId } = raw
	if (typeof clientId !== 'number' || !Number.isInteger(clientId)) continue
	if (typeof apiId !== 'string' || !apiId) continue
	if (!ITEM_KEY.test(apiId)) {
		fail(`apiId "${apiId}" does not match the protocol item id format`)
	}
	const encoded = encodeApiId(clientId)
	if (encoded !== apiId) {
		mismatches.push({ clientId, apiId, encoded })
		continue
	}
	const knownApiId = byClientId.get(clientId)
	if (knownApiId && knownApiId !== apiId) {
		fail(`clientId ${clientId} maps to both ${knownApiId} and ${apiId}`)
	}
	const knownClientId = byApiId.get(apiId)
	if (knownClientId !== undefined && knownClientId !== clientId) {
		fail(`apiId ${apiId} maps to both ${knownClientId} and ${clientId}`)
	}
	byApiId.set(apiId, clientId)
	byClientId.set(clientId, apiId)
	items[apiId] = clientId
}

if (mismatches.length > 0) {
	console.error(
		`[hot-auction-mapping] ${mismatches.length} apiIds disagree with the manifest encoding:`
	)
	for (const entry of mismatches.slice(0, 20)) {
		console.error(
			`  clientId ${entry.clientId}: catalog ${entry.apiId}, encoded ${entry.encoded}`
		)
	}
	fail('refusing to write a table built from non-reproducible IDs')
}

const apiIds = Object.keys(items).sort()
const numericApiIds = apiIds.filter((apiId) => /^\d+$/.test(apiId))
const collisions = numericApiIds.filter((apiId) =>
	byClientId.has(Number(apiId))
)

const sorted: Record<string, number> = {}
for (const apiId of apiIds) sorted[apiId] = items[apiId]

const payload = {
	source: 'stalzone-item-ids',
	clientBuild: manifest.clientBuild ?? null,
	encoding: `base${radix}`,
	items: sorted,
}

const text = `${JSON.stringify(payload, null, '\t')}\n`

let previous = ''
try {
	previous = readFileSync(OUT, 'utf8')
} catch {
	// first generation
}

console.log(`[hot-auction-mapping] source: ${SOURCE}`)
console.log(`[hot-auction-mapping] output: ${relative(ROOT, OUT)}`)
console.log(
	`[hot-auction-mapping] items: ${apiIds.length}, numeric apiIds: ${numericApiIds.length}`
)
if (collisions.length > 0) {
	console.log(
		`[hot-auction-mapping] numeric apiIds that are also another item's clientId (apiId wins): ${collisions.length}`
	)
	for (const apiId of collisions.slice(0, 20)) {
		console.log(
			`  ${apiId}: apiId -> ${byApiId.get(apiId)}, clientId -> ${byClientId.get(Number(apiId))}`
		)
	}
}

if (CHECK) {
	if (previous !== text) {
		fail('generated table is out of date; run without --check')
	}
	console.log('[hot-auction-mapping] up to date')
	process.exit(0)
}

if (previous === text) {
	console.log('[hot-auction-mapping] unchanged')
	process.exit(0)
}

writeFileSync(OUT, text, 'utf8')
console.log('[hot-auction-mapping] written')

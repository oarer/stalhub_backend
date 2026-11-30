import { z } from 'zod'
import { ArtQuality } from '@/types/build.type'

export const BUILD_SYNC_MAX_BYTES = 128 * 1024
export const BUILD_SYNC_MAX_ARTS = 15
export const BUILD_SYNC_MAX_SLOTS = 64
export const BUILD_SYNC_MAX_SELECTED_STATS = 6
export const BUILD_SYNC_MAX_BOOSTS = 24
export const BUILD_SYNC_MAX_SICKNESS = 10
export const BUILD_SYNC_MAX_TAGS = 20
export const BUILD_SYNC_MAX_TAG_LENGTH = 32
export const BUILD_SYNC_MAX_NAME_LENGTH = 500
export const BUILD_SYNC_MAX_API_BUILD_ID_LENGTH = 100

const noNul = (value: string) => !value.includes('\0')
const boundedString = (max: number) =>
	z
		.string()
		.max(max)
		.refine(noNul, { message: 'must not contain NUL characters' })
const idString = boundedString(100).min(1)
const finiteNumber = z.number().finite()

const timestamp = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)

// Older client builds persisted before the snake_case migration still carry
// camelCase artifact keys, so both spellings are accepted and normalised.
const artSchema = z
	.looseObject({
		instance_id: idString.optional(),
		item_id: idString.optional(),
		percent: finiteNumber.min(0).max(10_000),
		potential: finiteNumber.min(0).max(10_000),
		selected_stats: z
			.array(boundedString(200).nullable())
			.max(BUILD_SYNC_MAX_SELECTED_STATS)
			.optional(),
		quality_class: z.enum(ArtQuality).optional(),
		instanceId: idString.optional(),
		itemId: idString.optional(),
		selectedStats: z
			.array(boundedString(200).nullable())
			.max(BUILD_SYNC_MAX_SELECTED_STATS)
			.optional(),
		qualityClass: z.enum(ArtQuality).optional(),
	})
	.superRefine((art, ctx) => {
		if (!art.instance_id && !art.instanceId) {
			ctx.addIssue({
				code: 'custom',
				path: ['instance_id'],
				message: 'is required',
			})
		}
		if (!art.item_id && !art.itemId) {
			ctx.addIssue({
				code: 'custom',
				path: ['item_id'],
				message: 'is required',
			})
		}
		if (!art.selected_stats && !art.selectedStats) {
			ctx.addIssue({
				code: 'custom',
				path: ['selected_stats'],
				message: 'is required',
			})
		}
		if (!art.quality_class && !art.qualityClass) {
			ctx.addIssue({
				code: 'custom',
				path: ['quality_class'],
				message: 'is required',
			})
		}
	})
	.transform(
		({
			instanceId,
			itemId,
			selectedStats,
			qualityClass,
			instance_id,
			item_id,
			selected_stats,
			quality_class,
			...rest
		}) => ({
			...rest,
			instance_id: (instance_id ?? instanceId) as string,
			item_id: (item_id ?? itemId) as string,
			selected_stats: (selected_stats ?? selectedStats ?? []) as (
				| string
				| null
			)[],
			quality_class: (quality_class ?? qualityClass) as ArtQuality,
		})
	)

// Boost categories and sickness keys may grow with game updates, so only their
// count and value sizes are bounded; unknown keys are stored as sent.
const boostSchema = z
	.record(boundedString(200), boundedString(200).nullable())
	.refine((record) => Object.keys(record).length <= BUILD_SYNC_MAX_BOOSTS, {
		message: `boost exceeds maximum of ${BUILD_SYNC_MAX_BOOSTS} entries`,
	})

const armorSchema = z.looseObject({
	id: idString,
	level: finiteNumber.min(0).max(1000),
})

const containerSchema = z.looseObject({
	id: idString,
	slots: z.array(idString.nullable()).max(BUILD_SYNC_MAX_SLOTS),
})

// Client builds carry extra presentation-only fields (reaction, sickness,
// unknown future keys), so known fields are validated and the rest preserved.
const buildSchema = z.looseObject({
	arts: z.array(artSchema).max(BUILD_SYNC_MAX_ARTS),
	boost: boostSchema,
	armor: armorSchema.nullable(),
	container: containerSchema.nullable().optional(),
	reaction: boundedString(200).nullable().optional(),
	sickness: z
		.record(boundedString(50), finiteNumber.min(0).max(1000))
		.refine(
			(record) => Object.keys(record).length <= BUILD_SYNC_MAX_SICKNESS,
			{
				message: `sickness exceeds maximum of ${BUILD_SYNC_MAX_SICKNESS} entries`,
			}
		)
		.optional(),
})

const defaultsSchema = z.looseObject({
	art: z
		.looseObject({
			percent: finiteNumber,
			potential: finiteNumber,
		})
		.optional(),
	armor: z
		.looseObject({
			level: finiteNumber,
		})
		.optional(),
	sicknessDisplay: z.enum(['new', 'old']).optional(),
})

const tagSchema = boundedString(BUILD_SYNC_MAX_TAG_LENGTH).min(1)

// Published build ids are integers in the API but stored as text here, so the
// client may send either representation.
const apiBuildIdSchema = z
	.union([
		boundedString(BUILD_SYNC_MAX_API_BUILD_ID_LENGTH).min(1),
		finiteNumber.int(),
	])
	.transform((value) => (typeof value === 'number' ? String(value) : value))

const savedBuildSchema = z.object({
	id: z.uuid(),
	name: boundedString(BUILD_SYNC_MAX_NAME_LENGTH),
	build: buildSchema,
	defaults: defaultsSchema,
	apiBuildId: apiBuildIdSchema.nullable().optional(),
	tags: z.array(tagSchema).max(BUILD_SYNC_MAX_TAGS).optional(),
	createdAt: timestamp,
	updatedAt: timestamp,
})

export type SavedBuildPayload = z.infer<typeof savedBuildSchema>

export type SavedBuildParseResult =
	| { ok: true; value: SavedBuildPayload }
	| { ok: false; error: string }

function serializedSize(value: unknown): number {
	const json = JSON.stringify(value)
	return json === undefined ? 0 : new TextEncoder().encode(json).byteLength
}

export function parseSavedBuild(input: unknown): SavedBuildParseResult {
	if (typeof input !== 'object' || input === null) {
		return { ok: false, error: 'build must be an object' }
	}
	const size = serializedSize({
		build: (input as Record<string, unknown>).build,
		defaults: (input as Record<string, unknown>).defaults,
	})
	if (size > BUILD_SYNC_MAX_BYTES) {
		return { ok: false, error: 'build payload exceeds maximum size' }
	}
	const result = savedBuildSchema.safeParse(input)
	if (!result.success) {
		return { ok: false, error: result.error.issues[0].message }
	}
	return { ok: true, value: result.data }
}

import { prisma } from '@/lib/prisma'
import type { SavedBuildPayload } from './schema'

export const BUILD_SYNC_LIMIT = 10

// Advisory lock namespace serialising per-user build-sync writes.
const BUILD_SYNC_LOCK_NAMESPACE = 2_026_112_9

export type SyncBuild = SavedBuildPayload & { revision: number }

export class BuildSyncError extends Error {
	constructor(
		readonly status: number,
		readonly code: string
	) {
		super(code)
	}
}

type BuildSyncRow = {
	build_id: string
	revision: number
	name: string
	data: unknown
	defaults: unknown
	api_build_id: string | null
	tags: string[]
	client_created_at: bigint
	client_updated_at: bigint
}

function toSyncBuild(row: BuildSyncRow): SyncBuild {
	return {
		id: row.build_id,
		name: row.name,
		build: row.data as SyncBuild['build'],
		defaults: row.defaults as SyncBuild['defaults'],
		...(row.api_build_id ? { apiBuildId: row.api_build_id } : {}),
		tags: row.tags,
		createdAt: Number(row.client_created_at),
		updatedAt: Number(row.client_updated_at),
		revision: row.revision,
	}
}

function persistedData(payload: SavedBuildPayload) {
	return {
		name: payload.name,
		data: JSON.parse(JSON.stringify(payload.build)) as object,
		defaults: JSON.parse(JSON.stringify(payload.defaults)) as object,
		api_build_id: payload.apiBuildId ?? null,
		tags: payload.tags ?? [],
		client_created_at: BigInt(payload.createdAt),
		client_updated_at: BigInt(payload.updatedAt),
	}
}

function isUniqueViolation(error: unknown): boolean {
	return (error as { code?: string })?.code === 'P2002'
}

class BuildSyncService {
	async list(user_id: number): Promise<{ builds: SyncBuild[] }> {
		const rows = await prisma.buildSync.findMany({
			where: { user_id },
			orderBy: [{ client_created_at: 'asc' }, { build_id: 'asc' }],
		})
		return { builds: rows.map(toSyncBuild) }
	}

	async put(
		user_id: number,
		build_id: string,
		payload: SavedBuildPayload,
		revision: number | null
	): Promise<SyncBuild> {
		if (payload.id !== build_id) {
			throw new BuildSyncError(422, 'BUILD_SYNC_ID_MISMATCH')
		}
		if (revision === null) {
			return this.create(user_id, build_id, payload)
		}
		return this.update(user_id, build_id, payload, revision)
	}

	private async create(
		user_id: number,
		build_id: string,
		payload: SavedBuildPayload
	): Promise<SyncBuild> {
		try {
			return await prisma.$transaction(
				async (tx) => {
					// Serialise creates for one user so the limit cannot be
					// exceeded by parallel requests.
					await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BUILD_SYNC_LOCK_NAMESPACE}::int, ${user_id}::int)`

					const existing = await tx.buildSync.findUnique({
						where: {
							user_id_build_id: { user_id, build_id },
						},
						select: { revision: true },
					})
					if (existing)
						throw new BuildSyncError(409, 'BUILD_SYNC_CONFLICT')

					const count = await tx.buildSync.count({
						where: { user_id },
					})
					if (count >= BUILD_SYNC_LIMIT) {
						throw new BuildSyncError(409, 'BUILD_SYNC_LIMIT')
					}

					const created = await tx.buildSync.create({
						data: {
							user_id,
							build_id,
							revision: 1,
							...persistedData(payload),
						},
					})
					return toSyncBuild(created)
				},
				{ timeout: 15000 }
			)
		} catch (error) {
			if (error instanceof BuildSyncError) throw error
			if (isUniqueViolation(error)) {
				throw new BuildSyncError(409, 'BUILD_SYNC_CONFLICT')
			}
			throw error
		}
	}

	private async update(
		user_id: number,
		build_id: string,
		payload: SavedBuildPayload,
		revision: number
	): Promise<SyncBuild> {
		const updated = await prisma.buildSync.updateManyAndReturn({
			where: { user_id, build_id, revision },
			data: {
				revision: { increment: 1 },
				...persistedData(payload),
			},
		})
		if (updated.length === 0) {
			throw new BuildSyncError(409, 'BUILD_SYNC_CONFLICT')
		}
		return toSyncBuild(updated[0])
	}

	async remove(
		user_id: number,
		build_id: string,
		revision: number
	): Promise<void> {
		const deleted = await prisma.buildSync.deleteMany({
			where: { user_id, build_id, revision },
		})
		if (deleted.count > 0) return

		const exists = await prisma.buildSync.findUnique({
			where: { user_id_build_id: { user_id, build_id } },
			select: { revision: true },
		})
		// Missing builds are treated as already deleted (idempotent).
		if (exists) throw new BuildSyncError(409, 'BUILD_SYNC_CONFLICT')
	}
}

export const buildSyncService = new BuildSyncService()

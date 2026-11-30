-- CreateTable
CREATE TABLE "build_sync" (
    "user_id" INTEGER NOT NULL,
    "build_id" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "defaults" JSONB NOT NULL,
    "api_build_id" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "client_created_at" BIGINT NOT NULL,
    "client_updated_at" BIGINT NOT NULL,
    "synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "build_sync_pkey" PRIMARY KEY ("user_id","build_id")
);

-- AddForeignKey
ALTER TABLE "build_sync" ADD CONSTRAINT "build_sync_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

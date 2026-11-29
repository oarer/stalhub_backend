-- CreateTable
CREATE TABLE "hot_auction_config" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "ttl_ms" INTEGER NOT NULL DEFAULT 15000,
    "jitter_min_ms" INTEGER NOT NULL DEFAULT 500,
    "jitter_max_ms" INTEGER NOT NULL DEFAULT 2500,
    "max_items_per_conn" INTEGER NOT NULL DEFAULT 2,
    "max_conns_per_user" INTEGER NOT NULL DEFAULT 0,
    "max_connections" INTEGER NOT NULL DEFAULT 0,
    "max_channels" INTEGER NOT NULL DEFAULT 500,
    "allowed_regions" TEXT[] DEFAULT ARRAY['ru', 'eu']::TEXT[],
    "allowed_items" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "auth_required" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" INTEGER,

    CONSTRAINT "hot_auction_config_pkey" PRIMARY KEY ("id")
);

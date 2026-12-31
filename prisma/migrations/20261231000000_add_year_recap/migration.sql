-- CreateEnum
CREATE TYPE "RecapStatus" AS ENUM ('DRAFT', 'GENERATING', 'REVIEW', 'PUBLISHED', 'FAILED');

-- CreateTable
CREATE TABLE "recap_years" (
    "year" INTEGER NOT NULL,
    "status" "RecapStatus" NOT NULL DEFAULT 'DRAFT',
    "period_start" TIMESTAMP(3) NOT NULL,
    "period_end" TIMESTAMP(3) NOT NULL,
    "users_count" INTEGER NOT NULL DEFAULT 0,
    "generation_started_at" TIMESTAMP(3),
    "generated_at" TIMESTAMP(3),
    "generation_error" TEXT,
    "approved_by" INTEGER,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recap_years_pkey" PRIMARY KEY ("year")
);

-- CreateTable
CREATE TABLE "user_recaps" (
    "id" SERIAL NOT NULL,
    "year" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "activity_score" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_recaps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "personal_daily_snapshots" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "day" DATE NOT NULL,
    "region" TEXT NOT NULL,
    "character_name" TEXT NOT NULL,
    "character_uuid" TEXT,
    "stats" JSONB NOT NULL DEFAULT '[]',
    "profile" JSONB,
    "captured_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "personal_daily_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "personal_monthly_snapshots" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "region" TEXT NOT NULL,
    "character_name" TEXT NOT NULL,
    "character_uuid" TEXT,
    "period_start" TIMESTAMP(3) NOT NULL,
    "period_end" TIMESTAMP(3) NOT NULL,
    "days_with_data" INTEGER NOT NULL DEFAULT 0,
    "first_day" DATE,
    "last_day" DATE,
    "data" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "personal_monthly_snapshots_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "personal_monthly_snapshots_month_check" CHECK ("month" >= 1 AND "month" <= 12)
);

-- CreateIndex
CREATE UNIQUE INDEX "user_recaps_year_user_id_key" ON "user_recaps"("year", "user_id");
CREATE INDEX "user_recaps_year_activity_score_idx" ON "user_recaps"("year", "activity_score");
CREATE INDEX "user_recaps_user_id_year_idx" ON "user_recaps"("user_id", "year");
CREATE UNIQUE INDEX "personal_daily_snapshots_user_id_day_key" ON "personal_daily_snapshots"("user_id", "day");
CREATE INDEX "personal_daily_snapshots_user_id_day_idx" ON "personal_daily_snapshots"("user_id", "day");
CREATE UNIQUE INDEX "personal_monthly_snapshots_user_id_year_month_key" ON "personal_monthly_snapshots"("user_id", "year", "month");
CREATE INDEX "personal_monthly_snapshots_user_id_year_month_idx" ON "personal_monthly_snapshots"("user_id", "year", "month");

-- AddForeignKey
ALTER TABLE "user_recaps" ADD CONSTRAINT "user_recaps_year_fkey" FOREIGN KEY ("year") REFERENCES "recap_years"("year") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_recaps" ADD CONSTRAINT "user_recaps_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "personal_daily_snapshots" ADD CONSTRAINT "personal_daily_snapshots_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "personal_monthly_snapshots" ADD CONSTRAINT "personal_monthly_snapshots_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Seed the recap admin permission for existing and future deployments.
INSERT INTO "permission" ("name", "description") VALUES ('recap:manage', 'Generate and publish yearly recap cards') ON CONFLICT ("name") DO NOTHING;

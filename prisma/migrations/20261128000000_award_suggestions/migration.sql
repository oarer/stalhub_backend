-- CreateEnum
CREATE TYPE "AwardNomineeStatus" AS ENUM ('APPROVED', 'PENDING', 'REJECTED');

-- AlterTable
ALTER TABLE "award_categories" ADD COLUMN "allow_suggestions" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "award_nominees" ADD COLUMN "status" "AwardNomineeStatus" NOT NULL DEFAULT 'APPROVED',
ADD COLUMN "rejection_reason" TEXT,
ADD COLUMN "reviewed_by" INTEGER,
ADD COLUMN "reviewed_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "award_nominees_category_id_status_idx" ON "award_nominees"("category_id", "status");

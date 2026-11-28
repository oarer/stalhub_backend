-- AlterEnum
ALTER TYPE "AwardCategoryKind" ADD VALUE 'WEAPON';

-- AlterTable
ALTER TABLE "award_nominees" ADD COLUMN "weapon_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "award_nominees_category_id_weapon_id_key" ON "award_nominees"("category_id", "weapon_id");

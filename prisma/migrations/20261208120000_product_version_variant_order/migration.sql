-- AlterTable
ALTER TABLE "Product" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "Variant" ADD COLUMN "order" INTEGER NOT NULL DEFAULT 0;

-- Hand-added: existing variants keep the order they were listed in until now, their creation order.
UPDATE "Variant" AS v SET "order" = numbered.position
FROM (
  SELECT id, row_number() OVER (PARTITION BY "productId" ORDER BY "createdAt", id) - 1 AS position
  FROM "Variant"
) AS numbered
WHERE v.id = numbered.id;

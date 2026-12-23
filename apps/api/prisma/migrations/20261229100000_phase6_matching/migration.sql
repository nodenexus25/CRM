-- AlterTable
ALTER TABLE "candidate_embeddings" ADD COLUMN     "contentHash" TEXT;

-- CreateTable
CREATE TABLE "match_runs" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "results" JSONB NOT NULL DEFAULT '[]',
    "provenance" JSONB NOT NULL DEFAULT '{}',
    "considered" INTEGER NOT NULL DEFAULT 0,
    "usedVectors" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "match_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "match_runs_tenantId_entityType_entityId_createdAt_idx" ON "match_runs"("tenantId", "entityType", "entityId", "createdAt");

-- AddForeignKey
ALTER TABLE "match_runs" ADD CONSTRAINT "match_runs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_runs" ADD CONSTRAINT "match_runs_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Vector index for matching and semantic search. Vectors are L2-normalised,
-- so cosine distance (`<=>`) orders exactly like similarity.
CREATE INDEX IF NOT EXISTS "candidate_embeddings_embedding_hnsw_idx"
  ON "candidate_embeddings" USING hnsw ("embedding" vector_cosine_ops);

CREATE TABLE "EconomyFlow" (
    "id" BIGSERIAL PRIMARY KEY,
    "guildId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "supplyDelta" BIGINT NOT NULL,
    "bankDelta" BIGINT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "EconomyFlow_guildId_createdAt_idx" ON "EconomyFlow" ("guildId", "createdAt");

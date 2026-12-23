CREATE TABLE "ColorRoleClaim" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "guildId" TEXT NOT NULL,
    "userDiscordId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "itemId" INTEGER NOT NULL REFERENCES "Item"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "deliveryStarted" BOOLEAN NOT NULL DEFAULT false,
    "delivered" BOOLEAN NOT NULL DEFAULT false
);

CREATE UNIQUE INDEX "ColorRoleClaim_guildId_userDiscordId_key" ON "ColorRoleClaim"("guildId", "userDiscordId");
CREATE INDEX "ColorRoleClaim_guildId_delivered_expiresAt_idx" ON "ColorRoleClaim"("guildId", "delivered", "expiresAt");
CREATE INDEX "ColorRoleClaim_itemId_idx" ON "ColorRoleClaim"("itemId");

type GameplayDates = {
  lastMessageRewardAt: Date | null;
  lastRobAt: Date | null;
  lastHeistAt: Date | null;
  lastCoinFlipAt: Date | null;
  lastBodyguardAt: Date | null;
  jailDurationSeconds: number | null;
};

// Compatibility aliases belong at the API boundary, never in database queries.
export function gameplayResponse<T extends GameplayDates>(user: T) {
  return {
    ...user,
    lastMessageDate: String(user.lastMessageRewardAt?.getTime() ?? 0),
    lastRobDate: String(user.lastRobAt?.getTime() ?? 0),
    lastHeistDate: String(user.lastHeistAt?.getTime() ?? 0),
    lastCoinFlipDate: String(user.lastCoinFlipAt?.getTime() ?? 0),
    lastBodyguardDate: String(user.lastBodyguardAt?.getTime() ?? 0),
    jailTime: String(user.jailDurationSeconds ?? 0),
  };
}

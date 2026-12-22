// Prevent /play from starting a real queue while a controlled test owns the player.
export const musicTests = new Set<string>();

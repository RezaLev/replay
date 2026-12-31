/** "91,7%": one decimal with a comma, the way every success rate with a decimal is written in Replay. */
export const percentText = (rate: number): string => `${rate.toFixed(1).replace('.', ',')}%`;

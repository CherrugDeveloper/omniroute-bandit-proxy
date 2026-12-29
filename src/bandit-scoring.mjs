import { profileMultiplier } from './modes-registry.mjs';

/**
 * Compute the UCB1 score for a model (without random tie-breaker).
 * Used for pinned models where we don't want the random noise.
 */
export function computeUCB1Score(modelInfo, totalObservations, profile, modelId) {
  if (!modelInfo) return 0;
  
  const N = modelInfo.N || 0;
  const sum_reward = modelInfo.sum_reward || 0;
  const avgReward = N > 0 ? sum_reward / N : 1.0;
  const avgLatency = modelInfo.avg_latency || 250;
  const baselineLatency = 500;
  const latencyFactor = baselineLatency / Math.max(avgLatency, 100);
  const qualitySpeedScore = avgReward * latencyFactor;
  
  let ucbScore;
  if (N === 0) {
    // Prioritize untested models (N = 0) with high optimistic bonus
    ucbScore = 2.0 * qualitySpeedScore + 0.8 * Math.sqrt(Math.log(totalObservations + 1) / 1);
  } else {
    const explorationBonus = 0.5 * Math.sqrt(Math.log(totalObservations + 1) / N);
    ucbScore = (avgReward + explorationBonus) * qualitySpeedScore;
  }
  
  // Apply profile multiplier (no random tie-breaker for deterministic pinned model scoring)
  const mult = profileMultiplier(profile, modelId);
  return ucbScore * mult;
}

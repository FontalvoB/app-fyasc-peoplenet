import type { LivenessChallenge } from "../../lib/attendance-api";

export const LIVENESS_CHALLENGES = ["BLINK", "TURN_LEFT", "TURN_RIGHT", "SMILE"] as const satisfies readonly LivenessChallenge[];

export interface FaceSignals {
  /** Positive means the subject turned to their left in an unmirrored frame. */
  yaw: number;
  blink: number;
  smile: number;
}

interface ChallengeState {
  challenge: LivenessChallenge;
  phase: "align" | "gesture" | "return" | "complete";
  since: number | null;
  score: number;
}

export function createChallenge(challenge: LivenessChallenge): ChallengeState {
  return { challenge, phase: "align", since: null, score: 0 };
}

export function observeChallenge(state: ChallengeState, signals: FaceSignals | null, now: number): ChallengeState {
  const { challenge, phase, since } = state;
  if (!signals) return createChallenge(challenge);
  const frontal = Math.abs(signals.yaw) <= 0.12;
  const neutral = frontal && signals.blink <= 0.36 && (challenge !== "SMILE" || signals.smile <= 0.38);
  if (phase === "align") {
    if (!neutral) return createChallenge(challenge);
    return since !== null && now - since >= 400
      ? { ...state, phase: "gesture", since: null }
      : { ...state, since: since ?? now };
  }
  if (phase === "return") {
    if (since === null || now - since > (challenge === "BLINK" ? 850 : 4000)) return createChallenge(challenge);
    return neutral ? { ...state, phase: "complete" } : state;
  }
  if (phase === "complete") return state;

  const score = challenge === "BLINK" ? signals.blink
    : challenge === "SMILE" ? signals.smile
    : Math.min(1, Math.max(0, signals.yaw * (challenge === "TURN_LEFT" ? 1 : -1) * 2));
  const reached = challenge === "BLINK" ? frontal && score >= 0.68
    : challenge === "SMILE" ? frontal && score >= 0.62
    : score >= 0.42 && signals.blink <= 0.36;
  if (!reached) return { ...state, since: null, score: 0 };
  if (challenge === "BLINK" || (since !== null && now - since >= 220)) {
    return { ...state, phase: "return", since: now, score: Math.max(score, state.score) };
  }
  return { ...state, since: since ?? now, score: Math.max(score, state.score) };
}

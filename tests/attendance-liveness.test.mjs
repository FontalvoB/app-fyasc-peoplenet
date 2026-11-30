import assert from "node:assert/strict";
import test from "node:test";
import { createChallenge, observeChallenge } from "../src/redesign/components/liveness-challenge.ts";

const neutral = { yaw: 0, blink: 0.1, smile: 0.1 };
const aligned = (challenge) => observeChallenge(observeChallenge(createChallenge(challenge), neutral, 0), neutral, 450);

test("a blink must start with open eyes and reopen before it passes", () => {
  const closed = { ...neutral, blink: 0.9 };
  let state = observeChallenge(createChallenge("BLINK"), closed, 0);
  state = observeChallenge(state, closed, 550);
  assert.equal(state.phase, "align");
  state = observeChallenge(aligned("BLINK"), closed, 550);
  assert.equal(state.phase, "return");
  assert.equal(observeChallenge(state, neutral, 700).phase, "complete");
  assert.equal(observeChallenge(state, neutral, 1600).phase, "align");
});

test("turns require the correct direction, a held gesture, and a return to center", () => {
  for (const [challenge, yaw] of [["TURN_LEFT", 0.34], ["TURN_RIGHT", -0.34]]) {
    const wrong = observeChallenge(aligned(challenge), { ...neutral, yaw: -yaw }, 500);
    assert.equal(wrong.phase, "gesture");
    assert.equal(wrong.since, null);
    const turned = { ...neutral, yaw };
    let state = observeChallenge(wrong, turned, 560);
    state = observeChallenge(state, turned, 800);
    assert.equal(state.phase, "return");
    assert.equal(observeChallenge(state, neutral, 920).phase, "complete");
  }
});

test("a smile must be held, and losing a face resets the challenge", () => {
  const smiling = { ...neutral, smile: 0.86 };
  let state = observeChallenge(aligned("SMILE"), smiling, 550);
  assert.equal(state.phase, "gesture");
  state = observeChallenge(state, smiling, 810);
  assert.equal(state.phase, "return");
  assert.equal(observeChallenge(state, neutral, 960).phase, "complete");
  assert.equal(observeChallenge(state, null, 960).phase, "align");
});

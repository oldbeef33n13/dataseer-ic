// Only isolated trials may use the batch runners. In JS null <= cap is true.
import assert from 'node:assert/strict';
export function requireTrialBudget(policy, ceilings) {
  for (const [key, cap] of Object.entries(ceilings)) {
    const value = policy?.[key];
    assert(Number.isSafeInteger(value) && value > 0 && value <= cap,
      `Paid trial requires an explicit ${key} limit of 1..${cap}`);
  }
}

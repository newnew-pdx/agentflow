import { advanceOnce } from './advance.js';

const defaultMaximumActions = 10;

/** Execute a bounded sequence of safe actions, stopping before every human gate. */
export async function flowCommand(stepId: string, options: { maxActions?: string } = {}): Promise<void> {
  const maximumActions = parseMaximumActions(options.maxActions);
  const seen = new Set<string>();

  for (let count = 0; count < maximumActions; count += 1) {
    const action = await advanceOnce(stepId);
    if (!action || action.kind === 'pause') return;

    const decisionKey = `${action.runId}:${action.kind}`;
    if (seen.has(decisionKey)) {
      console.log(`Paused: repeated_decision:${decisionKey}`);
      return;
    }
    seen.add(decisionKey);
  }

  console.log(`Paused: maximum_action_count:${maximumActions}`);
}

function parseMaximumActions(value: string | undefined): number {
  if (value === undefined) return defaultMaximumActions;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new Error('--max-actions must be an integer from 1 to 100.');
  }
  return parsed;
}

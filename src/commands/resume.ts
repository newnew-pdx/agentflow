import { advanceCommand } from './advance.js';

/**
 * Resume uses the same conservative decision path as advance.  The action engine
 * consults workflow events first and returns a pause for corrupt or uncertain runs.
 */
export async function resumeCommand(stepId: string): Promise<void> {
  await advanceCommand(stepId);
}

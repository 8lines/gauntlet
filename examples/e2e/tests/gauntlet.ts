import { connectGauntlet } from '@8lines/gauntlet-e2e';

// Only the operations listed here are available to tests.
export const gauntlet = await connectGauntlet({
  baseUrl: process.env.GAUNTLET_URL!,
  token: process.env.GAUNTLET_TOKEN!,
  target: process.env.GAUNTLET_TARGET ?? 'typescript-fixture',
  operations: { 'applications.change-state': {} },
});

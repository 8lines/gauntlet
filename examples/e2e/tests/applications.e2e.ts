import { beforeEach, test } from 'e2e';
import { gauntlet } from './gauntlet.ts';

beforeEach(async () => {
  await gauntlet.run('applications.change-state', {
    applicationId: 'app-1',
    workflowState: 'pending',
    effectiveAt: new Date().toISOString(),
    notify: false,
  });
});

test('application starts in the pending state', async ({ agent }) => {
  await agent.assert('the application app-1 is shown as pending');
});

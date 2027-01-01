/** Opens the app for hand testing with an invented library. Writes go to the mock only. */
import { MOCK_USER, MockJellyfin } from '@jellymind/jellyfin-mock';
import { launch } from './app.ts';
import { dvdRip } from './sample.ts';

const mock = await new MockJellyfin({ media: dvdRip() }).start();
process.env['JELLYMIND_TEST_SHOW'] = '1';
const { app, page } = await launch({});
await page.getByLabel('Server address').fill(mock.url);
await page.getByRole('switch').click();
await page.getByLabel('Username').fill(MOCK_USER.username);
await page.getByLabel('Password').fill(MOCK_USER.password);
await page.getByRole('button', { name: 'Sign in' }).click();
await app.waitForEvent('close', { timeout: 0 });
await mock.stop();

import { MOCK_USER, MockJellyfin } from './server.ts';

const mock = await new MockJellyfin().start(Number(process.env['PORT'] ?? 8097));
console.log(`Mock Jellyfin at ${mock.url} (user ${MOCK_USER.username}, password ${MOCK_USER.password})`);

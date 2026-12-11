// The proxy on snswserver reaches the backend on morpheus over Tailscale,
// whose link MTU is 1280. On Docker's default 1500 bridge, replies bigger than
// one packet stalled and the public API answered 504 (2026-12-11,
// /api/services/public). Each morpheus compose file must keep its default
// network at the tailnet MTU. A lint rule cannot see YAML, so this test does.
const fs = require('fs');
const path = require('path');

const DEPLOY_DIR = path.join(__dirname, '..', 'deploy');
const MTU_BLOCK =
  /^networks:\r?\n {2}default:\r?\n {4}driver_opts:\r?\n {6}com\.docker\.network\.driver\.mtu: "1280"\s*$/m;

const composeFiles = fs
  .readdirSync(DEPLOY_DIR)
  .filter((name) => /^docker-compose.*\.morpheus\.yml$/.test(name));

describe('morpheus compose files keep the tailnet MTU', () => {
  it('finds the morpheus compose files', () => {
    expect(composeFiles.sort()).toEqual([
      'docker-compose-staging.morpheus.yml',
      'docker-compose.morpheus.yml',
    ]);
  });

  it.each(composeFiles)('%s sets the default network MTU to 1280', (name) => {
    const text = fs.readFileSync(path.join(DEPLOY_DIR, name), 'utf8');
    expect(text).toMatch(MTU_BLOCK);
    expect(text).not.toMatch(/network_mode:/);
  });
});

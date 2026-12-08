import { describe, expect, it } from 'bun:test';
import { missingDockerMessage, stoppedDockerMessage } from '../isolation.ts';

describe('container isolation hints name the Docker install that matches the platform', () => {
  it('points Linux at Docker Engine and the systemd service', () => {
    const missing = missingDockerMessage('linux');
    expect(missing).toContain('Install Docker Engine');
    expect(missing).not.toContain('Docker Desktop');
    expect(missing).toContain('`container.docker`');

    const stopped = stoppedDockerMessage('', 'linux');
    expect(stopped).toContain('Start the Docker service (e.g. `sudo systemctl start docker`)');
    expect(stopped).not.toContain('Docker Desktop');
  });

  it('keeps the Docker Desktop wording on macOS', () => {
    expect(missingDockerMessage('darwin')).toContain('Install Docker Desktop');
    expect(stoppedDockerMessage('', 'darwin')).toBe(
      'Docker is not running, so its tools have nowhere to run. Start Docker Desktop.'
    );
  });

  it('appends the probe detail when there is one', () => {
    expect(stoppedDockerMessage('cannot connect', 'linux')).toBe(
      'Docker is not running, so its tools have nowhere to run. Start the Docker service (e.g. `sudo systemctl start docker`). (cannot connect)'
    );
  });
});

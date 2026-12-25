import type { Device } from '@hub/contracts/api/auth';

export function currentDevice(inTauri: boolean, userAgent: string): Device {
  if (!inTauri) return { name: 'Browser', platform: 'web' };
  const platform = /Android/.test(userAgent)
    ? 'android'
    : /Windows/.test(userAgent)
      ? 'windows'
      : 'linux';
  return { name: `Hub app on ${platform}`, platform };
}

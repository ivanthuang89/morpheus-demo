'use client';

import { useEffect } from 'react';

export default function UserpilotInit() {
  useEffect(() => {
    async function identify() {
      try {
        const res = await fetch('/api/me');
        if (!res.ok) return; // not logged in yet — skip
        const { username } = await res.json();

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const up = (window as any).Userpilot;
        if (up && typeof up.identify === 'function') {
          up.identify(username, { name: username });
          console.log('[Userpilot] identify ->', username);
        }
      } catch (e) {
        console.warn('[Userpilot] identify failed:', e);
      }
    }
    identify();
  }, []);

  return null;
}

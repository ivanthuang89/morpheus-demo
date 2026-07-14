'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

export default function UserpilotInit() {
  const pathname = usePathname();

  // Identify user once on mount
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

  // Reload Userpilot on every route change so flows fire on each page
  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const up = (window as any).Userpilot;
    if (up && typeof up.reload === 'function') {
      up.reload();
    }
  }, [pathname]);

  return null;
}

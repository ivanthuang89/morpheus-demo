'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { Userpilot } from 'userpilot';

Userpilot.initialize('NX-177898e5', { hostname: 'morpheus.dealmaker-labs.com' });

export default function UserpilotInit() {
  const pathname = usePathname();

  // Identify user once on mount
  useEffect(() => {
    async function identify() {
      try {
        const res = await fetch('/api/me');
        if (!res.ok) return; // not logged in yet — skip
        const { username } = await res.json();
        Userpilot.identify(username, { name: username });
        console.log('[Userpilot] identify ->', username);
      } catch (e) {
        console.warn('[Userpilot] identify failed:', e);
      }
    }
    identify();
  }, []);

  // Reload Userpilot on every route change so flows fire on each page
  useEffect(() => {
    Userpilot.reload();
  }, [pathname]);

  return null;
}

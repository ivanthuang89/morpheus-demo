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
        const user = await res.json();
        const { username, email, created_at } = user;
        console.log('[Userpilot] about to identify:', user);
        if (!username) {
          console.warn('[Userpilot] identify skipped — username is empty or undefined');
          return;
        }
        const traits: Record<string, string> = { name: username };
        if (email)      traits.email      = email;
        if (created_at) traits.created_at = created_at;
        Userpilot.identify(username, traits);
        console.log('[Userpilot] identify called successfully');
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

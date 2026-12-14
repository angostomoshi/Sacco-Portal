import { useCallback, useEffect, useRef, useState } from 'react';

const desktop = () => typeof window !== 'undefined' && window.innerWidth > 1000;
const readPreference = (key) => {
  try { return localStorage.getItem(key) !== 'closed'; } catch { return true; }
};

export default function useSidebarState(key, toggleSelector) {
  const desktopRef = useRef(desktop());
  const [open, setOpenState] = useState(() => desktopRef.current && readPreference(key));
  const openRef = useRef(open);

  const setOpen = useCallback((value) => {
    const next = typeof value === 'function' ? value(openRef.current) : value;
    openRef.current = next;
    setOpenState(next);
    if (desktopRef.current) {
      try { localStorage.setItem(key, next ? 'open' : 'closed'); } catch { /* Sidebar still works without storage. */ }
    }
  }, [key]);

  useEffect(() => {
    const onResize = () => {
      const nextDesktop = desktop();
      if (nextDesktop === desktopRef.current) return;
      desktopRef.current = nextDesktop;
      const nextOpen = nextDesktop && readPreference(key);
      openRef.current = nextOpen;
      setOpenState(nextOpen);
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || !openRef.current || document.querySelector('dialog[open], .user-menu-panel')) return;
      setOpen(false);
      window.setTimeout(() => document.querySelector(toggleSelector)?.focus(), 0);
    };
    window.addEventListener('resize', onResize);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', onResize);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [key, setOpen, toggleSelector]);

  return [open, setOpen];
}

import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

/** Names the browser tab. After navigating, the page starts at its top with the focus on its heading. */
export function usePage(title: string, focusHeading = true) {
  const heading = useRef<HTMLHeadingElement>(null);
  // The first page keeps the focus where the browser put it.
  const arrived = useLocation().key !== 'default';
  const focusOnArrival = useRef(arrived && focusHeading);

  useEffect(() => { document.title = `${title} | DistriBonilla`; }, [title]);
  useEffect(() => {
    if (!focusOnArrival.current) return;
    document.documentElement.scrollTop = 0;
    heading.current?.focus();
  }, []);

  return heading;
}

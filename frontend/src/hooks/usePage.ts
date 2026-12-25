import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

/** Names the browser tab. After navigating, the focus goes to the heading of the new page. */
export function usePage(title: string) {
  const heading = useRef<HTMLHeadingElement>(null);
  // The first page keeps the focus where the browser put it.
  const arrived = useLocation().key !== 'default';
  const focusOnArrival = useRef(arrived);

  useEffect(() => { document.title = `${title} | DistriBonilla`; }, [title]);
  useEffect(() => { if (focusOnArrival.current) heading.current?.focus(); }, []);

  return heading;
}

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';

interface HighlightBox {
  y: number;
  height: number;
  visible: boolean;
}

/**
 * Tracks a single gliding translucent highlight pill inside a vertical list.
 * Positions exclusively via transform + height so the pill slides smoothly
 * between rows and never teleports or gets stuck during scroll/drag.
 */
export function useGlidingHighlight<T extends HTMLElement = HTMLElement>() {
  const containerRef = useRef<T>(null);
  const [box, setBox] = useState<HighlightBox>({ y: 0, height: 0, visible: false });

  const clear = useCallback(() => {
    setBox((prev) => (prev.visible ? { ...prev, visible: false } : prev));
  }, []);

  const moveTo = useCallback((el: HTMLElement | null) => {
    const container = containerRef.current;
    if (!container || !el) {
      clear();
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const itemRect = el.getBoundingClientRect();
    const y = itemRect.top - containerRect.top + container.scrollTop;
    const height = itemRect.height;
    setBox({ y, height, visible: true });
  }, [clear]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handleScroll = () => clear();
    const handleDragStart = () => clear();
    container.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('blur', clear);
    document.addEventListener('dragstart', handleDragStart, true);
    return () => {
      container.removeEventListener('scroll', handleScroll);
      window.removeEventListener('blur', clear);
      document.removeEventListener('dragstart', handleDragStart, true);
    };
  }, [clear]);

  const indicatorStyle: CSSProperties = {
    transform: `translate3d(0, ${box.y}px, 0)`,
    height: `${box.height}px`,
    opacity: box.visible ? 1 : 0,
  };

  return {
    containerRef,
    indicatorStyle,
    visible: box.visible,
    moveTo,
    clear,
  };
}

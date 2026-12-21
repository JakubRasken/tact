import { useEffect, useRef } from 'react';
import type { CollisionDetection } from '@dnd-kit/core';
import { detectColumn } from './drag';

const mobile = () => window.matchMedia('(max-width: 760px)').matches;

// Move one column per edge entry. The 4px inset keeps the pointer within
// the column's 7px drop tolerance even when held at the edge of the screen.
export function useEdgeScroll(draggingCard: boolean) {
  const canvas = useRef<HTMLDivElement>(null);
  const animation = useRef(0);
  const destination = useRef<HTMLElement | null>(null);
  const edgeLane = useRef<string | undefined>(undefined);

  function slide(board: HTMLElement, lane: HTMLElement, distance: number) {
    if (destination.current === lane) return;
    cancelAnimationFrame(animation.current);
    const start = performance.now();
    const left = board.scrollLeft;
    const duration = Math.min(380, 160 + Math.abs(distance) * 0.7);
    destination.current = lane;
    const tick = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - start) / duration));
      board.scrollLeft = left + distance * t * t * (3 - 2 * t);
      if (t < 1) animation.current = requestAnimationFrame(tick);
      else destination.current = null;
    };
    animation.current = requestAnimationFrame(tick);
  }

  useEffect(() => () => cancelAnimationFrame(animation.current), []);
  useEffect(() => {
    const board = canvas.current;
    if (!board || !draggingCard || !mobile()) return;
    let edge = 0;
    let startX: number | undefined;
    function move(event: MouseEvent | TouchEvent) {
      if (!board) return;
      const point = 'touches' in event ? event.touches[0] : event;
      if (!point) return;
      const box = board.getBoundingClientRect();
      if (point.clientY < box.top || point.clientY > box.bottom) {
        edgeLane.current = undefined;
        edge = 0;
        return;
      }
      const zone = Math.min(48, box.width * 0.12);
      const x = point.clientX - box.left;
      startX ??= x;
      // Require some travel back into the board to ignore finger jitter.
      if (x > zone + 12 && x < box.width - zone - 12) {
        edge = 0;
        edgeLane.current = undefined;
        startX = x;
      }
      const direction = x < zone ? -1 : x > box.width - zone ? 1 : 0;
      if (!direction || direction === edge || (x - startX) * direction < 10)
        return;
      edge = direction;
      edgeLane.current = undefined;
      const lanes = Array.from(
        board.querySelectorAll<HTMLElement>('[data-lane]'),
      );
      if (direction < 0) lanes.reverse();
      for (const lane of lanes) {
        const rect = lane.getBoundingClientRect();
        const distance =
          direction > 0 ? rect.right - box.right + 4 : rect.left - box.left - 4;
        if (distance * direction > 5) {
          edgeLane.current = lane.dataset.lane;
          slide(board, lane, distance);
          break;
        }
      }
    }
    document.addEventListener('mousemove', move);
    document.addEventListener('touchmove', move, { passive: true });
    return () => {
      edgeLane.current = undefined;
      document.removeEventListener('mousemove', move);
      document.removeEventListener('touchmove', move);
    };
  }, [draggingCard]);

  // A fast flick may end before the first scroll frame.
  function revealDrop(id: string) {
    const board = canvas.current;
    if (!board || !mobile()) return;
    const lane = Array.from(
      board.querySelectorAll<HTMLElement>('[data-lane]'),
    ).find((el) => el.dataset.lane === id);
    if (!lane) return;
    const box = board.getBoundingClientRect(),
      rect = lane.getBoundingClientRect();
    if (rect.left < box.left) slide(board, lane, rect.left - box.left - 4);
    else if (rect.right > box.right)
      slide(board, lane, rect.right - box.right + 4);
  }

  // Keep dnd-kit's vertical list scrolling and desktop behavior.
  function canScroll(element: Element) {
    return element !== canvas.current || !draggingCard || !mobile();
  }
  // Use the incoming lane immediately, even during the first frames of a slide.
  const collisionDetection: CollisionDetection = (args) =>
    detectColumn(args, edgeLane.current);
  return { canvas, canScroll, revealDrop, collisionDetection };
}

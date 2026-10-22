import React, { useRef, useState, useCallback, useEffect } from 'react';

export function useCanvasPanning(
  containerRef: React.RefObject<HTMLDivElement | null>,
  readOnly = false
) {
  const [isSpacePressed, setIsSpacePressed] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const isDraggingRef = useRef(false);
  const momentumRafRef = useRef<number | null>(null);

  const stopMomentum = useCallback(() => {
    if (momentumRafRef.current) {
      cancelAnimationFrame(momentumRafRef.current);
      momentumRafRef.current = null;
    }
  }, []);

  // Listen for Space key to toggle grab-to-pan mode
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat) {
        const target = e.target as HTMLElement;
        if (
          target &&
          (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
        ) {
          return;
        }
        setIsSpacePressed(true);
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setIsSpacePressed(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  // Mouse drag panning interaction
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const container = containerRef.current;
      if (!container) return;

      // Cancel any ongoing momentum animation
      stopMomentum();

      const isMiddleClick = e.button === 1;
      const isLeftClick = e.button === 0;
      if (!isMiddleClick && !isLeftClick) return;

      const target = e.target as HTMLElement;
      const isCardOrControl = readOnly
        ? target.closest(
            '[data-text-selectable="true"], button, input, textarea, a, select, [role="button"]'
          )
        : target.closest(
            '[id^="card-node-"], button, input, textarea, a, select, [role="button"]'
          );

      // Pan if middle click, or if Spacebar is held, or if clicking directly on canvas background
      const shouldPan = isMiddleClick || isSpacePressed || !isCardOrControl;
      if (!shouldPan) return;

      if (isMiddleClick || isSpacePressed) {
        e.preventDefault();
      }

      const startX = e.clientX;
      const startY = e.clientY;
      const initialScrollLeft = container.scrollLeft;
      const initialScrollTop = container.scrollTop;

      let lastX = startX;
      let lastY = startY;
      let lastTime = performance.now();
      let vx = 0;
      let vy = 0;
      let hasDragged = false;

      const onPointerMove = (moveEv: PointerEvent) => {
        const dx = moveEv.clientX - startX;
        const dy = moveEv.clientY - startY;

        if (!hasDragged && Math.hypot(dx, dy) > 3) {
          hasDragged = true;
          isDraggingRef.current = true;
          setIsPanning(true);
          window.getSelection()?.removeAllRanges();
        }

        if (hasDragged) {
          moveEv.preventDefault();
          container.scrollLeft = initialScrollLeft - dx;
          container.scrollTop = initialScrollTop - dy;

          const now = performance.now();
          const dt = Math.max(1, now - lastTime);
          vx = (moveEv.clientX - lastX) / dt;
          vy = (moveEv.clientY - lastY) / dt;
          lastX = moveEv.clientX;
          lastY = moveEv.clientY;
          lastTime = now;
        }
      };

      const onPointerUp = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);

        if (hasDragged) {
          // Suppress trailing click event from drag gesture
          const preventClick = (clickEv: MouseEvent) => {
            clickEv.stopPropagation();
            clickEv.preventDefault();
            window.removeEventListener('click', preventClick, true);
          };
          window.addEventListener('click', preventClick, true);
          setTimeout(() => {
            window.removeEventListener('click', preventClick, true);
          }, 60);

          // Momentum coasting if released with flick velocity
          if (Math.hypot(vx, vy) > 0.15) {
            let curVx = vx * 16;
            let curVy = vy * 16;
            const decay = 0.93;

            const coast = () => {
              if (Math.hypot(curVx, curVy) < 0.3 || !containerRef.current) {
                stopMomentum();
                return;
              }
              containerRef.current.scrollLeft -= curVx;
              containerRef.current.scrollTop -= curVy;
              curVx *= decay;
              curVy *= decay;
              momentumRafRef.current = requestAnimationFrame(coast);
            };
            momentumRafRef.current = requestAnimationFrame(coast);
          }
        }

        setIsPanning(false);
        isDraggingRef.current = false;
      };

      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
    },
    [containerRef, isSpacePressed, readOnly, stopMomentum]
  );

  return {
    isPanning,
    isSpacePressed,
    isDraggingRef,
    handlePointerDown,
  };
}

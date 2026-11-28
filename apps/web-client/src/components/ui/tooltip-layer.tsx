'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname } from 'next/navigation';

/**
 * Capa única de tooltips. Reemplaza al `title` nativo, cuyo recuadro dibuja el navegador y no
 * se puede estilizar.
 *
 * Uso: `data-tooltip="Texto"` en cualquier elemento (opcional `data-tooltip-side="right"`).
 * No hace falta envolver nada: un solo listener en el documento detecta el elemento bajo el
 * cursor. Los botones de solo ícono necesitan además `aria-label`, porque el tooltip es visual.
 */

type Side = 'top' | 'bottom' | 'left' | 'right';

/** Espera antes de mostrarse, para que no salte al cruzar la pantalla con el cursor. */
const SHOW_DELAY_MS = 400;
/** Tras cerrar uno, el siguiente sale sin espera (como el nativo al recorrer una barra). */
const WARM_WINDOW_MS = 300;
/** Separación entre el elemento y el tooltip, y margen mínimo con el borde de la ventana. */
const GAP = 8;
const MARGIN = 8;

const OPPOSITE: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

interface ActiveTooltip {
  /** Cambia en cada apertura: remonta el nodo para que cada tooltip haga su fundido. */
  id: number;
  el: HTMLElement;
  text: string;
  side: Side;
  /** Ruta en la que se abrió: al navegar deja de coincidir y el tooltip no se pinta. */
  pathname: string;
  /**
   * Abierto por hover (no por teclado). Si el elemento se mueve y deja de estar bajo el cursor
   * (p. ej. durante la animación del sidebar) el navegador no avisa con pointerout: se cierra
   * comparando con la última posición conocida del cursor.
   */
  byPointer: boolean;
}

function tooltipTarget(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const el = node.closest<HTMLElement>('[data-tooltip]');
  return el?.dataset.tooltip ? el : null;
}

function readSide(el: HTMLElement): Side {
  const side = el.dataset.tooltipSide;
  return side === 'bottom' || side === 'left' || side === 'right' ? side : 'top';
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

type Point = { x: number; y: number };

function isUnder(el: HTMLElement, p: Point | null): boolean {
  if (!p) return false;
  const r = el.getBoundingClientRect();
  return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
}

/** Coloca el tooltip del lado pedido; si no cabe y del contrario sí, lo voltea. */
function computePosition(el: HTMLElement, tip: HTMLElement, preferred: Side) {
  const r = el.getBoundingClientRect();
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const fits: Record<Side, boolean> = {
    top: r.top - GAP - h >= MARGIN,
    bottom: r.bottom + GAP + h <= vh - MARGIN,
    left: r.left - GAP - w >= MARGIN,
    right: r.right + GAP + w <= vw - MARGIN,
  };
  const side = fits[preferred] || !fits[OPPOSITE[preferred]] ? preferred : OPPOSITE[preferred];

  let x: number;
  let y: number;
  if (side === 'top' || side === 'bottom') {
    x = r.left + r.width / 2 - w / 2;
    y = side === 'top' ? r.top - GAP - h : r.bottom + GAP;
  } else {
    x = side === 'left' ? r.left - GAP - w : r.right + GAP;
    y = r.top + r.height / 2 - h / 2;
  }

  return { x: clamp(x, MARGIN, vw - w - MARGIN), y: clamp(y, MARGIN, vh - h - MARGIN) };
}

export function TooltipLayer() {
  const pathname = usePathname();
  const [active, setActive] = useState<ActiveTooltip | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  // Los listeners viven una sola vez; leen el estado vigente por refs.
  const activeRef = useRef<ActiveTooltip | null>(null);
  const pathnameRef = useRef(pathname);
  const pendingRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const lastHideRef = useRef(0);
  const openCountRef = useRef(0);
  const pointerRef = useRef<Point | null>(null);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    const cancelPending = () => {
      window.clearTimeout(timerRef.current);
      pendingRef.current = null;
    };

    const open = (el: HTMLElement, byPointer: boolean) => {
      cancelPending();
      if (byPointer && !isUnder(el, pointerRef.current)) return;
      openCountRef.current += 1;
      setActive({
        id: openCountRef.current,
        el,
        text: el.dataset.tooltip ?? '',
        side: readSide(el),
        pathname: pathnameRef.current,
        byPointer,
      });
    };

    const show = (el: HTMLElement, immediate: boolean, byPointer: boolean) => {
      if (el === activeRef.current?.el || el === pendingRef.current) return;
      cancelPending();
      if (immediate || performance.now() - lastHideRef.current < WARM_WINDOW_MS) {
        open(el, byPointer);
        return;
      }
      pendingRef.current = el;
      timerRef.current = window.setTimeout(() => open(el, byPointer), SHOW_DELAY_MS);
    };

    const hide = () => {
      cancelPending();
      if (activeRef.current) lastHideRef.current = performance.now();
      setActive(null);
    };

    const onPointerOver = (e: PointerEvent) => {
      // En táctil no hay hover: el toque dispara pointerover y dejaría el tooltip abierto.
      if (e.pointerType === 'touch') return;
      pointerRef.current = { x: e.clientX, y: e.clientY };
      const el = tooltipTarget(e.target);
      if (el) show(el, false, true);
    };

    const onPointerMove = (e: PointerEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY };
    };

    const onPointerOut = (e: PointerEvent) => {
      const el = tooltipTarget(e.target);
      if (!el || el.contains(e.relatedTarget as Node | null)) return;
      if (el === activeRef.current?.el || el === pendingRef.current) hide();
    };

    // Teclado: solo con :focus-visible, para que un clic no lo abra por la vía del foco.
    const onFocusIn = (e: FocusEvent) => {
      const el = tooltipTarget(e.target);
      if (el && e.target instanceof Element && e.target.matches(':focus-visible'))
        show(el, true, false);
    };

    const onFocusOut = (e: FocusEvent) => {
      const el = tooltipTarget(e.target);
      if (el && el === activeRef.current?.el) hide();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };

    document.addEventListener('pointerover', onPointerOver);
    document.addEventListener('pointerout', onPointerOut);
    document.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', hide, { capture: true, passive: true });
    window.addEventListener('resize', hide);

    return () => {
      cancelPending();
      document.removeEventListener('pointerover', onPointerOver);
      document.removeEventListener('pointerout', onPointerOut);
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, []);

  // Mientras está abierto sigue al elemento: se recoloca si se mueve, toma el texto nuevo si
  // cambia y se cierra si el elemento desaparece o, abierto por hover, ya no está bajo el cursor.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!active || !tip) return;

    // Este ciclo puede correr un cuadro más entre que se pide abrir otro tooltip y React lo
    // pinta: solo toca el estado si sigue siendo el suyo, o cerraría el recién abierto.
    const isCurrent = (cur: ActiveTooltip | null) => cur?.id === active.id;

    let frame = 0;
    const track = () => {
      const { el } = active;
      if (
        !el.isConnected ||
        !el.dataset.tooltip ||
        (active.byPointer && !isUnder(el, pointerRef.current))
      ) {
        setActive((cur) => (isCurrent(cur) ? null : cur));
        return;
      }
      const text = el.dataset.tooltip;
      if (text !== active.text) {
        setActive((cur) => (cur && isCurrent(cur) ? { ...cur, text } : cur));
        return;
      }
      const { x, y } = computePosition(el, tip, active.side);
      tip.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
      tip.dataset.shown = '';
      frame = requestAnimationFrame(track);
    };
    track();

    return () => cancelAnimationFrame(frame);
  }, [active]);

  if (!active || active.pathname !== pathname) return null;

  return createPortal(
    <div
      key={active.id}
      ref={tipRef}
      role="tooltip"
      className="pointer-events-none fixed left-0 top-0 z-[300] max-w-xs whitespace-pre-line break-words rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs leading-snug text-text-primary opacity-0 shadow-lg transition-opacity duration-150 data-[shown]:opacity-100"
    >
      {active.text}
    </div>,
    document.body,
  );
}

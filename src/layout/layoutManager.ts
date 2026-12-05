export const DESKTOP_CHAT_WIDTH = 340;
export const DESKTOP_INFO_WIDTH = 380;
export const DESKTOP_CHAT_TAB_WIDTH = 44;
export const PANEL_MARGIN_PX = 16;
export const MOBILE_BREAKPOINT_PX = 900;
export const AUTO_COLLAPSE_BREAKPOINT_PX = 1200;

export type LayoutMode = 'mobile' | 'compact-desktop' | 'wide-desktop';
export type MobileSheetSnap = 'peek' | 'half' | 'full';
export type MobileSheetTab = 'info' | 'chat';

export interface GlobeLayoutInput {
  viewportWidth: number;
  viewportHeight: number;
  hasSelectedCountry: boolean;
  chatCollapsed: boolean;
  mobileSnap: MobileSheetSnap;
  /** Optional live height during touch drag (in px) so camera tracks smoothly */
  mobileDragHeightPx?: number | null;
}

export interface GlobeLayoutMetrics {
  mode: LayoutMode;
  isMobile: boolean;
  leftOccupiedPx: number;
  rightOccupiedPx: number;
  bottomOccupiedPx: number;
  freeWidthPx: number;
  freeHeightPx: number;
  /** Camera setViewOffset X (positive shifts rendered globe left) */
  viewOffsetX: number;
  /** Camera setViewOffset Y (positive shifts rendered globe upward) */
  viewOffsetY: number;
}

export function getLayoutMode(viewportWidth: number): LayoutMode {
  if (viewportWidth < MOBILE_BREAKPOINT_PX) return 'mobile';
  if (viewportWidth < AUTO_COLLAPSE_BREAKPOINT_PX) return 'compact-desktop';
  return 'wide-desktop';
}

export function shouldAutoCollapseChat(viewportWidth: number): boolean {
  return viewportWidth >= MOBILE_BREAKPOINT_PX && viewportWidth < AUTO_COLLAPSE_BREAKPOINT_PX;
}

export function getMobileSheetHeightPx(snap: MobileSheetSnap, viewportHeight: number): number {
  const safeH = Math.max(320, viewportHeight);
  switch (snap) {
    case 'peek':
      return 96;
    case 'half':
      return Math.round(Math.min(460, Math.max(260, safeH * 0.46)));
    case 'full':
      return Math.round(Math.max(340, safeH * 0.84));
  }
}

/**
 * Computes occupied panel areas, free globe viewport dimensions, and the
 * Three.js PerspectiveCamera view offset needed to center the focused country
 * cleanly in the unobstructed gap between panels (desktop) or above the
 * bottom sheet (mobile).
 */
export function computeGlobeLayoutMetrics(input: GlobeLayoutInput): GlobeLayoutMetrics {
  const w = Math.max(320, input.viewportWidth);
  const h = Math.max(320, input.viewportHeight);
  const mode = getLayoutMode(w);
  const isMobile = mode === 'mobile';

  if (!input.hasSelectedCountry) {
    return {
      mode,
      isMobile,
      leftOccupiedPx: 0,
      rightOccupiedPx: 0,
      bottomOccupiedPx: 0,
      freeWidthPx: w,
      freeHeightPx: h,
      viewOffsetX: 0,
      viewOffsetY: 0,
    };
  }

  if (isMobile) {
    const rawSheetH =
      input.mobileDragHeightPx !== null && input.mobileDragHeightPx !== undefined
        ? input.mobileDragHeightPx
        : getMobileSheetHeightPx(input.mobileSnap, h);
    // Cap camera upward shift during full-sheet expansion so the pin stays in the upper band
    const effectiveSheetH = Math.min(rawSheetH, h * 0.62);
    const freeHeightPx = Math.max(220, h - rawSheetH);

    return {
      mode,
      isMobile: true,
      leftOccupiedPx: 0,
      rightOccupiedPx: 0,
      bottomOccupiedPx: rawSheetH,
      freeWidthPx: w,
      freeHeightPx,
      viewOffsetX: 0,
      viewOffsetY: effectiveSheetH * 0.5,
    };
  }

  const chatWidth = input.chatCollapsed ? DESKTOP_CHAT_TAB_WIDTH : DESKTOP_CHAT_WIDTH;
  const leftOccupiedPx = PANEL_MARGIN_PX + chatWidth;
  const rightOccupiedPx = PANEL_MARGIN_PX + DESKTOP_INFO_WIDTH;
  const freeWidthPx = Math.max(220, w - leftOccupiedPx - rightOccupiedPx);

  // Center of free horizontal band is W/2 + (leftOcc - rightOcc)/2;
  // PerspectiveCamera.setViewOffset shifts rendered image LEFT when offsetX > 0.
  const desiredShiftRightPx = (leftOccupiedPx - rightOccupiedPx) * 0.5;
  const viewOffsetX = -desiredShiftRightPx;

  return {
    mode,
    isMobile: false,
    leftOccupiedPx,
    rightOccupiedPx,
    bottomOccupiedPx: 0,
    freeWidthPx,
    freeHeightPx: h,
    viewOffsetX,
    viewOffsetY: 0,
  };
}

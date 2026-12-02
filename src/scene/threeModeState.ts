/**
 * Sync facade for 3D mode (the terminal's `three` easter egg).
 *
 * No three.js here: the shell and the terminal import this statically, and
 * the real implementation (threeMode.ts, plus three's math) only downloads
 * the first time someone types `three`.
 */

import { prefersReducedMotion } from '../utils/capabilities';

type ThreeModeModule = typeof import('./threeMode');

let mod: ThreeModeModule | null = null;
let active = false;
let busy: Promise<unknown> | null = null;
let currentRoute = 'home';

export type ToggleOutcome = 'entered' | 'exited' | 'unsupported' | 'failed';

export function isThreeModeActive(): boolean {
    return active;
}

/** Reduced-motion visitors asked for less movement; flying a page around is the opposite. */
export function threeModeSupported(): boolean {
    return !prefersReducedMotion();
}

/** Called by the exit paths inside threeMode.ts (esc, the HUD button). */
export function markExited(): void {
    active = false;
}

export async function toggleThreeMode(): Promise<ToggleOutcome> {
    if (busy) await busy;
    if (!active && !threeModeSupported()) return 'unsupported';
    const run = (async (): Promise<ToggleOutcome> => {
        try {
            mod ??= await import('./threeMode');
            if (active) {
                active = false;
                await mod.exitThreeMode();
                return 'exited';
            }
            active = true;
            mod.enterThreeMode(currentRoute);
            return 'entered';
        } catch (err) {
            active = false;
            console.error('3D mode failed:', err);
            return 'failed';
        }
    })();
    busy = run;
    try {
        return await run;
    } finally {
        if (busy === run) busy = null;
    }
}

/** The shell reports every route it mounts, so 3D mode can re-explode the new page. */
export function threeModeViewMounted(route: string): void {
    currentRoute = route;
    if (active) mod?.onViewMounted(route);
}

/** The shell is about to swap views: drop references to the old page's blocks. */
export function threeModeViewUnmounting(): void {
    if (active) mod?.onViewUnmounting();
}

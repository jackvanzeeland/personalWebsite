/**
 * Where each block of the page floats in 3D mode (the `three` easter egg).
 *
 * Pure and deterministic: block geometry in, CSS-space offsets out. Blocks
 * stay in their normal layout slot and get a transform on top, so a pose is
 * relative to where the block already sits (CSS axes: +y down, +z toward the
 * viewer, rotations in degrees, applied rotateX → rotateY → rotateZ).
 */

import { seededRandom } from './formationTypes';

export type BlockKind = 'app' | 'row' | 'timeline' | 'heading' | 'media' | 'panel' | 'other';

export interface BlockInfo {
    /** Center of the block in view-root CSS pixels (layout position, untransformed). */
    x: number;
    y: number;
    w: number;
    h: number;
    kind: BlockKind;
}

export interface Pose {
    tx: number;
    ty: number;
    tz: number;
    rx: number;
    ry: number;
    rz: number;
}

/** Opening camera move after the page explodes, relative to the flat view. */
export interface Shot {
    /** Orbit yaw around the look target, radians (positive swings the camera right). */
    yaw: number;
    /** Orbit pitch, radians (positive looks down from above). */
    pitch: number;
    /** Multiplier on the flat viewing distance. */
    pullBack: number;
}

export const IDENTITY: Pose = { tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 };

const DEFAULT_SHOT: Shot = { yaw: 0.38, pitch: 0.1, pullBack: 1.55 };

const SHOTS: Record<string, Shot> = {
    home: { yaw: 0.45, pitch: 0.08, pullBack: 1.5 },
    work: { yaw: -0.32, pitch: 0.14, pullBack: 1.7 },
    journey: { yaw: 0.3, pitch: 0.22, pullBack: 1.6 }
};

export function establishingShot(route: string): Shot {
    return SHOTS[route] ?? DEFAULT_SHOT;
}

const DEG = 180 / Math.PI;

/** Every block drifts off the page plane: headings forward, media back, the rest scattered. */
function explode(b: BlockInfo, i: number, cx: number, width: number, rand: () => number): Pose {
    const r = (): number => rand() * 2 - 1;
    const side = width > 0 ? (b.x - cx) / width : 0; // -0.5 … 0.5

    let tz: number;
    switch (b.kind) {
        case 'heading':
            tz = 170 + rand() * 120;
            break;
        case 'media':
            tz = -260 - rand() * 160;
            break;
        case 'panel':
            tz = 60 + r() * 120;
            break;
        default:
            tz = (i % 2 === 0 ? 1 : -1) * (80 + rand() * 200);
    }

    return {
        // Spread outward a little, then turn each block back toward the middle,
        // so the page bows into a shallow bowl facing the camera.
        tx: (b.x - cx) * 0.18 + r() * 30,
        ty: r() * 24,
        tz,
        rx: r() * 7,
        ry: -side * 34 + r() * 7,
        rz: r() * 2.5
    };
}

/** The app grid wraps onto a cylinder; the index rows ripple through depth like a ribbon. */
function projectsLayout(blocks: BlockInfo[], cx: number, width: number, rand: () => number): Pose[] {
    // Horizontal distance from center becomes arc length, so the grid keeps
    // its rows and columns and just curves around the viewer.
    const radius = Math.max(width * 0.6, 520);
    let rowIndex = 0;
    return blocks.map((b, i) => {
        if (b.kind === 'app') {
            const theta = (b.x - cx) / radius;
            return {
                tx: cx + Math.sin(theta) * radius - b.x,
                ty: 0,
                tz: 140 - (1 - Math.cos(theta)) * radius,
                rx: 0,
                ry: -theta * DEG,
                rz: 0
            };
        }
        if (b.kind === 'row') {
            const theta = Math.sin(rowIndex * 0.55) * 0.9;
            rowIndex++;
            const radius = 420;
            return {
                tx: Math.sin(theta) * radius,
                ty: 0,
                tz: (Math.cos(theta) - 1) * radius + 40,
                rx: 0,
                ry: theta * DEG,
                rz: 0
            };
        }
        return explode(b, i, cx, width, rand);
    });
}

/** The timeline becomes a road: each step further down the page is further away. */
function journeyLayout(blocks: BlockInfo[], cx: number, width: number, rand: () => number): Pose[] {
    const timeline = blocks.filter((b) => b.kind === 'timeline');
    const top = timeline.length ? Math.min(...timeline.map((b) => b.y - b.h / 2)) : 0;
    let step = 0;
    return blocks.map((b, i) => {
        if (b.kind !== 'timeline') return explode(b, i, cx, width, rand);
        const along = b.y - top;
        const isHeader = b.w > width * 0.6 && b.h < 120;
        const swing = isHeader ? 0 : step++ % 2 === 0 ? -1 : 1;
        return {
            tx: swing * Math.min(width * 0.26, 340),
            // Fold part of the vertical run back into depth so the path recedes.
            ty: -along * 0.3,
            tz: -along * 0.75 + (isHeader ? 60 : 0),
            rx: isHeader ? -12 : 0,
            ry: swing * -22,
            rz: 0
        };
    });
}

function hashRoute(route: string): number {
    let h = 2166136261;
    for (let i = 0; i < route.length; i++) {
        h ^= route.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

/** One pose per block (same order), for the given route and view-root width. */
export function layoutBlocks(route: string, blocks: BlockInfo[], width: number): Pose[] {
    const rand = seededRandom(hashRoute(route) ^ blocks.length);
    const cx = width / 2;
    if (route === 'work') return projectsLayout(blocks, cx, width, rand);
    if (route === 'journey') return journeyLayout(blocks, cx, width, rand);
    return blocks.map((b, i) => explode(b, i, cx, width, rand));
}

export function lerpPose(a: Pose, b: Pose, t: number): Pose {
    return {
        tx: a.tx + (b.tx - a.tx) * t,
        ty: a.ty + (b.ty - a.ty) * t,
        tz: a.tz + (b.tz - a.tz) * t,
        rx: a.rx + (b.rx - a.rx) * t,
        ry: a.ry + (b.ry - a.ry) * t,
        rz: a.rz + (b.rz - a.rz) * t
    };
}

export function poseToCss(p: Pose): string {
    const n = (v: number): string => (Math.abs(v) < 1e-4 ? '0' : v.toFixed(2));
    return `translate3d(${n(p.tx)}px, ${n(p.ty)}px, ${n(p.tz)}px) rotateX(${n(p.rx)}deg) rotateY(${n(p.ry)}deg) rotateZ(${n(p.rz)}deg)`;
}

export function easeInOutCubic(t: number): number {
    const x = Math.min(Math.max(t, 0), 1);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

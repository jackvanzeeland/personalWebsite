import { describe, it, expect } from 'vitest';
import {
    IDENTITY,
    easeInOutCubic,
    establishingShot,
    layoutBlocks,
    lerpPose,
    poseToCss,
    type BlockInfo
} from '../src/scene/threeLayouts';

const block = (over: Partial<BlockInfo> = {}): BlockInfo => ({ x: 600, y: 300, w: 400, h: 120, kind: 'other', ...over });

const finite = (p: object) => Object.values(p).every((v) => Number.isFinite(v));

describe('3D mode layouts', () => {
    it('returns one finite pose per block, for every route', () => {
        const blocks = [
            block({ kind: 'heading' }),
            block({ kind: 'media', y: 700 }),
            block({ kind: 'app', x: 300 }),
            block({ kind: 'app', x: 900 }),
            block({ kind: 'row', y: 900 }),
            block({ kind: 'timeline', y: 1200 }),
            block({ kind: 'panel', y: 1500 })
        ];
        for (const route of ['home', 'work', 'journey', 'beyond', 'contact', 'workDetail', 'notFound']) {
            const poses = layoutBlocks(route, blocks, 1200);
            expect(poses, route).toHaveLength(blocks.length);
            poses.forEach((p) => expect(finite(p), route).toBe(true));
        }
    });

    it('is deterministic', () => {
        const blocks = [block(), block({ y: 500 }), block({ kind: 'heading' })];
        expect(layoutBlocks('home', blocks, 1200)).toEqual(layoutBlocks('home', blocks, 1200));
    });

    it('handles an empty page', () => {
        expect(layoutBlocks('home', [], 1200)).toEqual([]);
        expect(layoutBlocks('work', [], 1200)).toEqual([]);
        expect(layoutBlocks('journey', [], 1200)).toEqual([]);
    });

    it('pulls headings toward the viewer and pushes media back', () => {
        const [heading, media] = layoutBlocks('home', [block({ kind: 'heading' }), block({ kind: 'media' })], 1200);
        expect(heading.tz).toBeGreaterThan(0);
        expect(media.tz).toBeLessThan(0);
    });

    it('turns side blocks back toward the middle', () => {
        const [left, right] = layoutBlocks('beyond', [block({ x: 100, kind: 'panel' }), block({ x: 1100, kind: 'panel' })], 1200);
        expect(left.ry).toBeGreaterThan(0);
        expect(right.ry).toBeLessThan(0);
    });

    it('fans project apps symmetrically on an arc', () => {
        const apps = [300, 600, 900].map((x) => block({ kind: 'app', x }));
        const [a, mid, b] = layoutBlocks('work', apps, 1200);
        expect(mid.ry).toBeCloseTo(0);
        expect(a.ry).toBeCloseTo(-b.ry);
        expect(a.tz).toBeLessThan(mid.tz);
    });

    it('sends the journey timeline further away the further down it goes', () => {
        const steps = [1000, 1400, 1800].map((y) => block({ kind: 'timeline', y }));
        const poses = layoutBlocks('journey', steps, 1200);
        expect(poses[1].tz).toBeLessThan(poses[0].tz);
        expect(poses[2].tz).toBeLessThan(poses[1].tz);
    });

    it('gives every route an establishing shot', () => {
        for (const route of ['home', 'work', 'journey', 'anything']) {
            const shot = establishingShot(route);
            expect(shot.pullBack).toBeGreaterThan(1);
        }
    });
});

describe('3D mode pose helpers', () => {
    it('lerps between poses', () => {
        const to = { tx: 10, ty: 20, tz: 30, rx: 40, ry: 50, rz: 60 };
        expect(lerpPose(IDENTITY, to, 0)).toEqual(IDENTITY);
        expect(lerpPose(IDENTITY, to, 1)).toEqual(to);
        expect(lerpPose(IDENTITY, to, 0.5).tz).toBe(15);
    });

    it('writes CSS without scientific notation', () => {
        const css = poseToCss({ tx: 1e-9, ty: -12.345, tz: 300, rx: 0, ry: -20, rz: 0.5 });
        expect(css).toBe('translate3d(0px, -12.35px, 300.00px) rotateX(0deg) rotateY(-20.00deg) rotateZ(0.50deg)');
        expect(css).not.toMatch(/e-/);
    });

    it('eases from 0 to 1 and clamps', () => {
        expect(easeInOutCubic(-1)).toBe(0);
        expect(easeInOutCubic(0)).toBe(0);
        expect(easeInOutCubic(0.5)).toBe(0.5);
        expect(easeInOutCubic(1)).toBe(1);
        expect(easeInOutCubic(2)).toBe(1);
    });
});

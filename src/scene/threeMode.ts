/**
 * 3D mode: the terminal's `three` easter egg.
 *
 * The live page becomes a space you can fly through, with no second copy of
 * any page. The real #view-root is moved under a CSS 3D camera (the same
 * matrix math as three's CSS3DRenderer) and its blocks get 3D transforms *in
 * place*, so every style, link, form and the terminal keep working. The
 * particle field follows the same camera, so it surrounds the floating page.
 *
 * Coordinates: a view-root CSS point (x, y) sits at world (x, -y, 0); world
 * is three's y-up space, and the flat starting camera reproduces the page
 * pixel for pixel, so entering and leaving are seamless.
 */

import { Euler, MathUtils, PerspectiveCamera, Spherical, Vector3 } from 'three';
import { setSceneCameraDriver } from './stage';
import { markExited } from './threeModeState';
import {
    IDENTITY,
    easeInOutCubic,
    establishingShot,
    layoutBlocks,
    lerpPose,
    poseToCss,
    type BlockInfo,
    type BlockKind,
    type Pose
} from './threeLayouts';
import '../styles/redesign/three-mode.css';

const FOV = 55;
/** The particle camera's resting distance in SceneDirector. */
const PARTICLE_CAMERA_Z = 55;
const ENTER_MS = 1700;
const STAGGER_MS = 650;
const EXIT_MS = 1100;
const FLY_MS = 950;
const MAX_BLOCKS = 160;
const MIN_DISTANCE = 140;
const MAX_DISTANCE = 12000;
const DRAG_THRESHOLD = 5;
const DOUBLE_TAP_MS = 350;
const FLY_SPEED = 900; // px per second

/** Elements that float as one piece instead of being split into their children. */
const ATOMIC = [
    'a', 'button', 'input', 'textarea', 'select', 'label', 'img', 'picture', 'video', 'iframe', 'canvas',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'pre', 'blockquote', 'table', 'details', 'figure', 'form',
    '[data-reveal]', '.panel', '.home-term', '.home-avatar', '.home-odo', '.section-head', '.year-header',
    '.timeline-event-card', '.work-filters'
].join(',');

const FORM_FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

interface Block {
    el: HTMLElement;
    info: BlockInfo;
    savedTransform: string;
    from: Pose;
    to: Pose;
    current: Pose;
    bobFrom: number;
    bobTo: number;
    delay: number;
    phase: number;
}

interface Tween {
    start: number;
    duration: number;
}

interface CameraTween extends Tween {
    fromPos: Vector3;
    fromTarget: Vector3;
    toPos: Vector3;
    toTarget: Vector3;
}

interface ParticleMap {
    anchor: Vector3;
    k: number;
}

interface Session {
    viewRoot: HTMLElement;
    viewport: HTMLDivElement;
    cameraEl: HTMLDivElement;
    hud: HTMLDivElement;
    restoreParent: Node;
    restoreNext: Node | null;
    /** view-root's document offset when we entered, for landing the scroll on exit. */
    rootDocTop: number;
    rootLeft: number;
    width: number;
    height: number;
    route: string;
    camera: PerspectiveCamera;
    target: Vector3;
    blocks: Block[];
    chain: HTMLElement[];
    unstuck: { el: HTMLElement; position: string }[];
    blockTween: Tween | null;
    camTween: CameraTween | null;
    particleFrom: ParticleMap;
    particleTo: ParticleMap;
    particleTween: Tween;
    keys: Set<string>;
    velocity: Vector3;
    lastFrame: number;
    raf: number;
    cleanup: (() => void)[];
    exiting: boolean;
    finishExit: (() => void) | null;
}

let session: Session | null = null;

// ── geometry ────────────────────────────────────────────────────────────

/** Camera distance at which one CSS pixel on the z=0 plane is one screen pixel. */
function flatDistance(height: number): number {
    return height / 2 / Math.tan(MathUtils.degToRad(FOV / 2));
}

function flatCamera(cx: number, cy: number, height: number): { pos: Vector3; target: Vector3 } {
    return {
        pos: new Vector3(cx, -cy, flatDistance(height)),
        target: new Vector3(cx, -cy, 0)
    };
}

const fmt = (v: number): string => (Math.abs(v) < 1e-10 ? '0' : String(v));

function render(s: Session): void {
    const { camera, width, height } = s;
    camera.lookAt(s.target);
    camera.updateMatrixWorld();
    const f = camera.projectionMatrix.elements[5] * (height / 2);
    const e = camera.matrixWorldInverse.elements;
    // S·V⁻¹·S with S = diag(1,-1,1,1): CSS y points down, world y points up.
    const m = [e[0], -e[1], e[2], e[3], -e[4], e[5], -e[6], -e[7], e[8], -e[9], e[10], e[11], e[12], -e[13], e[14], e[15]];
    s.viewport.style.perspective = `${f}px`;
    s.cameraEl.style.transform = `translateZ(${f}px) matrix3d(${m.map(fmt).join(',')}) translate(${width / 2}px, ${height / 2}px)`;
}

/** Offset of el inside root in layout pixels (transforms ignored), or null if it isn't laid out under root. */
function offsetIn(el: HTMLElement, root: HTMLElement): { x: number; y: number } | null {
    let x = 0;
    let y = 0;
    let node: HTMLElement | null = el;
    while (node && node !== root) {
        x += node.offsetLeft;
        y += node.offsetTop;
        const parent = node.offsetParent as HTMLElement | null;
        if (parent && parent !== root) {
            x += parent.clientLeft;
            y += parent.clientTop;
        }
        node = parent;
    }
    return node === root ? { x, y } : null;
}

// ── harvesting blocks ───────────────────────────────────────────────────

function hasBox(cs: CSSStyleDeclaration): boolean {
    const bg = cs.backgroundColor;
    const hasBg = !!bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(bg);
    const sides = ['Top', 'Right', 'Bottom', 'Left'] as const;
    const border = sides.some(
        (side) => parseFloat(cs[`border${side}Width`]) > 0 && cs[`border${side}Style`] !== 'none'
    );
    return hasBg || border || (cs.backgroundImage && cs.backgroundImage !== 'none') || (cs.boxShadow && cs.boxShadow !== 'none')
        ? true
        : false;
}

function hasOwnText(el: HTMLElement): boolean {
    for (const node of el.childNodes) {
        if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) return true;
    }
    return false;
}

function kindOf(el: HTMLElement, cs: CSSStyleDeclaration): BlockKind {
    if (el.matches('.work-app')) return 'app';
    if (el.matches('.work-row')) return 'row';
    if (el.closest('.journey-timeline') && !el.matches('.section-head')) return 'timeline';
    if (el.matches('h1, h2, h3, h4, h5, h6, .eyebrow, .section-head')) return 'heading';
    if (el.matches('img, picture, video, iframe, canvas, figure, .home-avatar, .photo-gallery')) return 'media';
    if (el.matches('.panel, .home-term') || hasBox(cs)) return 'panel';
    return 'other';
}

function pickBlocks(s: Session): { el: HTMLElement; kind: BlockKind }[] {
    const out: { el: HTMLElement; kind: BlockKind }[] = [];
    const maxBoxHeight = s.height * 1.1;
    const visit = (parent: Element, depth: number): void => {
        for (const child of Array.from(parent.children)) {
            if (out.length >= MAX_BLOCKS) return;
            if (!(child instanceof HTMLElement)) continue;
            const cs = getComputedStyle(child);
            if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') continue;
            if (cs.position === 'sticky') {
                // Sticky offsets would fight the camera; let it sit in its normal slot.
                s.unstuck.push({ el: child, position: child.style.position });
                child.style.position = 'static';
            }
            if (child.offsetWidth < 4 || child.offsetHeight < 4) {
                if (cs.display === 'contents') visit(child, depth + 1);
                continue;
            }
            const atomic =
                child.matches(ATOMIC) ||
                child.childElementCount === 0 ||
                hasOwnText(child) ||
                depth >= 8 ||
                (hasBox(cs) && child.offsetHeight < maxBoxHeight);
            if (atomic) out.push({ el: child, kind: kindOf(child, cs) });
            else visit(child, depth + 1);
        }
    };
    visit(s.viewRoot, 0);
    return out;
}

/**
 * Re-inserting a subtree resets every scroll position inside it, which would
 * scroll the terminal's prompt out of sight (and any other inner pane back to
 * the top). Remember them across the move.
 */
function moveKeepingScroll(root: HTMLElement, move: () => void): void {
    const saved: [HTMLElement, number, number][] = [];
    root.querySelectorAll<HTMLElement>('*').forEach((el) => {
        if (el.scrollTop || el.scrollLeft) saved.push([el, el.scrollTop, el.scrollLeft]);
    });
    move();
    for (const [el, top, left] of saved) {
        el.scrollTop = top;
        el.scrollLeft = left;
    }
}

function releaseBlocks(s: Session): void {
    for (const b of s.blocks) {
        b.el.classList.remove('three-block');
        b.el.style.transform = b.savedTransform;
    }
    for (const el of s.chain) el.classList.remove('three-chain');
    for (const { el, position } of s.unstuck) el.style.position = position;
    s.blocks = [];
    s.chain = [];
    s.unstuck = [];
}

/** Pick the page's blocks, lay them out for the route, and start them moving (or snap them there). */
function harvest(s: Session, animate: boolean, now: number, focus: Vector3 = s.target): void {
    releaseBlocks(s);
    const root = s.viewRoot;
    root.querySelectorAll('[data-reveal]').forEach((el) => el.classList.add('in'));
    root.querySelectorAll<HTMLImageElement>('img[loading="lazy"]').forEach((img) => {
        img.loading = 'eager';
    });

    const picked = pickBlocks(s);
    const chain = new Set<HTMLElement>();
    const blocks: Block[] = [];
    // Ripple outward from what the camera is looking at.
    const focusX = focus.x;
    const focusY = -focus.y;

    for (const { el, kind } of picked) {
        const at = offsetIn(el, root);
        if (!at) continue;
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        const info: BlockInfo = { x: at.x + w / 2, y: at.y + h / 2, w, h, kind };
        for (let p = el.parentElement; p && p !== root; p = p.parentElement) chain.add(p);
        const dist = Math.hypot(info.x - focusX, info.y - focusY) / Math.max(s.height, 1);
        blocks.push({
            el,
            info,
            savedTransform: el.style.transform,
            from: IDENTITY,
            to: IDENTITY,
            current: IDENTITY,
            bobFrom: 0,
            bobTo: 1,
            delay: Math.min(dist, 1.2) * STAGGER_MS,
            phase: blocks.length * 1.7
        });
    }

    const poses = layoutBlocks(s.route, blocks.map((b) => b.info), root.offsetWidth);
    blocks.forEach((b, i) => {
        b.to = poses[i];
        if (!animate) {
            b.from = b.to;
            b.current = b.to;
            b.bobFrom = 1;
        }
        b.el.classList.add('three-block');
    });
    for (const el of chain) el.classList.add('three-chain');

    s.blocks = blocks;
    s.chain = [...chain];
    s.blockTween = animate ? { start: now, duration: ENTER_MS } : null;
    applyBlocks(s, now);
}

function applyBlocks(s: Session, now: number): void {
    const tween = s.blockTween;
    const time = now / 1000;
    let done = true;
    for (const b of s.blocks) {
        let t = 1;
        if (tween) {
            t = easeInOutCubic((now - tween.start - b.delay) / tween.duration);
            if (now - tween.start - b.delay < tween.duration) done = false;
        }
        b.current = lerpPose(b.from, b.to, t);
        const bob = (b.bobFrom + (b.bobTo - b.bobFrom) * t) * Math.sin(time * 0.7 + b.phase) * 5;
        b.el.style.transform = poseToCss(bob ? { ...b.current, ty: b.current.ty + bob } : b.current);
    }
    if (tween && done) s.blockTween = null;
}

// ── camera & particles ──────────────────────────────────────────────────

function flyTo(s: Session, pos: Vector3, target: Vector3, now: number, duration = FLY_MS): void {
    s.camTween = {
        start: now,
        duration,
        fromPos: s.camera.position.clone(),
        fromTarget: s.target.clone(),
        toPos: pos.clone(),
        toTarget: target.clone()
    };
}

function shotFor(s: Session, target: Vector3): Vector3 {
    const shot = establishingShot(s.route);
    const offset = new Vector3(0, 0, flatDistance(s.height) * shot.pullBack)
        .applyAxisAngle(new Vector3(1, 0, 0), -shot.pitch)
        .applyAxisAngle(new Vector3(0, 1, 0), shot.yaw);
    return target.clone().add(offset);
}

/** Particles live in a much smaller world: scale page space down so the field wraps the whole page. */
function pageParticleMap(s: Session): ParticleMap {
    const pageH = Math.max(s.viewRoot.offsetHeight, s.height);
    return {
        anchor: new Vector3(s.viewRoot.offsetWidth / 2, -pageH / 2, 0),
        k: MathUtils.clamp(60 / pageH, 0.012, PARTICLE_CAMERA_Z / flatDistance(s.height))
    };
}

/** The mapping that puts the flat camera looking at `target` exactly where the particle camera rests. */
function restingParticleMap(s: Session, target: Vector3): ParticleMap {
    return { anchor: target.clone(), k: PARTICLE_CAMERA_Z / flatDistance(s.height) };
}

function retargetParticles(s: Session, to: ParticleMap, now: number, duration: number): void {
    s.particleFrom = currentParticleMap(s, now);
    s.particleTo = to;
    s.particleTween = { start: now, duration };
}

function currentParticleMap(s: Session, now: number): ParticleMap {
    const t = easeInOutCubic((now - s.particleTween.start) / Math.max(s.particleTween.duration, 1));
    return {
        anchor: s.particleFrom.anchor.clone().lerp(s.particleTo.anchor, t),
        k: s.particleFrom.k + (s.particleTo.k - s.particleFrom.k) * t
    };
}

function driveParticles(camera: PerspectiveCamera): void {
    const s = session;
    if (!s) return;
    const { anchor, k } = currentParticleMap(s, performance.now());
    camera.position.copy(s.camera.position).sub(anchor).multiplyScalar(k);
    camera.quaternion.copy(s.camera.quaternion);
}

// ── frame loop ──────────────────────────────────────────────────────────

const forward = new Vector3();
const right = new Vector3();
const up = new Vector3();
const move = new Vector3();

function cameraAxes(s: Session): void {
    s.camera.getWorldDirection(forward);
    right.crossVectors(forward, s.camera.up).normalize();
    up.crossVectors(right, forward).normalize();
}

function frame(now: number): void {
    const s = session;
    if (!s) return;
    s.raf = requestAnimationFrame(frame);
    const dt = Math.min((now - (s.lastFrame || now)) / 1000, 0.05);
    s.lastFrame = now;

    // Keyboard flight
    if (s.keys.size && !s.exiting) {
        cameraAxes(s);
        move.set(0, 0, 0);
        const k = s.keys;
        if (k.has('w') || k.has('arrowup')) move.add(forward);
        if (k.has('s') || k.has('arrowdown')) move.sub(forward);
        if (k.has('d') || k.has('arrowright')) move.add(right);
        if (k.has('a') || k.has('arrowleft')) move.sub(right);
        if (k.has('e')) move.add(up);
        if (k.has('q')) move.sub(up);
        if (move.lengthSq() > 0) {
            s.camTween = null;
            move.normalize().multiplyScalar(FLY_SPEED * (k.has('shift') ? 2.5 : 1));
            s.velocity.lerp(move, 0.18);
        }
    } else {
        s.velocity.multiplyScalar(0.86);
    }
    if (s.velocity.lengthSq() > 1) {
        move.copy(s.velocity).multiplyScalar(dt);
        s.camera.position.add(move);
        s.target.add(move);
    }

    const tween = s.camTween;
    if (tween) {
        const t = easeInOutCubic((now - tween.start) / tween.duration);
        s.camera.position.lerpVectors(tween.fromPos, tween.toPos, t);
        s.target.lerpVectors(tween.fromTarget, tween.toTarget, t);
        if (t >= 1) s.camTween = null;
    }

    applyBlocks(s, now);
    render(s);
}

// ── input ───────────────────────────────────────────────────────────────

function orbit(s: Session, dx: number, dy: number): void {
    const offset = s.camera.position.clone().sub(s.target);
    const sph = new Spherical().setFromVector3(offset);
    const speed = Math.PI / s.height * 0.55;
    sph.theta -= dx * speed;
    sph.phi = MathUtils.clamp(sph.phi - dy * speed, 0.12, Math.PI - 0.12);
    s.camera.position.copy(s.target).add(new Vector3().setFromSpherical(sph));
}

function pan(s: Session, dx: number, dy: number): void {
    cameraAxes(s);
    const distance = s.camera.position.distanceTo(s.target);
    const scale = distance / flatDistance(s.height);
    move.copy(right).multiplyScalar(-dx * scale).addScaledVector(up, dy * scale);
    s.camera.position.add(move);
    s.target.add(move);
}

function dolly(s: Session, factor: number): void {
    const offset = s.camera.position.clone().sub(s.target);
    const distance = offset.length();
    let next = distance * factor;
    if (next < MIN_DISTANCE) {
        // Dolly through: keep moving forward by dragging the target along.
        const push = offset.clone().normalize().multiplyScalar(-(MIN_DISTANCE - next));
        s.target.add(push);
        next = MIN_DISTANCE;
    }
    next = Math.min(next, MAX_DISTANCE);
    s.camera.position.copy(s.target).add(offset.setLength(next));
}

function focusBlock(s: Session, el: HTMLElement, now: number): void {
    const block = s.blocks.find((b) => b.el === el || b.el.contains(el));
    if (!block) return;
    const { info, current } = block;
    const center = new Vector3(info.x + current.tx, -(info.y + current.ty), current.tz);
    const normal = new Vector3(0, 0, 1).applyEuler(
        new Euler(MathUtils.degToRad(-current.rx), MathUtils.degToRad(current.ry), MathUtils.degToRad(-current.rz), 'XYZ')
    );
    const tanHalf = Math.tan(MathUtils.degToRad(FOV / 2));
    const fit = Math.max(info.h / (2 * tanHalf), info.w / (2 * tanHalf * s.camera.aspect)) * 1.2;
    flyTo(s, center.clone().addScaledVector(normal, Math.max(fit, MIN_DISTANCE * 2)), center, now);
}

function resetView(s: Session, now: number): void {
    flyTo(s, shotFor(s, s.target), s.target, now, FLY_MS);
}

/** Scrollable inner panes (the terminal output, a long list) keep their own wheel. */
function scrollsItself(target: EventTarget | null, deltaY: number, stop: Element): boolean {
    for (let el = target instanceof Element ? target : null; el && el !== stop; el = el.parentElement) {
        if (el.scrollHeight <= el.clientHeight) continue;
        const oy = getComputedStyle(el).overflowY;
        if (oy !== 'auto' && oy !== 'scroll') continue;
        if (deltaY < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
    }
    return false;
}

function wireInput(s: Session): void {
    const on = <K extends keyof WindowEventMap>(
        target: Window | HTMLElement,
        type: K,
        fn: (e: WindowEventMap[K]) => void,
        opts?: AddEventListenerOptions
    ): void => {
        target.addEventListener(type, fn as EventListener, opts);
        s.cleanup.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };

    const pointers = new Map<number, { x: number; y: number }>();
    let mode: 'orbit' | 'pan' | null = null;
    let moved = false;
    let downAt = { x: 0, y: 0 };
    let pinch: { dist: number; midX: number; midY: number } | null = null;
    let lastTap = { time: 0, x: 0, y: 0 };

    const pinchState = (): { dist: number; midX: number; midY: number } => {
        const [a, b] = [...pointers.values()];
        return { dist: Math.hypot(a.x - b.x, a.y - b.y), midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2 };
    };

    on(s.viewport, 'pointerdown', (e) => {
        if (s.exiting) return;
        if ((e.target as Element).closest?.(FORM_FIELD)) return;
        // Mouse: stop text selection from hijacking drags (clicks still fire).
        if (e.pointerType === 'mouse') e.preventDefault();
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.size === 1) {
            mode = e.button === 1 || e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
            moved = false;
            downAt = { x: e.clientX, y: e.clientY };
        } else if (pointers.size === 2) {
            mode = null;
            moved = true;
            pinch = pinchState();
        }
    });

    on(window, 'pointermove', (e) => {
        const prev = pointers.get(e.pointerId);
        if (!prev) return;
        const dx = e.clientX - prev.x;
        const dy = e.clientY - prev.y;
        prev.x = e.clientX;
        prev.y = e.clientY;

        if (pointers.size >= 2 && pinch) {
            const next = pinchState();
            if (next.dist > 0) dolly(s, pinch.dist / next.dist);
            pan(s, next.midX - pinch.midX, next.midY - pinch.midY);
            pinch = next;
            s.camTween = null;
            return;
        }
        if (!mode) return;
        if (!moved && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < DRAG_THRESHOLD) return;
        if (!moved) {
            moved = true;
            document.documentElement.classList.add('three-dragging');
            window.getSelection?.()?.removeAllRanges();
        }
        s.camTween = null;
        if (mode === 'orbit') orbit(s, dx, dy);
        else pan(s, dx, dy);
    });

    const release = (e: PointerEvent): void => {
        if (!pointers.delete(e.pointerId)) return;
        if (pointers.size < 2) pinch = null;
        if (pointers.size > 0) return;
        document.documentElement.classList.remove('three-dragging');
        if (moved) {
            // The drag ended over a link or button: don't let it count as a click.
            const swallow = (c: Event): void => {
                c.preventDefault();
                c.stopPropagation();
            };
            window.addEventListener('click', swallow, { capture: true, once: true });
            setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
        } else if (e.type === 'pointerup') {
            const now = performance.now();
            const near = Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 24;
            if (now - lastTap.time < DOUBLE_TAP_MS && near) {
                window.getSelection?.()?.removeAllRanges();
                focusBlock(s, e.target as HTMLElement, now);
                lastTap = { time: 0, x: 0, y: 0 };
            } else {
                lastTap = { time: now, x: e.clientX, y: e.clientY };
            }
        }
        mode = null;
        moved = false;
    };
    on(window, 'pointerup', release);
    on(window, 'pointercancel', release);

    on(s.viewport, 'contextmenu', (e) => e.preventDefault());
    on(s.viewport, 'dragstart', (e) => e.preventDefault());

    on(
        s.viewport,
        'wheel',
        (e) => {
            if (s.exiting) return;
            if (!e.ctrlKey && scrollsItself(e.target, e.deltaY, s.viewport)) return;
            e.preventDefault();
            const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? s.height : 1;
            s.camTween = null;
            dolly(s, Math.exp(e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0012)));
            if (e.deltaX) pan(s, -e.deltaX * unit * 0.6, 0);
        },
        { passive: false }
    );

    const flightKeys = new Set(['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift']);
    on(window, 'keydown', (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            leave();
            return;
        }
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if ((e.target as Element).closest?.(FORM_FIELD)) return;
        const key = e.key.toLowerCase();
        if (key === 'r') {
            resetView(s, performance.now());
            return;
        }
        if (!flightKeys.has(key)) return;
        e.preventDefault();
        s.keys.add(key);
    });
    on(window, 'keyup', (e) => s.keys.delete(e.key.toLowerCase()));
    on(window, 'blur', () => s.keys.clear());

    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    on(window, 'resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            if (session !== s || s.exiting) return;
            s.width = window.innerWidth;
            s.height = window.innerHeight;
            s.cameraEl.style.width = `${s.width}px`;
            s.cameraEl.style.height = `${s.height}px`;
            s.viewRoot.style.width = `${document.documentElement.clientWidth}px`;
            s.camera.aspect = s.width / s.height;
            s.camera.updateProjectionMatrix();
            harvest(s, false, performance.now());
        }, 200);
    });
    s.cleanup.push(() => clearTimeout(resizeTimer));
}

function buildHud(): HTMLDivElement {
    const touch = window.matchMedia('(pointer: coarse)').matches;
    const hud = document.createElement('div');
    hud.className = 'three-hud';
    hud.setAttribute('role', 'region');
    hud.setAttribute('aria-label', 'Antigravity mode');

    const title = document.createElement('span');
    title.className = 'three-hud-title';
    title.textContent = 'ZERO-G';
    const hint = document.createElement('span');
    hint.className = 'three-hud-hint';
    hint.setAttribute('aria-live', 'polite');
    hint.textContent = touch
        ? 'drag to orbit · pinch to zoom · two fingers to pan · double-tap to focus'
        : 'drag to orbit · WASD to fly · scroll to zoom · double-click to focus · R to reset · esc to land';

    const button = (label: string, act: string): HTMLButtonElement => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'three-hud-btn';
        b.dataset.act = act;
        b.textContent = label;
        return b;
    };
    hud.append(title, hint, button('reset', 'reset'), button('land ✕', 'exit'));
    hud.addEventListener('click', (e) => {
        const act = (e.target as Element).closest?.<HTMLElement>('[data-act]')?.dataset.act;
        if (act === 'exit') leave();
        else if (act === 'reset' && session) resetView(session, performance.now());
    });
    return hud;
}

/** Esc / the HUD button: leave and tell the facade. */
function leave(): void {
    markExited();
    void exitThreeMode();
}

// ── public API (called through threeModeState.ts) ───────────────────────

export function enterThreeMode(route: string): void {
    if (session) {
        if (!session.exiting) return;
        teardown(session); // re-entering mid-exit: finish leaving instantly first
    }
    const viewRoot = document.getElementById('view-root');
    if (!viewRoot?.parentNode) return;

    const html = document.documentElement;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const rect = viewRoot.getBoundingClientRect();
    const pageWidth = viewRoot.offsetWidth;

    const viewport = document.createElement('div');
    viewport.className = 'three-viewport';
    const cameraEl = document.createElement('div');
    cameraEl.className = 'three-camera';
    cameraEl.style.width = `${width}px`;
    cameraEl.style.height = `${height}px`;
    viewport.appendChild(cameraEl);

    const camera = new PerspectiveCamera(FOV, width / height, 1, 50000);
    const start = flatCamera(width / 2 - rect.left, height / 2 - rect.top, height);
    camera.position.copy(start.pos);

    const now = performance.now();
    const resting = { anchor: start.target.clone(), k: PARTICLE_CAMERA_Z / flatDistance(height) };
    const s: Session = {
        viewRoot,
        viewport,
        cameraEl,
        hud: buildHud(),
        restoreParent: viewRoot.parentNode,
        restoreNext: viewRoot.nextSibling,
        rootDocTop: rect.top + window.scrollY,
        rootLeft: rect.left,
        width,
        height,
        route,
        camera,
        target: start.target,
        blocks: [],
        chain: [],
        unstuck: [],
        blockTween: null,
        camTween: null,
        particleFrom: resting,
        particleTo: resting,
        particleTween: { start: now, duration: 0 },
        keys: new Set(),
        velocity: new Vector3(),
        lastFrame: 0,
        raf: 0,
        cleanup: [],
        exiting: false,
        finishExit: null
    };
    session = s;

    // Swap the page into the camera without a visible jump: same width, same
    // pixels under the same screen point.
    viewRoot.style.width = `${pageWidth}px`;
    html.classList.add('three-on');
    // Attach the camera first: scroll positions only survive a move into a
    // subtree that's already in the document.
    document.body.append(viewport, s.hud);
    moveKeepingScroll(viewRoot, () => cameraEl.appendChild(viewRoot));
    render(s);

    if (document.activeElement instanceof HTMLElement && document.activeElement.matches(FORM_FIELD)) {
        document.activeElement.blur(); // so WASD flies instead of typing
    }

    harvest(s, true, now);
    flyTo(s, shotFor(s, s.target), s.target, now, ENTER_MS + STAGGER_MS * 0.5);
    retargetParticles(s, pageParticleMap(s), now, ENTER_MS + STAGGER_MS);
    setSceneCameraDriver(driveParticles);
    wireInput(s);
    s.raf = requestAnimationFrame(frame);
}

export function exitThreeMode(): Promise<void> {
    const s = session;
    if (!s) return Promise.resolve();
    if (s.exiting) return new Promise((resolve) => {
        const prev = s.finishExit;
        s.finishExit = () => {
            prev?.();
            resolve();
        };
    });
    s.exiting = true;
    s.keys.clear();
    s.velocity.set(0, 0, 0);

    // Land on whatever part of the page the camera was looking at.
    const pageH = s.viewRoot.offsetHeight;
    const cx = s.width / 2 - s.rootLeft;
    const minY = s.height / 2 - s.rootDocTop;
    const cy = MathUtils.clamp(-s.target.y, minY, Math.max(minY, pageH - s.height / 2));
    const flat = flatCamera(cx, cy, s.height);

    const now = performance.now();
    flyTo(s, flat.pos, flat.target, now, EXIT_MS);
    retargetParticles(s, restingParticleMap(s, flat.target), now, EXIT_MS);
    for (const b of s.blocks) {
        b.from = b.current;
        b.to = IDENTITY;
        b.bobFrom = 1;
        b.bobTo = 0;
        b.delay = 0;
    }
    s.blockTween = s.blocks.length ? { start: now, duration: EXIT_MS } : null;
    s.hud.classList.add('three-hud-leaving');

    const scrollTo = Math.max(0, cy - s.height / 2 + s.rootDocTop);
    return new Promise((resolve) => {
        s.finishExit = () => {
            window.scrollTo({ top: scrollTo, behavior: 'auto' });
            resolve();
        };
        const timer = setTimeout(() => teardown(s), EXIT_MS + 60);
        s.cleanup.push(() => clearTimeout(timer));
    });
}

function teardown(s: Session): void {
    if (session !== s) return;
    cancelAnimationFrame(s.raf);
    s.cleanup.forEach((fn) => fn());
    s.cleanup = [];
    releaseBlocks(s);
    s.viewRoot.style.width = '';
    const next = s.restoreNext && s.restoreNext.parentNode === s.restoreParent ? s.restoreNext : null;
    moveKeepingScroll(s.viewRoot, () => s.restoreParent.insertBefore(s.viewRoot, next));
    s.viewport.remove();
    s.hud.remove();
    document.documentElement.classList.remove('three-on', 'three-dragging');
    setSceneCameraDriver(null);
    session = null;
    s.finishExit?.();
}

/** The shell swapped in a new page: explode it and fly to its top. */
export function onViewMounted(route: string): void {
    const s = session;
    if (!s || s.exiting) return;
    s.route = route;
    const now = performance.now();
    const top = flatCamera(s.viewRoot.offsetWidth / 2, s.height / 2, s.height);
    harvest(s, true, now, top.target);
    flyTo(s, shotFor(s, top.target), top.target, now, ENTER_MS);
    retargetParticles(s, pageParticleMap(s), now, ENTER_MS);
}

export function onViewUnmounting(): void {
    const s = session;
    if (!s) return;
    releaseBlocks(s);
    s.blockTween = null;
}

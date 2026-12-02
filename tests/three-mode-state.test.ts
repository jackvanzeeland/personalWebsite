import { describe, it, expect, vi, beforeEach } from 'vitest';

const enterThreeMode = vi.fn();
const exitThreeMode = vi.fn(() => Promise.resolve());
const onViewMounted = vi.fn();
const onViewUnmounting = vi.fn();
const reduced = { value: false };

vi.mock('../src/scene/threeMode', () => ({ enterThreeMode, exitThreeMode, onViewMounted, onViewUnmounting }));
vi.mock('../src/utils/capabilities', () => ({ prefersReducedMotion: () => reduced.value }));

async function fresh() {
    vi.resetModules();
    return import('../src/scene/threeModeState');
}

describe('3D mode facade', () => {
    beforeEach(() => {
        [enterThreeMode, exitThreeMode, onViewMounted, onViewUnmounting].forEach((fn) => fn.mockClear());
        reduced.value = false;
    });

    it('enters, then exits on the next toggle', async () => {
        const state = await fresh();
        state.threeModeViewMounted('work');
        await expect(state.toggleThreeMode()).resolves.toBe('entered');
        expect(enterThreeMode).toHaveBeenCalledWith('work');
        expect(state.isThreeModeActive()).toBe(true);

        await expect(state.toggleThreeMode()).resolves.toBe('exited');
        expect(exitThreeMode).toHaveBeenCalledOnce();
        expect(state.isThreeModeActive()).toBe(false);
    });

    it('refuses for reduced-motion visitors without loading the module', async () => {
        reduced.value = true;
        const state = await fresh();
        expect(state.threeModeSupported()).toBe(false);
        await expect(state.toggleThreeMode()).resolves.toBe('unsupported');
        expect(enterThreeMode).not.toHaveBeenCalled();
    });

    it('only forwards route changes while active', async () => {
        const state = await fresh();
        state.threeModeViewUnmounting();
        state.threeModeViewMounted('journey');
        expect(onViewMounted).not.toHaveBeenCalled();
        expect(onViewUnmounting).not.toHaveBeenCalled();

        await state.toggleThreeMode();
        state.threeModeViewUnmounting();
        state.threeModeViewMounted('beyond');
        expect(onViewUnmounting).toHaveBeenCalledOnce();
        expect(onViewMounted).toHaveBeenCalledWith('beyond');
    });

    it('markExited (esc / HUD exit) makes the next toggle enter again', async () => {
        const state = await fresh();
        await state.toggleThreeMode();
        state.markExited();
        expect(state.isThreeModeActive()).toBe(false);
        await expect(state.toggleThreeMode()).resolves.toBe('entered');
        expect(enterThreeMode).toHaveBeenCalledTimes(2);
    });

    it('reports a failed load and stays off', async () => {
        enterThreeMode.mockImplementationOnce(() => {
            throw new Error('boom');
        });
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const state = await fresh();
        await expect(state.toggleThreeMode()).resolves.toBe('failed');
        expect(state.isThreeModeActive()).toBe(false);
        spy.mockRestore();
    });
});

import { describe, it, expect } from 'vitest';
import { renderNav } from '../src/app/nav';

describe('renderNav', () => {
    it('renders 6 numbered links with the active route marked', () => {
        const nav = renderNav('work');
        const links = [...nav.querySelectorAll('.site-nav-links a')];
        expect(links.map((a) => a.getAttribute('href'))).toEqual([
            '/', '/projects', '/journey', '/beyond', '/pwa', '/contact'
        ]);
        expect(nav.textContent).toContain('01');
        expect(nav.textContent).toContain('06');
        const active = nav.querySelector('[aria-current="page"]');
        expect(active?.getAttribute('href')).toBe('/projects');
    });

    it('sends the Apps link past the SPA router to the store', () => {
        const apps = renderNav('home').querySelector<HTMLAnchorElement>('a[href="/pwa"]')!;
        expect(apps.hasAttribute('data-external')).toBe(true);
        expect(apps.target).toBe('');
        expect(apps.hasAttribute('aria-current')).toBe(false);
    });

    it('treats workDetail as work for active state', () => {
        const nav = renderNav('workDetail');
        expect(nav.querySelector('[aria-current="page"]')?.getAttribute('href')).toBe('/projects');
    });
});

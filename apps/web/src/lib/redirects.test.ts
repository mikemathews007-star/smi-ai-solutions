import { describe, expect, it } from 'vitest';
import { isGuestOnlyPath, isProtectedPath, safeNextPath } from './redirects';

describe('safeNextPath', () => {
  it.each([
    ['/settings/markets', '/settings/markets'],
    ['/dashboard?tab=1#x', '/dashboard?tab=1#x'],
    ['/a/../b', '/b'],
  ])('allows in-app path %s', (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  it.each([
    'https://evil.example/',
    '//evil.example/path',
    '/\\evil.example',
    '\\\\evil.example',
    'javascript:alert(1)',
    'dashboard',
    '',
    '/\u0000x',
    `/${'a'.repeat(600)}`,
    undefined,
    42,
  ])('rejects %s', (input) => {
    expect(safeNextPath(input)).toBe('/dashboard');
  });
});

describe('route classification', () => {
  it('protects app routes and onboarding', () => {
    for (const p of ['/dashboard', '/settings/profile', '/businesses', '/onboarding', '/reset-password']) {
      expect(isProtectedPath(p)).toBe(true);
    }
    for (const p of ['/', '/login', '/signup', '/auth/confirm', '/dashboards-public']) {
      expect(isProtectedPath(p)).toBe(false);
    }
  });

  it('marks guest-only pages', () => {
    expect(isGuestOnlyPath('/login')).toBe(true);
    expect(isGuestOnlyPath('/signup/check-email')).toBe(true);
    expect(isGuestOnlyPath('/reset-password')).toBe(false);
  });
});

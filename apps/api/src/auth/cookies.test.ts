import { afterEach, describe, expect, it } from 'vitest';
import { cookieHeader, cookieOptions, readCookie, SESSION_COOKIE } from './cookies.js';

describe('readCookie', () => {
  it('finds one cookie among several', () => {
    const header = 'theme=dark; divhelp_session=abc-123_x; divhelp_device=dev';
    expect(readCookie(header, SESSION_COOKIE)).toBe('abc-123_x');
    expect(readCookie(header, 'divhelp_device')).toBe('dev');
  });

  it('does not match a cookie whose name only contains the one asked for', () => {
    expect(readCookie('old_divhelp_session=stolen', SESSION_COOKIE)).toBeUndefined();
    expect(readCookie('divhelp_session_x=stolen', SESSION_COOKIE)).toBeUndefined();
  });

  it('gives nothing when there is no header or no such cookie', () => {
    expect(readCookie(undefined, SESSION_COOKIE)).toBeUndefined();
    expect(readCookie('', SESSION_COOKIE)).toBeUndefined();
    expect(readCookie('=value; other=1', SESSION_COOKIE)).toBeUndefined();
  });
});

describe('cookieHeader', () => {
  it('joins a header sent more than once', () => {
    expect(cookieHeader({ method: 'GET', headers: { cookie: ['a=1', 'b=2'] } })).toBe('a=1; b=2');
    expect(cookieHeader({ method: 'GET', headers: { cookie: 'a=1' } })).toBe('a=1');
    expect(cookieHeader({ method: 'GET', headers: {} })).toBeUndefined();
  });
});

describe('cookieOptions', () => {
  const saved = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = saved;
  });

  it('keeps cookies away from page scripts and other sites, always', () => {
    expect(cookieOptions()).toEqual({
      httpOnly: true,
      sameSite: 'strict',
      secure: false,
      path: '/',
    });
    expect(cookieOptions(60_000).maxAge).toBe(60_000);
  });

  it('sends cookies over HTTPS only in production', () => {
    process.env.NODE_ENV = 'production';
    expect(cookieOptions().secure).toBe(true);
  });
});

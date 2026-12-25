import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AxiosError } from 'axios';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthorizedInventoryRead } from '../../src/auth/useAuthorizedInventoryRead';
import { ReadNotice } from '../../src/components/ReadNotice';
import type { InventoryRead } from '../../src/services/productService';
import { useServerWake } from '../../src/services/serverWake';

const health = vi.hoisted(() => vi.fn());
vi.mock('axios', async (original) => {
  const axios = await original<typeof import('axios')>();
  return { ...axios, default: { ...axios.default, get: health } };
});

const authorization = { actor: 'fixture' };
const read = vi.fn<(scope: InventoryRead) => Promise<string>>();
const site = vi.fn<typeof fetch>();
const asleep = () => new AxiosError('Network Error', 'ERR_NETWORK');
const answered = (status: number) => Object.assign(new AxiosError('Rejected'), { response: { status } });

function Reader({ revision = 0, onRetry = () => {} }) {
  const result = useAuthorizedInventoryRead(authorization, read, revision);
  return result.data === null
    ? <ReadNotice status={result.status} failure="No se pudo leer." onRetry={onRetry} />
    : <p>{result.data}</p>;
}
const alertText = () => screen.queryByRole('alert')?.textContent ?? '';
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  read.mockReset().mockRejectedValue(asleep());
  site.mockReset().mockResolvedValue(new Response());
  health.mockReset().mockRejectedValue(asleep());
  vi.stubGlobal('fetch', site);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['a network error, as the browser sees a 502 without CORS', asleep],
  ['a visible 502', () => answered(502)],
  ['a request without an answer in time', () => new AxiosError('timeout', 'ECONNABORTED')],
])('says that the server is waking up after %s and shows the data when it answers', async (_, error) => {
  read.mockRejectedValue(error());
  render(<Reader />);
  await wait(0);
  expect(alertText()).toContain('El servidor está despertando');
  expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  await wait(30_000);
  expect(read.mock.calls.length).toBeGreaterThan(5);
  read.mockResolvedValue('Listo');
  await wait(5_000);
  expect(screen.getByText('Listo')).toBeTruthy();
});

it('stops after about 90 seconds and then offers to try again', async () => {
  const onRetry = vi.fn();
  render(<Reader onRetry={onRetry} />);
  await wait(85_000);
  expect(alertText()).toContain('El servidor está despertando');
  await wait(12_000);
  expect(alertText()).toContain('No se pudo leer.');
  const calls = read.mock.calls.length;
  await wait(60_000);
  expect(read).toHaveBeenCalledTimes(calls);
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(onRetry).toHaveBeenCalledTimes(1);
});

it.each([
  ['the device is offline', () => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)],
  ['this same website does not answer', () => site.mockRejectedValue(new TypeError('Failed to fetch'))],
])('blames the connection when %s, and recovers when it returns', async (_, disconnect) => {
  const connection = disconnect();
  render(<Reader />);
  await wait(0);
  expect(alertText()).toContain('No tienes internet');
  expect(alertText()).not.toContain('despertando');
  await wait(200_000);
  expect(alertText()).toContain('No tienes internet');

  connection.mockRestore();
  site.mockResolvedValue(new Response());
  read.mockResolvedValue('Listo');
  await act(async () => { window.dispatchEvent(new Event('online')); });
  await wait(0);
  expect(screen.getByText('Listo')).toBeTruthy();
});

it.each([401, 403, 404, 500, 503])('does not repeat a read that the server answered with %i', async (status) => {
  read.mockRejectedValue(answered(status));
  render(<Reader />, { wrapper: MemoryRouter });
  await wait(30_000);
  expect(read).toHaveBeenCalledTimes(1);
  expect(alertText()).not.toContain('despertando');
});

it('stops asking when the page closes', async () => {
  const page = render(<Reader />);
  await wait(0);
  page.unmount();
  await wait(60_000);
  expect(read).toHaveBeenCalledTimes(1);
});

it('wakes the server up and reports the wait', async () => {
  const Login = () => <p>{useServerWake() ?? 'despierto'}</p>;
  render(<Login />);
  expect(health).toHaveBeenCalledWith(expect.stringMatching(/\/health$/), expect.anything());
  await wait(0);
  expect(screen.getByText('waking')).toBeTruthy();
  health.mockResolvedValue({ data: { status: 'ok' } });
  await wait(5_000);
  expect(screen.getByText('despierto')).toBeTruthy();
});

it('says it after 5 seconds without an answer, leaves the request alone and shows what it brings', async () => {
  const held = Promise.withResolvers<string>();
  read.mockReturnValue(held.promise);
  render(<Reader />);
  await wait(4_900);
  expect(alertText()).toBe('');
  await wait(200);
  expect(alertText()).toContain('El servidor está despertando');
  await wait(25_000);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0][0].signal.aborted).toBe(false);
  await act(async () => held.resolve('Listo'));
  expect(screen.getByText('Listo')).toBeTruthy();
});

it('does not cover the data with a notice that arrives later', async () => {
  const held = Promise.withResolvers<string>();
  const checking = Promise.withResolvers<Response>();
  read.mockReturnValue(held.promise);
  site.mockReturnValue(checking.promise);
  render(<Reader />);
  await wait(5_100);
  expect(site).toHaveBeenCalledTimes(1);
  await act(async () => held.resolve('Listo'));
  await act(async () => checking.resolve(new Response()));
  await wait(10_000);
  expect(screen.getByText('Listo')).toBeTruthy();
  expect(alertText()).toBe('');
});

it('says after 5 seconds that the health check has no answer, without repeating it', async () => {
  const held = Promise.withResolvers<unknown>();
  health.mockReturnValue(held.promise);
  const Login = () => <p>{useServerWake() ?? 'despierto'}</p>;
  render(<Login />);
  await wait(4_900);
  expect(screen.getByText('despierto')).toBeTruthy();
  await wait(200);
  expect(screen.getByText('waking')).toBeTruthy();
  await wait(25_000);
  expect(health).toHaveBeenCalledTimes(1);
  await act(async () => held.resolve({}));
  expect(screen.getByText('despierto')).toBeTruthy();
});

it.each([
  ['the server does not answer', () => new Promise<string>(() => {})],
  ['the server is asleep', () => Promise.reject(asleep())],
])('keeps the data on screen during a slow update when %s, until the new one arrives', async (_, slow) => {
  read.mockResolvedValue('Antes');
  const page = render(<Reader />);
  await wait(0);
  read.mockImplementation(slow);
  page.rerender(<Reader revision={1} />);
  await wait(60_000);
  expect(screen.getByText('Antes')).toBeTruthy();
  expect(alertText()).toBe('');
  read.mockResolvedValue('Después');
  page.rerender(<Reader revision={2} />);
  await wait(0);
  expect(screen.getByText('Después')).toBeTruthy();
});

it('says that there is no internet although there is data on screen', async () => {
  read.mockResolvedValue('Antes');
  const page = render(<Reader />);
  await wait(0);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  read.mockRejectedValue(asleep());
  page.rerender(<Reader revision={1} />);
  await wait(0);
  expect(alertText()).toContain('No tienes internet');
});

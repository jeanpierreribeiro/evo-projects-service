import { afterEach, describe, expect, it, vi } from 'vitest';

const redisState = vi.hoisted(() => ({
  values: new Map<string, string>(),
  ttls: new Map<string, number>(),
}));

vi.mock('ioredis', () => ({
  Redis: class {
    status = 'ready';
    on() { return this; }
    async connect() { return this; }
    async get(key: string) { return redisState.values.get(key) ?? null; }
    async ttl(key: string) { return redisState.ttls.get(key) ?? -2; }
  },
}));

describe('RateLimiterService Retry-After', () => {
  afterEach(() => {
    redisState.values.clear();
    redisState.ttls.clear();
    vi.resetModules();
  });

  it('usa o TTL do bloqueio global por IP, incluindo o maior TTL bloqueador', async () => {
    const shareKey = 'rl:share_ip:hash:203.0.113.8';
    const ipKey = 'rl:ip_global:203.0.113.8';
    redisState.values.set(shareKey, '4');
    redisState.values.set(ipKey, '25');
    redisState.ttls.set(shareKey, 10);
    redisState.ttls.set(ipKey, 600);

    const { RateLimiterService } = await import('../src/share/attempts.js');
    const result = await RateLimiterService.checkRateLimit('hash', '203.0.113.8');
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('IP_GLOBAL_LIMIT');
    expect(result.retryAfterSeconds).toBe(600);
  });

  it('usa o maior TTL quando limites por share e IP bloqueiam juntos', async () => {
    redisState.values.set('rl:share_ip:hash:203.0.113.9', '5');
    redisState.values.set('rl:ip_global:203.0.113.9', '25');
    redisState.values.set('rl:share_global:hash', '30');
    redisState.ttls.set('rl:share_ip:hash:203.0.113.9', 20);
    redisState.ttls.set('rl:ip_global:203.0.113.9', 120);
    redisState.ttls.set('rl:share_global:hash', 90);

    const { RateLimiterService } = await import('../src/share/attempts.js');
    const result = await RateLimiterService.checkRateLimit('hash', '203.0.113.9');
    expect(result.reason).toBe('SHARE_IP_LIMIT');
    expect(result.retryAfterSeconds).toBe(120);
  });
});

import { spawn, type ChildProcess } from 'child_process';
import { createServer, type Server } from 'http';
import net from 'net';
import { existsSync } from 'fs';
import { DistributedThrottlerStorage } from './throttle';

/**
 * These tests run the real storage against a real Redis. They are skipped when no redis-server binary is available
 * (set REDIS_SERVER_BIN to point at one). The REST layer is a local shim that speaks the same /pipeline JSON the storage
 * sends, and it can drop one reply after Redis has executed the command, which is the failure the recovery path must survive.
 */
const candidates = [
  process.env.REDIS_SERVER_BIN,
  '/usr/bin/redis-server',
  '/usr/local/bin/redis-server',
  '/opt/homebrew/bin/redis-server',
  '/tmp/redis-7.2.5/src/redis-server',
].filter((path): path is string => typeof path === 'string' && path.length > 0 && existsSync(path));
const redisBinary = candidates[0];
const describeRedis = redisBinary ? describe : describe.skip;
if (!redisBinary) {
  console.warn('redis-server binary not found: the real-Redis concurrency tests are skipped (set REDIS_SERVER_BIN to run them)');
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });

const encode = (args: string[]): string => `*${args.length}\r\n${args.map((arg) => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`).join('')}`;

const parseResp = (buffer: Buffer): unknown => {
  let index = 0;
  const readLine = (): string => {
    const end = buffer.indexOf('\r\n', index);
    if (end < 0) throw new Error('incomplete');
    const line = buffer.toString('utf8', index, end);
    index = end + 2;
    return line;
  };
  const read = (): unknown => {
    const line = readLine();
    const type = line[0];
    const rest = line.slice(1);
    if (type === '+') return rest;
    if (type === '-') return { error: rest };
    if (type === ':') return Number(rest);
    if (type === '$') {
      const length = Number(rest);
      if (length < 0) return null;
      if (buffer.length < index + length + 2) throw new Error('incomplete');
      const value = buffer.toString('utf8', index, index + length);
      index += length + 2;
      return value;
    }
    if (type === '*') {
      const length = Number(rest);
      if (length < 0) return null;
      const items: unknown[] = [];
      for (let i = 0; i < length; i++) items.push(read());
      return items;
    }
    throw new Error(`unexpected RESP line ${line}`);
  };
  return read();
};

const redisCmd = (port: number, args: string[]): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const chunks: Buffer[] = [];
    let settled = false;
    socket.on('connect', () => socket.write(encode(args)));
    socket.on('data', (data) => {
      chunks.push(data);
      try {
        const value = parseResp(Buffer.concat(chunks));
        settled = true;
        socket.end();
        resolve(value);
      } catch {
        // the frame is not complete yet
      }
    });
    socket.on('error', (err) => {
      if (!settled) reject(err);
    });
  });

const startRedis = async (): Promise<{ port: number; proc: ChildProcess }> => {
  const port = await freePort();
  const proc = spawn(redisBinary as string, ['--port', String(port), '--save', '', '--appendonly', 'no', '--bind', '127.0.0.1'], {
    stdio: 'ignore',
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await redisCmd(port, ['PING'])) === 'PONG') return { port, proc };
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  proc.kill('SIGKILL');
  throw new Error('redis-server did not start');
};

type RaceResult = {
  lost: Awaited<ReturnType<DistributedThrottlerStorage['increment']>>;
  survivors: Array<Awaited<ReturnType<DistributedThrottlerStorage['increment']>>>;
  counter: string | null;
  pttl: number;
  delCalls: number;
};

/**
 * One request's EVAL executes against Redis, its reply is withheld, `concurrent` other requests then increment the same key and
 * are answered, and only then is the first request's socket destroyed so its reply is lost. Nothing about the ordering depends on
 * timing: the second phase starts only after the shim has executed the first request's script.
 */
const runLostReplyRace = async (bucket: 'ip' | 'token', concurrent: number): Promise<RaceResult> => {
  const { port: redisPort, proc } = await startRedis();
  const shimPort = await freePort();
  let delCalls = 0;
  let isFirst = true;
  let signalExecuted = (): void => {};
  let releaseFirst = (): void => {};
  const executed = new Promise<void>((resolve) => {
    signalExecuted = resolve;
  });
  const othersAnswered = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const shim: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      void (async () => {
        const commands = JSON.parse(Buffer.concat(chunks).toString()) as string[][];
        const results: Array<{ result?: unknown; error?: string }> = [];
        for (const command of commands) {
          if (command[0] === 'DEL') {
            // executed for real against Redis, so a delete issued by the code under test really erases the shared counter
            delCalls += 1;
            results.push({ result: await redisCmd(redisPort, command) });
            continue;
          }
          const value = await redisCmd(redisPort, command);
          const asError = value && typeof value === 'object' && 'error' in (value as Record<string, unknown>);
          results.push(asError ? { error: String((value as { error: string }).error) } : { result: value });
        }
        if (isFirst) {
          isFirst = false;
          signalExecuted();
          await othersAnswered;
          res.destroy();
          return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(results));
        releaseFirst();
      })();
    });
  });
  await new Promise<void>((resolve) => shim.listen(shimPort, '127.0.0.1', resolve));

  const storage = () =>
    new DistributedThrottlerStorage({ redisUrl: `http://127.0.0.1:${shimPort}`, redisToken: 'local', timeoutMs: 5000 });

  try {
    const lostPromise = storage().increment('shared-key', 60_000, 100, 0, bucket);
    await executed;
    const survivorPromises = Array.from({ length: concurrent }, () => storage().increment('shared-key', 60_000, 100, 0, bucket));
    const survivors = await Promise.all(survivorPromises);
    const lost = await lostPromise;
    const redisKey = `sentriq:rl:${bucket}:shared-key`;
    const counter = (await redisCmd(redisPort, ['GET', redisKey])) as string | null;
    const pttl = (await redisCmd(redisPort, ['PTTL', redisKey])) as number;
    return { lost, survivors, counter, pttl, delCalls };
  } finally {
    await new Promise<void>((resolve) => shim.close(() => resolve()));
    proc.kill('SIGKILL');
  }
};

describeRedis('throttling against a real Redis: a lost reply never erases a concurrent increment', () => {
  jest.setTimeout(60_000);

  it.each(['ip', 'token'] as const)(
    'the %s bucket: the request whose reply is lost is rejected and the concurrent increment survives',
    async (bucket) => {
      const { lost, survivors, counter, pttl, delCalls } = await runLostReplyRace(bucket, 1);
      // the request with the lost reply fails closed
      expect(lost.isBlocked).toBe(true);
      // the concurrent request on the same key was counted and passed
      expect(survivors[0].isBlocked).toBe(false);
      expect(survivors[0].totalHits).toBe(2);
      // Redis still holds both increments: the recovery path did not delete the shared counter
      expect(counter).toBe('2');
      // and the counter keeps its own expiry, so it disappears without anyone deleting it
      expect(pttl).toBeGreaterThan(0);
      expect(delCalls).toBe(0);
    },
  );

  it('five requests sharing one key: the one whose reply is lost does not erase the other four', async () => {
    const { lost, survivors, counter, pttl, delCalls } = await runLostReplyRace('token', 4);
    expect(lost.isBlocked).toBe(true);
    expect(survivors.every((record) => record.isBlocked === false)).toBe(true);
    expect(survivors.map((record) => record.totalHits).sort((a, b) => a - b)).toEqual([2, 3, 4, 5]);
    expect(counter).toBe('5');
    expect(pttl).toBeGreaterThan(0);
    expect(delCalls).toBe(0);
  });

  it('a real connection refused degrades both buckets to the in-memory limiter', async () => {
    const closedPort = await freePort();
    const storage = new DistributedThrottlerStorage({
      redisUrl: `http://127.0.0.1:${closedPort}`,
      redisToken: 'local',
      timeoutMs: 2000,
    });
    const ip = await storage.increment('ip:10.0.0.1', 60_000, 2, 0, 'ip');
    const token = await storage.increment('tok:abc', 60_000, 2, 0, 'token');
    expect(ip.isBlocked).toBe(false);
    expect(token.isBlocked).toBe(false);
    expect(ip.totalHits).toBe(1);
    expect(token.totalHits).toBe(1);
  });
});

// Everything the emitter needs is built inside the factory: jest hoists this call above the
// imports, so a module-scope const would still be in its temporal dead zone when it runs.
jest.mock('react-native', () => {
  const subscription = { remove: jest.fn() };
  const addListener = jest.fn(() => subscription);

  return {
    NativeEventEmitter: jest.fn(() => ({ addListener })),
    NativeModules: {
      BrivoSDKModule: {
        unlockAccessPoint: jest.fn(),
        init: jest.fn(() => Promise.resolve('SDK initialized successful')),
        redeemPass: jest.fn(() => Promise.resolve('{"pass":"pass-1"}')),
        retrieveSDKLocallyStoredPasses: jest.fn(() => Promise.resolve('[{"pass":"pass-1"}]')),
        refreshPass: jest.fn(() => Promise.resolve('{"pass":"pass-1"}')),
      },
    },
  };
});

import { NativeEventEmitter, NativeModules } from 'react-native';
import BrivoSDK from '../BrivoSDK';

const nativeModule = NativeModules.BrivoSDKModule;

/** The `addListener` of the single emitter the facade builds; valid only after the first call. */
const emitterAddListener = () => NativeEventEmitter.mock.results[0].value.addListener;

const validConfiguration = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  useSDKStorage: true,
  useEuRegion: false,
};

describe('BrivoSDK.init', () => {
  beforeEach(() => {
    nativeModule.init.mockClear();
  });

  it('serializes the configuration object for the native bridge', async () => {
    await BrivoSDK.init(validConfiguration);

    expect(nativeModule.init).toHaveBeenCalledWith(JSON.stringify(validConfiguration));
  });

  it('forwards only the four recognized fields', async () => {
    await BrivoSDK.init({ ...validConfiguration, somethingElse: 'ignored' });

    const forwarded = JSON.parse(nativeModule.init.mock.calls[0][0]);
    expect(Object.keys(forwarded).sort()).toEqual([
      'clientId',
      'clientSecret',
      'useEuRegion',
      'useSDKStorage',
    ]);
  });

  it.each([
    ['clientId', { ...validConfiguration, clientId: undefined }],
    ['clientId', { ...validConfiguration, clientId: '' }],
    ['clientSecret', { ...validConfiguration, clientSecret: undefined }],
    ['useSDKStorage', { ...validConfiguration, useSDKStorage: undefined }],
    ['useEuRegion', { ...validConfiguration, useEuRegion: 'false' }],
  ])('rejects naming %s, without reaching native', async (field, configuration) => {
    await expect(BrivoSDK.init(configuration)).rejects.toThrow(field);
    expect(nativeModule.init).not.toHaveBeenCalled();
  });

  it('rejects rather than throwing synchronously when called with no argument', async () => {
    // A synchronous throw would bypass the caller's .catch().
    await expect(BrivoSDK.init()).rejects.toThrow('BrivoSDK.init');
    expect(nativeModule.init).not.toHaveBeenCalled();
  });
});

describe('BrivoSDK.unlockAccessPoint', () => {
  beforeEach(() => {
    nativeModule.unlockAccessPoint.mockClear();
  });

  it('normalizes an omitted strategy to null', () => {
    BrivoSDK.unlockAccessPoint('pass-1', 'access-point-1');

    expect(nativeModule.unlockAccessPoint).toHaveBeenCalledWith(
      'pass-1',
      'access-point-1',
      null,
    );
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
  ])('normalizes %s strategy to null', (_description, strategy) => {
    BrivoSDK.unlockAccessPoint('pass-1', 'access-point-1', strategy);

    expect(nativeModule.unlockAccessPoint).toHaveBeenCalledWith(
      'pass-1',
      'access-point-1',
      null,
    );
  });

  it.each([
    ['empty', ''],
    ['unknown', 'not-a-strategy'],
    ['forced-internet', 'ForceInternetUnlockForBrivoDoors'],
  ])('forwards a non-null %s strategy to native validation', (_description, strategy) => {
    BrivoSDK.unlockAccessPoint('pass-1', 'access-point-1', strategy);

    expect(nativeModule.unlockAccessPoint).toHaveBeenCalledWith(
      'pass-1',
      'access-point-1',
      strategy,
    );
  });
});

describe('BrivoSDK.retrieveSDKLocallyStoredPasses', () => {
  beforeEach(() => {
    nativeModule.retrieveSDKLocallyStoredPasses.mockClear();
  });

  it('parses a populated payload into an array', async () => {
    await expect(BrivoSDK.retrieveSDKLocallyStoredPasses()).resolves.toEqual([
      { pass: 'pass-1' },
    ]);
  });

  // The bridges disagree on "no passes": iOS resolves "[]", Android resolves null.
  it.each([
    ['iOS empty array string', '[]'],
    ['Android null', null],
    ['undefined', undefined],
    ['empty string', ''],
  ])('normalizes %s to an empty array', async (_description, nativeResult) => {
    nativeModule.retrieveSDKLocallyStoredPasses.mockResolvedValueOnce(nativeResult);

    await expect(BrivoSDK.retrieveSDKLocallyStoredPasses()).resolves.toEqual([]);
  });

  it('rejects with the offending payload when it is not valid JSON', async () => {
    nativeModule.retrieveSDKLocallyStoredPasses.mockResolvedValueOnce('not json');

    await expect(BrivoSDK.retrieveSDKLocallyStoredPasses()).rejects.toThrow('not json');
  });
});

describe('BrivoSDK.redeemPass', () => {
  beforeEach(() => {
    nativeModule.redeemPass.mockClear();
  });

  it('resolves the parsed pass', async () => {
    await expect(BrivoSDK.redeemPass('pass-1', 'code-1')).resolves.toEqual({ pass: 'pass-1' });
    expect(nativeModule.redeemPass).toHaveBeenCalledWith('pass-1', 'code-1');
  });

  // iOS accepts whitespace-only via isEmpty; Android rejects it via isNullOrBlank.
  it.each([
    ['blank passId', '   ', 'code-1', 'passId'],
    ['empty passId', '', 'code-1', 'passId'],
    ['blank passCode', 'pass-1', '  ', 'passCode'],
  ])('rejects %s without reaching native', async (_d, passId, passCode, field) => {
    await expect(BrivoSDK.redeemPass(passId, passCode)).rejects.toThrow(field);
    expect(nativeModule.redeemPass).not.toHaveBeenCalled();
  });

  // iOS resolves "" for no pass, Android resolves "null".
  it.each([
    ['iOS empty string', ''],
    ['Android "null" string', 'null'],
  ])('normalizes %s to null', async (_description, nativeResult) => {
    nativeModule.redeemPass.mockResolvedValueOnce(nativeResult);

    await expect(BrivoSDK.redeemPass('pass-1', 'code-1')).resolves.toBeNull();
  });
});

describe('BrivoSDK.refreshPass', () => {
  beforeEach(() => {
    nativeModule.refreshPass.mockClear();
  });

  it.each([
    ['camelCase', { accessToken: 'a', refreshToken: 'r' }],
    ['legacy snake_case', { access_token: 'a', refresh_token: 'r' }],
  ])('accepts %s tokens and sends canonical camelCase', async (_description, tokens) => {
    await BrivoSDK.refreshPass(tokens);

    expect(nativeModule.refreshPass).toHaveBeenCalledWith(
      JSON.stringify({ accessToken: 'a', refreshToken: 'r' }),
    );
  });

  it('tolerates a missing refresh token', async () => {
    await BrivoSDK.refreshPass({ accessToken: 'a' });

    expect(nativeModule.refreshPass).toHaveBeenCalledWith(
      JSON.stringify({ accessToken: 'a', refreshToken: null }),
    );
  });

  it('resolves the parsed pass', async () => {
    await expect(BrivoSDK.refreshPass({ accessToken: 'a' })).resolves.toEqual({ pass: 'pass-1' });
  });

  it('names the keys it received when no access token is present', async () => {
    await expect(BrivoSDK.refreshPass({ userId: 'u' })).rejects.toThrow('userId');
    expect(nativeModule.refreshPass).not.toHaveBeenCalled();
  });

  it.each([
    ['null', null],
    ['a JSON string', '{"accessToken":"a"}'],
    ['undefined', undefined],
  ])('rejects %s rather than forwarding it', async (_description, value) => {
    await expect(BrivoSDK.refreshPass(value)).rejects.toThrow('tokens object');
    expect(nativeModule.refreshPass).not.toHaveBeenCalled();
  });
});

describe('BrivoSDK.EventNames', () => {
  // These must stay in step with supportedEvents() on iOS and the EventNames enum on Android;
  // a rename on either side silently stops every listener from firing.
  it('matches the event names the native bridges emit', () => {
    expect(BrivoSDK.EventNames).toEqual({
      unlockAccessPointUpdate: 'UnlockAccessPointUpdate',
      unlockNearestAccessPointUpdate: 'UnlockNearestAccessPointUpdate',
    });
  });
});

// The emitter is built once and cached for the module's lifetime, so these run in order and
// deliberately do not clear the constructor mock between them.
describe('BrivoSDK.addListener', () => {
  it('builds the emitter with the raw native module, not the facade', () => {
    BrivoSDK.addListener(BrivoSDK.EventNames.unlockAccessPointUpdate, () => {});

    expect(NativeEventEmitter).toHaveBeenCalledTimes(1);
    expect(NativeEventEmitter).toHaveBeenCalledWith(nativeModule);
    // Handing over the facade would leave NativeEventEmitter without the native methods it needs,
    // so rule that out explicitly rather than relying on the argument check alone.
    expect(NativeEventEmitter.mock.calls[0][0]).not.toBe(BrivoSDK);
  });

  it('forwards the event name and handler, and returns the subscription', () => {
    const handler = jest.fn();

    const subscription = BrivoSDK.addListener(
      BrivoSDK.EventNames.unlockNearestAccessPointUpdate,
      handler,
    );

    expect(emitterAddListener()).toHaveBeenCalledWith('UnlockNearestAccessPointUpdate', handler);
    expect(subscription).toBe(emitterAddListener().mock.results[0].value);
    expect(typeof subscription.remove).toBe('function');
  });

  it('reuses the cached emitter instead of building one per listener', () => {
    BrivoSDK.addListener(BrivoSDK.EventNames.unlockAccessPointUpdate, () => {});

    expect(NativeEventEmitter).toHaveBeenCalledTimes(1);
    expect(emitterAddListener().mock.calls.length).toBeGreaterThan(1);
  });
});

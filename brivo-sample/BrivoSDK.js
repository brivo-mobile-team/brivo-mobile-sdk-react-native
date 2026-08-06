import { NativeEventEmitter, NativeModules } from 'react-native';

const nativeModule = NativeModules.BrivoSDKModule;

if (!nativeModule) {
  throw new Error(
    'BrivoSDKModule is not available. Check that the native module is registered ' +
      '(BrivoSDKPackage on Android, BrivoSDKModule on iOS) and that the app was rebuilt ' +
      'after adding it — a Metro reload alone is not enough.',
  );
}

// The only place the React layer touches either native bridge. Methods are declared rather than
// forwarded, so the surface is explicit and the bridges can be reconciled where they disagree.

/** Event names for addListener. */
export const EventNames = {
  unlockAccessPointUpdate: 'UnlockAccessPointUpdate',
  unlockNearestAccessPointUpdate: 'UnlockNearestAccessPointUpdate',
};

/** Native-owned strategy tokens; the fallback keeps import working on builds without constants. */
export const UnlockStrategy = nativeModule.getConstants?.()?.UnlockStrategy ?? {};

// Built on first use: NativeEventEmitter needs a live native module, which tests don't have.
let emitter;

/** Subscribe to a native event; call .remove() on the returned subscription. */
function addListener(eventName, handler) {
  // The emitter must be given the raw native module, never this facade.
  if (!emitter) {
    emitter = new NativeEventEmitter(nativeModule);
  }
  return emitter.addListener(eventName, handler);
}

// MARK: - Lifecycle

/** Configure the SDK. Every other method requires this to have resolved. */
function init(configuration = {}) {
  const { clientId, clientSecret, useSDKStorage, useEuRegion } = configuration;

  // Native reports any missing field only as "Failed to initialize BrivoSDKConfiguration".
  const invalid = [];
  if (typeof clientId !== 'string' || clientId.length === 0) invalid.push('clientId (non-empty string)');
  if (typeof clientSecret !== 'string' || clientSecret.length === 0) invalid.push('clientSecret (non-empty string)');
  if (typeof useSDKStorage !== 'boolean') invalid.push('useSDKStorage (boolean)');
  // Keep useEuRegion stable for the process lifetime: pass storage is region-scoped.
  if (typeof useEuRegion !== 'boolean') invalid.push('useEuRegion (boolean)');

  if (invalid.length > 0) {
    // Reject rather than throw; a synchronous throw would bypass the caller's .catch().
    return Promise.reject(new Error(`BrivoSDK.init missing or invalid: ${invalid.join(', ')}.`));
  }

  return nativeModule.init(
    JSON.stringify({ clientId, clientSecret, useSDKStorage, useEuRegion }),
  );
}

/** Resolves the native SDK version. */
function getVersion() {
  return nativeModule.getVersion();
}

// MARK: - Passes

/** Parses a pass payload, or null — iOS sends "" for no pass, Android sends "null". */
function parsePassPayload(result) {
  if (result === null || result === undefined || result === '' || result === 'null') {
    return null;
  }
  try {
    return JSON.parse(result);
  } catch (cause) {
    throw new Error(`BrivoSDK received a pass payload that is not valid JSON: ${result}`);
  }
}

/** Redeem a pass; resolves the pass object or null. */
function redeemPass(passId, passCode) {
  // Android rejects whitespace-only input via isNullOrBlank, iOS accepts it via isEmpty.
  if (typeof passId !== 'string' || passId.trim().length === 0) {
    return Promise.reject(new Error('BrivoSDK.redeemPass requires a non-blank passId.'));
  }
  if (typeof passCode !== 'string' || passCode.trim().length === 0) {
    return Promise.reject(new Error('BrivoSDK.redeemPass requires a non-blank passCode.'));
  }
  return nativeModule.redeemPass(passId, passCode).then(parsePassPayload);
}

/** Resolves stored passes as an array — iOS sends "[]" when empty, Android sends null. */
function retrieveSDKLocallyStoredPasses() {
  return nativeModule.retrieveSDKLocallyStoredPasses().then((result) => {
    if (result === null || result === undefined || result === '') {
      return [];
    }
    let parsed;
    try {
      parsed = JSON.parse(result);
    } catch (cause) {
      throw new Error(`BrivoSDK received a passes payload that is not valid JSON: ${result}`);
    }
    return Array.isArray(parsed) ? parsed : [parsed];
  });
}

/** Refresh a pass; pass a retrieved pass's tokens object through rather than rebuilding it. */
function refreshPass(tokens) {
  if (tokens === null || typeof tokens !== 'object') {
    return Promise.reject(
      new Error('BrivoSDK.refreshPass expects the tokens object from a retrieved pass.'),
    );
  }

  // Either spelling is accepted; canonical camelCase is sent on, which both bridges take.
  const accessToken = tokens.accessToken ?? tokens.access_token;
  const refreshToken = tokens.refreshToken ?? tokens.refresh_token;

  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    const received = Object.keys(tokens);
    return Promise.reject(
      new Error(
        'BrivoSDK.refreshPass could not find an access token. Expected accessToken (or legacy ' +
          `access_token). Received keys: [${received.length > 0 ? received.join(', ') : 'none'}].`,
      ),
    );
  }

  return nativeModule
    .refreshPass(JSON.stringify({ accessToken, refreshToken: refreshToken ?? null }))
    .then(parsePassPayload);
}

// MARK: - Unlock

/** Unlock an access point; progress arrives on unlockAccessPointUpdate, not the promise. */
function unlockAccessPoint(passId, accessPointId, unlockStrategy) {
  // Explicit null keeps arity at three: Android validates argument count, iOS pads with nil.
  return nativeModule.unlockAccessPoint(passId, accessPointId, unlockStrategy ?? null);
}

/** Unlock the nearest BLE access point; progress arrives on unlockNearestAccessPointUpdate. */
function unlockNearestAccessPoint() {
  return nativeModule.unlockNearestAccessPoint();
}

const BrivoSDK = {
  init,
  getVersion,
  redeemPass,
  retrieveSDKLocallyStoredPasses,
  refreshPass,
  unlockAccessPoint,
  unlockNearestAccessPoint,
  addListener,
  EventNames,
  UnlockStrategy,
};

export default BrivoSDK;
